import { NextResponse } from 'next/server'
import { getFileContent, getFileContentWithStatus } from '@/lib/github'
import { loadNavigationCatalog, loadNavigationCategoryById } from '@/lib/navigation-catalog-read'
import { NAVIGATION_INDEX_PATH } from '@/lib/navigation-catalog-paths'
import { filterNavigationData, processNavigationData } from '@/lib/data-loader'
import { createRequestRateLimiter } from '@/lib/stream-budget'
import type { NavigationItemRaw } from '@/types/navigation'

// 2026-11-07 九维评审环境修复：本路由经 @/lib/github → @/lib/auth 引入 node:crypto，
// Next 16.4.2 的 Edge Runtime 不支持（Native module not found）；Next 16 已废弃 Edge，
// 官方建议改用 nodejs runtime。本路由只读 JSON，切到 nodejs 行为不变。
// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

const NAVIGATION_PATH = 'src/navsphere/content/navigation.json'
const JSON_HEADERS = { 'Content-Type': 'application/json' } as const

/** 分页上限：全站一级分类 15 个，上限 1000 只防脏参数，不作语义限制 */
const MAX_LIMIT = 1000

/**
 * 解析 ?limit / ?offset：只认纯数字；任一非法即返回 null（调用方按无参全量走，
 * 绝不因分页参数打错字就 400——读端点不因查询参数拒绝服务）。
 */
function parsePagination(searchParams: URLSearchParams): { limit: number; offset: number } | null {
  const rawLimit = searchParams.get('limit')
  if (rawLimit === null) return null
  if (!/^\d+$/.test(rawLimit)) return null
  const limit = Number(rawLimit)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) return null
  const rawOffset = searchParams.get('offset')
  let offset = 0
  if (rawOffset !== null) {
    if (!/^\d+$/.test(rawOffset)) return null
    offset = Number(rawOffset)
    if (!Number.isSafeInteger(offset)) return null
  }
  return { limit, offset }
}

/** 数一级分类下的站点总数：直属条目加全部子分类条目（与分片读侧同口径） */
function countCategoryItems(cat: {
  items?: unknown[]
  subCategories?: Array<{ items?: unknown[] }>
}): number {
  let n = Array.isArray(cat?.items) ? cat.items.length : 0
  if (Array.isArray(cat?.subCategories)) {
    for (const sub of cat.subCategories) n += Array.isArray(sub?.items) ? sub.items.length : 0
  }
  return n
}

/** 分片索引的形态校验：kind 与必填字段不符时返回 null，调用方回落整包派生 */
function parseNavigationIndex(raw: unknown): {
  sourceVersion: number
  totalItems: number
  categories: Array<{ id: string; title: string; itemCount: number }>
} | null {
  const idx = raw as {
    kind?: unknown
    sourceVersion?: unknown
    totalItems?: unknown
    categories?: unknown
  } | null
  if (!idx || idx.kind !== 'navhub-navigation-index') return null
  if (typeof idx.sourceVersion !== 'number' || typeof idx.totalItems !== 'number') return null
  if (!Array.isArray(idx.categories)) return null
  const categories: Array<{ id: string; title: string; itemCount: number }> = []
  for (const c of idx.categories as Array<Record<string, unknown>>) {
    if (typeof c?.id !== 'string' || typeof c?.itemCount !== 'number') return null
    categories.push({ id: c.id, title: typeof c.title === 'string' ? c.title : '', itemCount: c.itemCount })
  }
  return { sourceVersion: idx.sourceVersion, totalItems: idx.totalItems, categories }
}

/**
 * 公共只读入口的请求闸门（按调用方 + 进程总量双闸）。
 * 额度比其它只读口宽：首页多个组件（生态图谱 / 影院 / 收藏）都会打这条，
 * 整包读还带目录解析开销，洪峰要挡但不能挡掉正常浏览。
 */
const allowNavigation = createRequestRateLimiter({
  perMinute: 300,
  globalPerMinute: 3000,
  envPrefix: 'NAVHUB_API_HOME_NAV',
})

/**
 * GET /api/home/navigation：返回首页导航数据（仓库 navigation.json）。
 * 无参 = 整包（5 分钟 CDN 缓存）；?category=<id> = 单分类分片按需取数。
 *
 * 性能（2026-12-11）：整包 3.7MB、线上实测 ?limit=1 也要 76.9 秒（TTFB 2.7 秒、
 * 其余全是 832KB gzip 传输；Server-Timing 证实服务端取数仅约 0.9 秒），
 * 因此新增两档轻量形态，默认行为一字不改：
 * - ?limit=<n>&offset=<m>：只返回第 offset 起的 n 个一级分类（?limit=1
 *   此前被忽略、仍返回全量）；响应附加 total/limit/offset。
 * - ?summary=1：只返回分类结构（id/title/itemCount + totalItems），直接读
 *   几 KB 的分片索引、不碰 3.7MB 整包；索引缺失时回落整包派生。
 * 降级数据（中枢不可达回退构建期基线）一律 no-store：此前与整包同享
 * s-maxage=300，会把兜底基线缓存 5 分钟。
 */
export async function GET(request: Request) {
  if (!allowNavigation(request)) {
    return NextResponse.json(
      { error: '导航数据请求过于频繁，请稍后再试' },
      { status: 429, headers: { ...JSON_HEADERS, 'retry-after': '60', 'cache-control': 'no-store' } },
    )
  }
  const { searchParams } = new URL(request.url)
  const categoryId = searchParams.get('category')

  // 单分类按需取数（首页 flight 分片，2026-11-26 perf/flight-shard-1126）：
  // 只返回该分类经首页同一套处理（process + filter）后的形态，与首页
  // navigationData.navigationItems 里的条目逐字等值；不存在返回 404。
  // 优先读 U-36 单分类分片（只读该分类的片，不碰整包）；分片不可用
  //（doc 模式 / 索引缺失 / 版本撕裂）时回落整包读再取该分类。
  if (categoryId) {
    try {
      const hit = await loadNavigationCategoryById(categoryId)
      let raw = hit?.category ?? null
      // 降级判定：分片命中恒非降级（分片无构建期基线兜底）；回落整包时按整包的
      // degraded 裁定（与整包分支同口径）——降级基线不能进 60s 共享缓存。
      let degraded: boolean = hit?.degraded ?? false
      if (!raw) {
        const whole = await loadNavigationCatalog()
        degraded = whole.degraded
        raw = whole.data.navigationItems.find((c) => c.id === categoryId) ?? null
      }
      if (!raw) {
        return NextResponse.json(
          { error: '分类不存在' },
          { status: 404, headers: JSON_HEADERS },
        )
      }
      const processed = filterNavigationData(
        // 目录读（分片/整包）返回的是原始 JSON，只是类型上标成 NavigationData；
        // processNavigationData 是 raw→processed 的转换步，对已处理条目亦幂等
        //（health/hubId 的剥离与透传逻辑重复执行结果不变），故在此按 Raw 传入。
        processNavigationData({ navigationItems: [raw as NavigationItemRaw] }),
      )
      const category = processed.navigationItems[0]
      if (!category) {
        return NextResponse.json(
          { error: '分类不存在' },
          { status: 404, headers: JSON_HEADERS },
        )
      }
      return NextResponse.json(
        { category },
        {
          headers: {
            'Cache-Control': degraded
              ? 'no-store'
              : 's-maxage=60, stale-while-revalidate',
            ...JSON_HEADERS,
          },
        },
      )
    } catch (error) {
      console.error('Error in navigation category API:', error)
      return NextResponse.json(
        { error: '获取分类数据失败' },
        { status: 500, headers: JSON_HEADERS },
      )
    }
  }

  // 轻量结构档：?summary=1 只返回分类结构，不读 3.7MB 整包。
  // 首选分片索引（几 KB）；索引缺失/形状不对时回落整包派生，端点永不因此 500。
  if (searchParams.get('summary') === '1') {
    const summaryStartedAt = performance.now()
    try {
      const index = parseNavigationIndex(await getFileContent(NAVIGATION_INDEX_PATH))
      if (index) {
        const page = parsePagination(searchParams)
        const categories = page
          ? index.categories.slice(page.offset, page.offset + page.limit)
          : index.categories
        return NextResponse.json(
          {
            totalItems: index.totalItems,
            sourceVersion: index.sourceVersion,
            categories,
            ...(page ? { total: index.categories.length, limit: page.limit, offset: page.offset } : {}),
          },
          {
            headers: {
              'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=600',
              'Server-Timing': `nav;dur=${Math.round((performance.now() - summaryStartedAt) * 10) / 10}`,
              ...JSON_HEADERS,
            },
          },
        )
      }
    } catch (error) {
      console.error('Error in navigation summary API (index read), falling back to whole doc:', error)
    }
    // 回落：整包派生结构档（与下文整包读同一份数据，不再读第二次）。
  }

  const startedAt = performance.now()
  try {
    const { data, degraded } = await getFileContentWithStatus(NAVIGATION_PATH)
    const dur = Math.round((performance.now() - startedAt) * 10) / 10
    // 降级数据一律 no-store：兜底基线不能进 5 分钟 CDN 缓存。
    const cacheControl = degraded ? 'no-store' : 'public, s-maxage=300, stale-while-revalidate=3600'
    if (searchParams.get('summary') === '1') {
      const items = Array.isArray((data as { navigationItems?: unknown })?.navigationItems)
        ? (data as {
            navigationItems: Array<{
              id?: string
              title?: string
              items?: unknown[]
              subCategories?: Array<{ items?: unknown[] }>
            }>
          }).navigationItems
        : []
      const categories = items.map((c) => ({
        id: typeof c?.id === 'string' ? c.id : '',
        title: typeof c?.title === 'string' ? c.title : '',
        itemCount: countCategoryItems(c),
      }))
      const totalItems = categories.reduce((acc, c) => acc + c.itemCount, 0)
      const page = parsePagination(searchParams)
      const sliced = page ? categories.slice(page.offset, page.offset + page.limit) : categories
      return NextResponse.json(
        {
          totalItems,
          sourceVersion: null,
          categories: sliced,
          ...(page ? { total: categories.length, limit: page.limit, offset: page.offset } : {}),
        },
        {
          headers: {
            'Cache-Control': cacheControl,
            'Content-Type': 'application/json',
            'Server-Timing': `nav;dur=${dur}`,
          },
        },
      )
    }
    const page = parsePagination(searchParams)
    if (page && Array.isArray((data as { navigationItems?: unknown })?.navigationItems)) {
      const items = (data as { navigationItems: unknown[] }).navigationItems
      const sliced = items.slice(page.offset, page.offset + page.limit)
      return NextResponse.json(
        {
          ...(data as Record<string, unknown>),
          navigationItems: sliced,
          total: items.length,
          limit: page.limit,
          offset: page.offset,
        },
        {
          headers: {
            'Cache-Control': cacheControl,
            'Content-Type': 'application/json',
            'Server-Timing': `nav;dur=${dur}`,
          },
        },
      )
    }
    return NextResponse.json(data, {
      headers: {
        'Cache-Control': cacheControl,
        'Content-Type': 'application/json',
        'Server-Timing': `nav;dur=${dur}`,
      },
    })
  } catch (error) {
    console.error('Error in navigation API:', error)
    return NextResponse.json(
      { error: '获取导航数据失败' },
      {
        status: 500,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
      },
    )
  }
}
