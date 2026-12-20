import { apiInternalError } from '@/lib/api-error'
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
import { applyVideoTotalCounts, countVisibleVideos } from '@/lib/video-count'
import { isVideoShrinkBlock } from '@/lib/video-write-guard'
import { signCategory, signIcon } from '@/lib/media-proxy'
import type { NavigationItem, NavigationCategory, NavigationData, NavigationSubItem } from '@/types/navigation'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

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

// 压紧分类数据：去重字段、封面换预签代理地址，供客户端全量池用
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
const CARD_VC_KEYS = ['type', 'sourceType', 'durationSec', 'author', 'stats', 'subCategoryTitle', 'tags', 'difficulty', 'publishedAt', 'qualityScore', 'freshnessScore', 'pinned'] as const
const CARD_CAT_TOP = ['id', 'title', 'description', 'icon', 'enabled', 'totalCount'] as const
const CARD_SUB_TOP = ['id', 'title', 'description', 'totalCount'] as const

// 只保留卡片渲染需要的视频条目字段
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

// 只保留卡片渲染需要的分类字段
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

// 把分类转成播放列表索引（只留 id/标题/启用态/有无视频配置）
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

// 在全部分类里按 id 找视频，找不到返回 null
function findVideoById(categories: NavigationItem[], id: string): NavigationSubItem | null {
  for (const cat of categories) {
    for (const it of cat.items || []) if (it.id === id) return it
    for (const sub of cat.subCategories || []) {
      for (const it of sub.items || []) if (it.id === id) return it
    }
  }
  return null
}

// 按 offset/limit 切一片分类下的视频条目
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


// 统计一组分类下的视频条目总数（模块级：card 分支在 GET 内局部定义之前就要用）
function countCategoryItems(cats: NavigationItem[]): number {
  return cats.reduce(
    (n, c) => n + (c.items?.length ?? 0) + (c.subCategories ?? []).reduce((m, sub) => m + (sub.items?.length ?? 0), 0),
    0,
  )
}

// 解析非负整数 query 参数，非法返回 undefined
function parseCount(raw: string | null): number | undefined {
  if (raw === null) return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return undefined
  return Math.floor(n)
}

/** 公开只读响应的缓存头：目录按分钟级变化，允许 CDN/浏览器短缓存 + 后台刷新。 */
const PUBLIC_CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=300'

/** 默认（无参数）每（子）分类下发条数：首屏够用，整包走 full=1 显式 opt-in。 */
const DEFAULT_PAGE_LIMIT = 10
/** 单分类分页上限：防 limit=100000 把响应重新撑成整包（full=1 除外）。 */
const MAX_PAGE_LIMIT = 500

// FNV-1a 内容哈希作 ETag：目录未变时 304 省下整包传输（9.7MB 级问题的另一半）。
// 弱校验 W/"…"：哈希按未压缩文本算，同一 ETag 跨 Next 下游 br/gzip/
// identity 变体共用——语义等价、字节不同只能弱校验（RFC 9110 §8.8.1），
// 强 ETag 跨编码共用会让共享缓存把一种编码的体当另一种复用。
function etagOf(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return 'W/"' + (h >>> 0).toString(16) + '-' + text.length.toString(16) + '"'
}

/** 带 ETag/Cache-Control 的 JSON 响应；If-None-Match 命中回 304 空体。 */
function cachedJson(request: Request, body: unknown, headers: Record<string, string> = {}): Response {
  const text = JSON.stringify(body)
  const etag = etagOf(text)
  // Vary: Accept-Encoding 与 Cache-Control/ETag 同批声明（200/304 一致）：
  // 表示随下游压缩编码变化，共享缓存必须按编码分键，不能只靠 Next
  // 压缩中间件在部分变体上补声明。
  const all = { ...headers, 'Cache-Control': PUBLIC_CACHE_CONTROL, ETag: etag, Vary: 'Accept-Encoding' }
  // 弱比较：存量客户端手里的旧强 ETag（无 W/）同样命中 304。
  const inm = request.headers.get('if-none-match') ?? ''
  const opaque = etag.replace(/^W\//, '')
  const matched = inm.split(',').some((v) => v.trim() === '*' || v.trim().replace(/^W\//, '') === opaque)
  if (matched) {
    return new Response(null, { status: 304, headers: all })
  }
  return new Response(text, { headers: { ...all, 'Content-Type': 'application/json' } })
}

/**
 * 读取视频库。
 *
 * 公开口径规则（R08）：GET 公开当且仅当数据已在公开端点可读——视频库
 * 本就是 /videos 公开页的渲染源；写方法仍须 verifyAdminSession。
 * 后续加字段时先过这条规则：含密钥/内部信息的字段不得进 GET 响应。
 *
 * 查询参数（全部可选）：
 *   - （无参数）     默认瘦身分页：卡片投影 + 每（子）分类前 10 条 + ETag/短缓存。
 *                    历史默认整包（线上实测 33s/9.7MB）已下线，整包须显式 `full=1`。
 *   - `full=1`       整包原样（管理/导出 opt-in，向后兼容旧默认语义）。
 *   - `compact=1`    剥离 `chapters` / `transcript`（单条最大字段）。列表页只需要标题/封面/作者。
 *   - `categoryId=`  只返回指定分类，便于管理端按分类加载。
 *   - `limit` / `offset`  对**每个分类内**的条目分页（结构与消费方解析方式保持一致，
 *     不把分类本身拍平成一维列表）。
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
            const item = findVideoById(categories, videoId)
            // 查不到是 404 不是 200 {item:null}（fullscan-1211 M6）：调用方
            // 凭状态码区分「视频不存在」与「取数成功但为空」。
            if (!item) {
                return NextResponse.json({ error: 'video not found', id: videoId }, { status: 404 })
            }
            return NextResponse.json({ item })
        }
        if (searchParams.get('view') === 'index') {
            return cachedJson(request, { navigationItems: toPlaylistIndex(categories) })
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
            // totalCount 走可见口径同源补齐（58q8 ③）：投影白名单带 totalCount，
            // 原始文档没有这个字段，不补的话客户端换上卡片数据后总数就漂移。
            const counted = applyVideoTotalCounts({ navigationItems: [signed] }).navigationItems[0] as NavigationItem
            const cardLimit = parseCount(searchParams.get('limit'))
            const cardOffset = parseCount(searchParams.get('offset')) ?? 0
            const projected = projectCardCategory(counted)
            const paged = cardLimit === undefined
                ? projected
                : pageCategory(projected, cardOffset, Math.min(cardLimit, MAX_PAGE_LIMIT))
            return cachedJson(request, { navigationItems: [paged] }, {
                'X-Total-Items': String(countCategoryItems([projected])),
                'X-Returned-Items': String(countCategoryItems([paged])),
            })
        }

        const summary = searchParams.get('summary') === '1'
        const compact = searchParams.get('compact') === '1'
        const categoryId = searchParams.get('categoryId')
        const limit = parseCount(searchParams.get('limit'))
        const offset = parseCount(searchParams.get('offset')) ?? 0

        // 统计一组分类下的视频条目总数
        const countItems = (cats: NavigationItem[]) =>
            cats.reduce(
                (n, c) =>
                    n +
                    (c.items?.length ?? 0) +
                    (c.subCategories ?? []).reduce((m, s) => m + (s.items?.length ?? 0), 0),
                0,
            )

        // 总数走可见口径（58q8 ③）：与 /videos SSR totalCount、客户端概览
        // 同源；countItems 只数「本次实际返回条数」，不再冒充总数。
        const totalItems = countVisibleVideos(categories)

        const searchQuery = (searchParams.get('q') || searchParams.get('search'))?.trim().toLowerCase()
        if (searchQuery) {
            const matches: NavigationSubItem[] = []
            for (const cat of categories) {
                if (categoryId && cat.id !== categoryId) continue
                // 搜索同样只认可见口径：停用分类/子分类/条目不进结果与总数
                if (cat.enabled === false) continue
                for (const it of cat.items || []) {
                    if (it.enabled === false) continue
                    if (
                        it.title?.toLowerCase().includes(searchQuery) ||
                        it.description?.toLowerCase().includes(searchQuery) ||
                        it.videoConfig?.author?.toLowerCase().includes(searchQuery)
                    ) {
                        matches.push(it)
                    }
                }
                for (const sub of cat.subCategories || []) {
                    if (sub.enabled === false) continue
                    for (const it of sub.items || []) {
                        if (it.enabled === false) continue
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
            const pagedMatches = matches.slice(offset, offset + Math.min(limit ?? 20, MAX_PAGE_LIMIT)).map((it) => signIcon(stripHeavyFields(it)))
            return cachedJson(
                request,
                {
                    // 不 spread 原始 data：replacementHistory 是运维侧替换
                    // 记录（fullscan-1211 M6），公开响应只给消费方要的字段。
                    videos: pagedMatches,
                    total: matches.length,
                    navigationItems: []
                },
                {
                    'X-Total-Items': String(matches.length),
                    'X-Returned-Items': String(pagedMatches.length),
                    'X-Has-More': String(offset + pagedMatches.length < matches.length),
                },
            )
        }

        const cursor = decodeVideoCursor(searchParams.get('cursor'))
        const pageSize = Math.min(limit ?? 20, MAX_PAGE_LIMIT)
        const full = searchParams.get('full') === '1'
        // 无任何显式视图参数 = 默认瘦身分页（历史整包默认已下线，见上方注释）：
        // 卡片投影 + 每（子）分类前 DEFAULT_PAGE_LIMIT 条，形状仍是 navigationItems。
        const isDefaultView = !full && !summary && !compact && !categoryId && limit === undefined && !cursor

        let selected = categoryId ? categories.filter(c => c.id === categoryId) : categories
        if (isDefaultView) {
            selected = applyVideoTotalCounts({ navigationItems: selected }).navigationItems
                .map(c => pageCategory(projectCardCategory(signCategory(c)), 0, DEFAULT_PAGE_LIMIT))
        } else if (summary) selected = selected.map(summarizeCategory)
        else if (compact) {
            // compact 喂公开客户端全量池：先按可见口径补 totalCount 再压紧，
            // 客户端概览计数与 SSR 同源（58q8 ③）。summary 是管理端看板，
            // 需要含停用的全量口径，不在此列。
            selected = applyVideoTotalCounts({ navigationItems: selected }).navigationItems.map(compactCategory)
        }

        let nextCursor: VideoCursor | null = null
        if (cursor && categoryId) {
            // 游标模式：只在单分类内分页（跨分类的游标需要复合键，收益不抵复杂度）
            selected = selected.map(c => {
                const paged = pageCategoryByCursor(c, cursor, pageSize)
                if (paged.nextCursor) nextCursor = paged.nextCursor
                return paged.category
            })
        } else if (limit !== undefined && !full) {
            selected = selected.map(c => pageCategory(c, offset, Math.min(limit, MAX_PAGE_LIMIT)))
        }

        const returnedItems = countItems(selected)
        const pageHeaders: Record<string, string> = {
            'X-Total-Items': String(totalItems),
            'X-Returned-Items': String(returnedItems),
            'X-Has-More': String(returnedItems < totalItems),
            ...(nextCursor ? { 'X-Next-Cursor': encodeVideoCursor(nextCursor) } : {}),
        }
        // summary/full 是管理/导出面，不进公开缓存；其余公开只读面带 ETag 短缓存。
        if (summary || full) {
            return NextResponse.json({ navigationItems: selected }, { headers: pageHeaders })
        }
        return cachedJson(request, { navigationItems: selected }, pageHeaders)
    } catch (error) {
        console.error('Failed to fetch videos data:', error)
        // 故障与空库必须可区分（fullscan-1211 M6）：此前 catch 返回 200 +
        // 空数组，监控与调用方都把故障当「没有视频」。502 + 错误体，
        // 调用方的降级路径（!res.ok）本就存在。
        return NextResponse.json(
            { error: 'videos data unavailable', navigationItems: [] },
            { status: 502 },
        )
    }
}


/**
 * POST /api/videos：新增视频分类或整包合并保存（带版本校验）。
 * 须管理员身份。
 */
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
        return apiInternalError('videos/route.ts', error, 'Failed to save videos data')
    }
}

/**
 * PUT /api/videos：整包覆盖保存视频库（带版本校验与缩水保护）。
 * 须管理员身份。
 */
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
