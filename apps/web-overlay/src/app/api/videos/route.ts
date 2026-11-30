import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { getFileContent } from '@/lib/github'
import {
    decodeVideoCursor,
    encodeVideoCursor,
    pageCategoryByCursor,
    type VideoCursor,
} from '@/lib/video-pagination'
import { mutateVideoLibrary } from '@/lib/video-library-store'
import { isVideoShrinkBlock } from '@/lib/video-write-guard'
import { signCategory, signIcon } from '@/lib/media-proxy'
import type { NavigationItem, NavigationCategory, NavigationData, NavigationSubItem } from '@/types/navigation'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const VIDEOS_FILE_PATH = 'src/navsphere/content/videos.json'

/** 单条视频里最占体积的字段：章节大纲与逐句字幕，动辄几十 KB */
function stripHeavyFields(item: NavigationSubItem): NavigationSubItem {
  if (!item.videoConfig) return item
  // 用 delete 而不是解构丢弃：解构会留下未使用变量，触发 no-unused-vars
  const videoConfig = { ...item.videoConfig }
  delete videoConfig.chapters
  delete videoConfig.transcript
  return { ...item, videoConfig }
}

function compactCategory(cat: NavigationItem): NavigationItem {
  // 与搜索路径同理：compact=1 喂给客户端全量池（站内搜索结果、协同推荐），
  // 封面须带预签代理地址，否则客户端渲染的 B 站封面直链同样会被 ORB/403 拦截。
  const sign = (it: NavigationSubItem) => signIcon(stripHeavyFields(it))
  return {
    ...cat,
    items: (cat.items || []).map(sign),
    subCategories: (cat.subCategories || []).map(sub => ({
      ...sub,
      items: (sub.items || []).map(sign),
    })),
  }
}

/**
 * /videos 分类卡片按需投影（view=card）。
 *
 * 三层消费面白名单，按「谁读什么」从调用点反推：
 *   ITEM_TOP   video-card.tsx 读的条目顶层字段（含 mediaProxyIconUrl，B 站封面必走预签代理）
 *   CARD_VC    video-card.tsx / video-content.tsx 读的 videoConfig 子字段
 *   CAT_TOP / SUB_TOP  分类与子分类壳，items 由投影重建
 * 已知丢弃：videoConfig 的脏键 p（不在 VideoConfig 类型里）、stats 的
 * likes/coins/favorites/danmaku（另 4 处采集/评分消费方不在 /videos 渲染路径，走完整响应）。
 * publishedAt 原样透传（string / undefined 混存），不 Date.parse、不给默认值。
 */
const CARD_ITEM_TOP = ['id', 'title', 'href', 'description', 'icon', 'tags', 'enabled', 'mediaProxyIconUrl'] as const
const CARD_VC_KEYS = ['type', 'sourceType', 'durationSec', 'author', 'stats', 'subCategoryTitle', 'tags', 'difficulty', 'publishedAt'] as const
const CARD_CAT_TOP = ['id', 'title', 'description', 'icon', 'enabled', 'totalCount'] as const
const CARD_SUB_TOP = ['id', 'title', 'description', 'totalCount'] as const

function projectCardItem(it: NavigationSubItem): NavigationSubItem {
  const out: Record<string, unknown> = {}
  for (const k of CARD_ITEM_TOP) if (it[k] !== undefined) out[k] = it[k]
  if (it.videoConfig) {
    const vc: Record<string, unknown> = {}
    for (const k of CARD_VC_KEYS) {
      if (k === 'stats') {
        const views = it.videoConfig.stats?.views
        if (views !== undefined) vc.stats = { views }
      } else if (it.videoConfig[k] !== undefined) {
        vc[k] = it.videoConfig[k]
      }
    }
    if (Object.keys(vc).length) out.videoConfig = vc
  }
  return out as unknown as NavigationSubItem
}

function projectCardCategory(cat: NavigationItem): NavigationItem {
  const out: Record<string, unknown> = {}
  for (const k of CARD_CAT_TOP) if (cat[k] !== undefined) out[k] = cat[k]
  out.items = (cat.items || []).map(projectCardItem)
  out.subCategories = (cat.subCategories || []).map((sub) => {
    const s: Record<string, unknown> = {}
    for (const k of CARD_SUB_TOP) if (sub[k] !== undefined) s[k] = sub[k]
    s.items = (sub.items || []).map(projectCardItem)
    return s
  })
  return out as unknown as NavigationItem
}

/** 为管理端看板提供极轻量概要视图（剥离长描述与视频重度字段，保留条目与保鲜度用于图表与看板展示） */
function summarizeCategory(cat: NavigationItem): NavigationItem {
  const summarizeItem = (it: NavigationSubItem): NavigationSubItem => ({
    id: it.id,
    title: it.title,
    href: it.href,
    enabled: it.enabled,
    videoConfig: it.videoConfig ? {
      type: it.videoConfig.type,
      pinned: it.videoConfig.pinned,
      freshnessScore: it.videoConfig.freshnessScore,
    } : undefined,
  } as NavigationSubItem);

  return {
    ...cat,
    items: (cat.items || []).map(summarizeItem),
    subCategories: (cat.subCategories || []).map(sub => ({
      ...sub,
      items: (sub.items || []).map(summarizeItem),
    })),
  };
}


/** 播放列表索引：只保留树形结构与 videoConfig 存在性，不含重字段/封面（视图按需取详情）。 */
type PlaylistIndexItem = Pick<NavigationSubItem, 'id' | 'title' | 'enabled'> & { hasVideoConfig: boolean }
type PlaylistIndexCategory = Pick<NavigationItem, 'id' | 'title' | 'enabled'> & {
  items?: PlaylistIndexItem[]
  subCategories?: Array<Pick<NavigationCategory, 'id' | 'title' | 'enabled'> & { items?: PlaylistIndexItem[] }>
}

function toPlaylistIndex(categories: NavigationItem[]): PlaylistIndexCategory[] {
  const project = (it: NavigationSubItem): PlaylistIndexItem => ({
    id: it.id,
    title: it.title,
    enabled: it.enabled,
    hasVideoConfig: !!it.videoConfig,
  })
  return categories.map((cat) => ({
    id: cat.id,
    title: cat.title,
    enabled: cat.enabled,
    items: (cat.items || []).map(project),
    subCategories: (cat.subCategories || []).map((sub) => ({
      id: sub.id,
      title: sub.title,
      enabled: sub.enabled,
      items: (sub.items || []).map(project),
    })),
  }))
}

function findVideoById(categories: NavigationItem[], id: string): NavigationSubItem | null {
  for (const cat of categories) {
    for (const it of cat.items || []) if (it.id === id) return it
    for (const sub of cat.subCategories || []) {
      for (const it of sub.items || []) if (it.id === id) return it
    }
  }
  return null
}

function pageCategory(cat: NavigationItem, offset: number, limit: number): NavigationItem {
  return {
    ...cat,
    items: (cat.items || []).slice(offset, offset + limit),
    subCategories: (cat.subCategories || []).map(sub => ({
      ...sub,
      items: (sub.items || []).slice(offset, offset + limit),
    })),
  }
}

/** 默认 GET 的总量上限（W8-06）：不传 limit/cursor 时全树最多返回这么多条。 */
const DEFAULT_LIMIT = 20

/**
 * 默认 GET 的总量分页（W8-06）：按分类顺序填满 budget 为止，其余分类留空壳，
 * 响应仍是分类树形状（X-Total-Items 仍报全库总数，调用方可知还有更多）。
 * 与 pageCategory 的区别：pageCategory 是「每分类各取 limit 条」（显式 limit
 * 的既有语义，不动）；这里是「全树共取 budget 条」，只用于默认分支。
 * offset 在默认分支里是全局跳过条数。
 */
function pageCategoriesTotal(cats: NavigationItem[], offset: number, budget: number): NavigationItem[] {
  let skipped = offset
  let remaining = budget
  const takeFrom = (items: NavigationSubItem[] | undefined): NavigationSubItem[] => {
    const list = items || []
    if (remaining <= 0) return []
    const skip = Math.min(skipped, list.length)
    const take = Math.min(remaining, list.length - skip)
    skipped -= skip
    remaining -= take
    return list.slice(skip, skip + take)
  }
  return cats.map((cat) => ({
    ...cat,
    items: takeFrom(cat.items),
    subCategories: (cat.subCategories || []).map((sub) => ({
      ...sub,
      items: takeFrom(sub.items),
    })),
  }))
}


function parseCount(raw: string | null): number | undefined {
  if (raw === null) return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return undefined
  return Math.floor(n)
}

/**
 * 读取视频库。
 *
 * 查询参数（全部可选）：
 *   - `compact=1`    剥离 `chapters` / `transcript`（单条最大字段）。列表页只需要标题/封面/作者。
 *   - `categoryId=`  只返回指定分类，便于管理端按分类加载。
 *   - `limit` / `offset`  对**每个分类内**的条目分页（结构与消费方解析方式保持一致，
 *     不把分类本身拍平成一维列表）。
 *   - 默认（无 limit/cursor）：W8-06 起全树最多返回 20 条（DEFAULT_LIMIT），
 *     不再整包透传；需要整包的调用方显式传 limit（video-content 全量搜索池与
 *     admin 概览 summary=1 均已如此）。`id=` / `view=index|card` / `q=` 分支不受影响。
 *
 * 为什么不默认精简：`/videos` 的播放页需要完整章节树，默认裁剪会让那些页面拿到空章节。
 * 需要省的调用方显式带 `compact=1`。
 *
 * 元信息走响应头（`X-Total-Items` / `X-Returned-Items`），不改响应体形状 ——
 * 现有消费方 `admin/videos/page.tsx` 直接解构 `navigationItems`，加字段会打乱它。
 */
export async function GET(request: Request) {
    try {
        const { searchParams } = new URL(request.url)
        const data = (await getFileContent(VIDEOS_FILE_PATH)) as NavigationData
        const categories: NavigationItem[] = Array.isArray(data?.navigationItems)
            ? data.navigationItems
            : []

        // 播放器 opt-in：精确 id 详情 / view=index 树骨架。默认响应形状逐字不变。
        const videoId = searchParams.get('id')
        if (videoId) {
            return NextResponse.json({ item: findVideoById(categories, videoId) })
        }
        if (searchParams.get('view') === 'index') {
            return NextResponse.json({ navigationItems: toPlaylistIndex(categories) })
        }

        // 分类卡片按需视图：只下发一个分类的卡片渲染字段，wire 从 1.7MB 级压到 ~110KB。
        // 顺序纪律：必须先 signCategory 生成 mediaProxyIconUrl，再做白名单投影——
        // 反序会先剥掉 icon，令 signIcon 因 !icon 早退，静默破图（B 站封面必走预签代理）。
        if (searchParams.get('view') === 'card') {
            const cardCategoryId = searchParams.get('categoryId')
            if (!cardCategoryId) {
                return NextResponse.json(
                    { error: 'categoryId is required for view=card', required: ['categoryId'] },
                    { status: 400 },
                )
            }
            const target = categories.find(c => c.id === cardCategoryId)
            if (!target) {
                return NextResponse.json(
                    { error: 'category not found', categoryId: cardCategoryId },
                    { status: 404 },
                )
            }
            const signed = signCategory(target)
            const projected = projectCardCategory(signed)
            return NextResponse.json({ navigationItems: [projected] })
        }

        const summary = searchParams.get('summary') === '1'
        const compact = searchParams.get('compact') === '1'
        const categoryId = searchParams.get('categoryId')
        const limit = parseCount(searchParams.get('limit'))
        const offset = parseCount(searchParams.get('offset')) ?? 0

        const countItems = (cats: NavigationItem[]) =>
            cats.reduce(
                (n, c) =>
                    n +
                    (c.items?.length ?? 0) +
                    (c.subCategories ?? []).reduce((m, s) => m + (s.items?.length ?? 0), 0),
                0,
            )

        const totalItems = countItems(categories)

        const searchQuery = (searchParams.get('q') || searchParams.get('search'))?.trim().toLowerCase()
        // W8-06：q= 仍走全树扫描（fallback，已写明）——中枢没有视频全文索引：
        // 中枢 GET /api/videos 的 listQuerySchema 无 q 参数（只支持
        // categoryId/platform/healthStatus + SQL 分页），中枢 /api/search
        // 只索引站点（sites 表），videos.json 的条目不在其中。等中枢补了
        // 视频 FTS（q 参数），本分支应改调中枢索引；在此之前扫描结果仍
        // 以 limit（默认 20）截断，不整包下发。
        if (searchQuery) {
            const matches: NavigationSubItem[] = []
            for (const cat of categories) {
                if (categoryId && cat.id !== categoryId) continue
                for (const it of cat.items || []) {
                    if (
                        it.title?.toLowerCase().includes(searchQuery) ||
                        it.description?.toLowerCase().includes(searchQuery) ||
                        it.videoConfig?.author?.toLowerCase().includes(searchQuery)
                    ) {
                        matches.push(it)
                    }
                }
                for (const sub of cat.subCategories || []) {
                    for (const it of sub.items || []) {
                        if (
                            it.title?.toLowerCase().includes(searchQuery) ||
                            it.description?.toLowerCase().includes(searchQuery) ||
                            it.videoConfig?.author?.toLowerCase().includes(searchQuery)
                        ) {
                            matches.push(it)
                        }
                    }
                }
            }
            // 搜索结果要带预签代理封面：消费方（全局搜索 spotlight、站内详情页）
            // 直接用 icon 渲染缩略图；B 站直链会被 ORB/403 拦截致封面破损
            //（2026-11-20 实测：搜 Python 时 4 张 hdslb 封面 2×ORB + 2×403）。
            const pagedMatches = matches.slice(offset, offset + (limit ?? 20)).map((it) => signIcon(stripHeavyFields(it)))
            return NextResponse.json(
                {
                    ...data,
                    videos: pagedMatches,
                    total: matches.length,
                    navigationItems: []
                },
                {
                    headers: {
                        'X-Total-Items': String(matches.length),
                        'X-Returned-Items': String(pagedMatches.length)
                    }
                }
            )
        }

        const cursor = decodeVideoCursor(searchParams.get('cursor'))
        const pageSize = limit ?? 20

        let selected = categoryId ? categories.filter(c => c.id === categoryId) : categories
        if (summary) selected = selected.map(summarizeCategory)
        else if (compact) selected = selected.map(compactCategory)

        let nextCursor: VideoCursor | null = null
        if (cursor && categoryId) {
            // 游标模式：只在单分类内分页（跨分类的游标需要复合键，收益不抵复杂度）
            selected = selected.map(c => {
                const paged = pageCategoryByCursor(c, cursor, pageSize)
                if (paged.nextCursor) nextCursor = paged.nextCursor
                return paged.category
            })
        } else if (limit !== undefined) {
            selected = selected.map(c => pageCategory(c, offset, limit))
        } else {
            // W8-06：默认 GET 不再整包透传——无 limit/cursor 时全树最多 20 条
            // （DEFAULT_LIMIT；此前无参调用一次下发 2265 条、约 2.9MB）。
            // 整包仍是显式 opt-in：调用方传 limit（video-content 的全量搜索池
            // 与 admin 概览的 summary=1 均已显式带 limit，见调用点注释）。
            selected = pageCategoriesTotal(selected, offset, DEFAULT_LIMIT)
        }

        return NextResponse.json(
            { ...data, navigationItems: selected },
            {
                headers: {
                    'X-Total-Items': String(totalItems),
                    'X-Returned-Items': String(countItems(selected)),
                    ...(nextCursor ? { 'X-Next-Cursor': encodeVideoCursor(nextCursor) } : {}),
                },
            },
        )
    } catch (error) {
        console.error('Failed to fetch videos data:', error)
        return NextResponse.json({
            navigationItems: []
        })
    }
}


export async function POST(request: Request) {
    try {
        const authCheck = await verifyAdminSession()
        if (!authCheck.ok) {
            return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
        }

        const data = await request.json()

        // 整包保存也走版本校验：管理端「保存全部」与后台采集并发时，
        // 谁后写谁赢会静默丢掉对方的改动；带 ifVersion 后冲突可见（409）。
                const outcome = await mutateVideoLibrary<null>(
            (currentData) => {
                if (data.item || data.category) {
                    const newItem = (data.item || data.category) as NavigationItem;
                    return {
                        next: {
                            ...currentData,
                            navigationItems: [...(currentData.navigationItems || []), newItem],
                        },
                        result: null,
                    };
                }

                if (Array.isArray(data.navigationItems)) {
                    const existingMap = new Map((currentData.navigationItems || []).map(c => [c.id, c]));
                    const mergedItems = data.navigationItems.map((incomingCat: NavigationItem) => {
                        const existing = existingMap.get(incomingCat.id);
                        if (!existing) return incomingCat;
                        return {
                            ...existing,
                            ...incomingCat,
                            items: incomingCat.items && incomingCat.items.length > 0 ? incomingCat.items : existing.items,
                            subCategories: incomingCat.subCategories && incomingCat.subCategories.length > 0
                                ? incomingCat.subCategories.map(inSub => {
                                    const exSub = (existing.subCategories || []).find(s => s.id === inSub.id);
                                    if (!exSub) return inSub;
                                    return {
                                        ...exSub,
                                        ...inSub,
                                        items: inSub.items && inSub.items.length > 0 ? inSub.items : exSub.items,
                                    };
                                })
                                : existing.subCategories,
                        };
                    });

                    return {
                        next: {
                            ...currentData,
                            ...data,
                            navigationItems: mergedItems,
                        },
                        result: null,
                    };
                }

                return {
                    next: {
                        ...currentData,
                        ...data,
                    },
                    result: null,
                };
            },
            'Update videos data',
            { token: authCheck.githubToken || undefined }
        )

        if (!outcome.ok) {
            return NextResponse.json(
                { error: 'Conflict', message: '视频库正在被并发修改，请刷新后重试', retryable: true },
                { status: 409 }
            )
        }

        return NextResponse.json({ success: true })
    } catch (error) {
        console.error('Failed to save videos data:', error)
        return NextResponse.json(
            {
                error: 'Failed to save videos data',
                details: (error as Error).message
            },
            { status: 500 }
        )
    }
}

export async function PUT(request: Request) {
    try {
        const authCheck = await verifyAdminSession()
        if (!authCheck.ok) {
            return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
        }

        const payload = await request.json()
        /**
         * 缩水保护的二阶段确认参数**必须从文档里剥出来**：这两个字段是给守卫看的，
         * 留在 `next` 里会被原样写进 videos.json，污染正本且下次读取多两个野字段。
         */
        const { confirmLargeDeletion, expectedCount, ...data } = payload as NavigationData & {
            confirmLargeDeletion?: unknown
            expectedCount?: unknown
        }
        // 只认非负整数：字符串 / 小数 / 负数一律当没给，避免「带了参数但中枢解析不出」的第三种状态
        const declaredCount = Number.isInteger(expectedCount) && Number(expectedCount) >= 0 ? Number(expectedCount) : undefined

        // 整包保存也走版本校验：管理端「保存全部」与后台采集并发时，
        // 谁后写谁赢会静默丢掉对方的改动；带 ifVersion 后冲突可见（409）。
        const outcome = await mutateVideoLibrary<null>(
            () => ({ next: data as NavigationData, result: null }),
            'Update videos data',
            {
                token: authCheck.githubToken || undefined,
                confirmLargeDeletion: confirmLargeDeletion === true,
                expectedCount: declaredCount,
            }
        )

        if (!outcome.ok) {
            return NextResponse.json(
                { error: 'Conflict', message: '视频库正在被并发修改，请刷新后重试', retryable: true },
                { status: 409 }
            )
        }

        return NextResponse.json({ success: true })
    } catch (error) {
        const message = (error as Error)?.message ?? String(error)
        /**
         * 缩水拦截是按设计被拒，不是中枢故障：返回 409 并原样带上守卫给的文案
         * （里面写着该带哪个 expectedCount），管理端才能给出可执行的下一步。
         * 走 500 的话，一次正常的确认流程会被读成「保存失败」。
         */
        if (isVideoShrinkBlock(error)) {
            return NextResponse.json(
                {
                    success: false,
                    error: 'video_shrink_blocked',
                    message,
                    retryable: false,
                    retryWith: { confirmLargeDeletion: true },
                },
                { status: 409 }
            )
        }
        console.error('Failed to update videos data:', error)
        return NextResponse.json(
            {
                error: 'Failed to update videos data',
                details: message
            },
            { status: 500 }
        )
    }
}
