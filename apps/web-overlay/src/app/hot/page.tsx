import { Suspense } from 'react'
import type { Metadata } from 'next'
import { cacheLife, cacheTag } from 'next/cache'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { homeCacheLife } from '@/lib/server/home-cache-life'
import { Skeleton } from '@/components/ui/skeleton'
import { PageShell } from '@/components/page-shell'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { breadcrumbLd, itemListLd } from '@/lib/seo/json-ld'
import { hubGetWithRetry } from '@/lib/server/hub'
import type { HubPluginItem } from '@/lib/navhub-api/plugins'
import type { HubSite } from '@/lib/navhub-api/types'
import type { PluginRankGroups } from '@/lib/plugins/marketplace-rankings'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { normalizeSearchQuery } from '@/lib/search-page'
import { parseDomain } from '@/lib/rank-mode'
import { hotMetaDescription } from '@/lib/seo/site-description'
import HotView from './hot-view'
import { projectHotSites } from '@/lib/hot-site-projection'

/**
 * 榜单页（服务端取数 + 客户端岛）。
 *
 * 为什么服务端化：站点卡片的 `/site/{id}` 内链要进 SSR HTML；改版前整页
 * useEffect 取数，爬虫首轮只看到骨架屏。取数顺带把 metadata 从 layout
 * 收回 page（layout 只剩骨架，已删除）。
 *
 * revalidate=60：与中枢 /api/rank/* 的 maxAge 对齐；/hot 是爬虫面，
 * 缓存让重复抓取不再每次打穿中枢排序查询。
 */

/** 榜单条目数实算（use cache 60s，与页面 loadHot 同源同缓存）：数字只来自真实返回长度 */
async function getHotCounts(): Promise<{ siteEntries: number; pluginEntries: number } | null> {
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  const [trending, plugins] = await Promise.all([
    hubGetWithRetry<{ hits: RankHit[] }>('/api/rank/trending?limit=30', 0, 3000, 0),
    hubGetWithRetry<HubPluginsResponse>('/api/plugins?sort=trending&limit=5', 0, 3000, 0),
  ])
  // 失败结果短命（与首页 homeCacheLife 同口径）：null 被 30/60/600 缓存时
  // 正文榜单已恢复、metadata 仍 noindex+兜底描述（2026-12-24 线上实测）。
  const failed = !trending || !Array.isArray(trending.hits)
  cacheLife(homeCacheLife(failed))
  if (failed) return null
  return {
    siteEntries: trending.hits.length,
    pluginEntries: plugins && Array.isArray(plugins.items) ? plugins.items.length : 0,
  }
}

// 热榜页元信息：描述含实时站点数（取自 getHotCounts）。
export async function generateMetadata(): Promise<Metadata> {
  const counts = await getHotCounts()
  const description = counts
    ? hotMetaDescription(counts)
    : '按热度排序的热门站点与插件排行'
  return {
    title: '今日热榜',
    description,
    alternates: { canonical: '/hot' },
    // 降级壳不收录（与 /brief、/scenes 同口径）：榜单取不到或两榜皆空时
    // 页面只剩降级提示，仍可索引会把空壳喂给搜索引擎（soft 404）。
    ...(!counts || counts.siteEntries + counts.pluginEntries === 0
      ? { robots: { index: false, follow: true } }
      : {}),
    ...(await pageShareMetadata({
      url: '/hot',
      title: '今日热榜',
      description,
    })),
  }
}

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

type RankHit = { site: HubSite }

type HubPluginsResponse = { items: HubPluginItem[]; total: number }

/**
 * 插件排行取数口径与市场首页三榜 + 默认排序完全一致（P2-10）：
 * trending = 市场默认排序「7 天飙升榜」，popular / rating / fresh
 * 与市场页同 endpoint、同 limit=5；失败各自降级为空数组，不拖垮站点榜。
 */
const PLUGIN_RANK_LIMIT = 5

/**
 * Cache Components 分档取数（试点）：
 * - 榜单段（站点榜 + 插件四榜）：'use cache' 60s，与中枢 /api/rank/* maxAge 对齐；
 * - 分类名段：'use cache' 3600s（低频变更，独立分档不被榜单刷新连带）；
 * 两段都打 HUB_CACHE_TAG，写侧 revalidateTag 主动失效；内部 hubGet 传 0
 * 不叠 fetch Data Cache，避免双轨不一致。失败各自降级为空数组（口径不变）。
 */
/** 榜单段原始取数（不缓存）：每路 3s 超时、失败重试一次（单路最坏 6s）。
 * 2026-12-12 手机端实测骨架 >10s：原 10s 超时 + 重试 + catch 整组重取，
 * 最坏约 40s。榜单是可降级面，有界失败进降级态比无限骨架好。 */
async function fetchHotRanks() {
  const [trendingRes, freshRes, pluginTrendingRes, pluginPopularRes, pluginRatingRes, pluginFreshRes] =
    await Promise.all([
      hubGetWithRetry<{ hits: RankHit[]; recomputedAt?: number | null }>('/api/rank/trending?limit=30', 0, 3000, 0),
      hubGetWithRetry<{ hits: RankHit[] }>('/api/rank/new?limit=30', 0, 3000, 0),
      hubGetWithRetry<HubPluginsResponse>(`/api/plugins?sort=trending&limit=${PLUGIN_RANK_LIMIT}`, 0, 3000, 0),
      hubGetWithRetry<HubPluginsResponse>(`/api/plugins?sort=popular&limit=${PLUGIN_RANK_LIMIT}`, 0, 3000, 0),
      hubGetWithRetry<HubPluginsResponse>(`/api/plugins?sort=rating&limit=${PLUGIN_RANK_LIMIT}`, 0, 3000, 0),
      hubGetWithRetry<HubPluginsResponse>(`/api/plugins?sort=new&limit=${PLUGIN_RANK_LIMIT}`, 0, 3000, 0),
    ])
  return { trendingRes, freshRes, pluginTrendingRes, pluginPopularRes, pluginRatingRes, pluginFreshRes }
}

async function loadHotRanksCached() {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  const ranks = await fetchHotRanks()
  // 首开可用（58q8 ①）：核心榜（trending）失败时抛错——Next 不缓存抛错的
  // 'use cache' 结果，降级榜不会被缓存 60s 钉住首访用户；外层 catch 后
  // 不缓存直取再试。插件榜单路失败仍按旧口径降级为空组（不拖垮站点榜）。
  if (!ranks.trendingRes) throw new Error('hot-ranks-unavailable')
  return ranks
}

async function loadHotRanks() {
  try {
    return await loadHotRanksCached()
  } catch {
    // 核心榜失败不再整组重取（那会把骨架再拖一轮最坏 6s+）：直接降级空组，
    // HotView 已有降级提示 + 重试按钮承接；抛错结果不进 'use cache'，
    // 下一次请求仍会重新取数自愈。
    return {
      trendingRes: null,
      freshRes: null,
      pluginTrendingRes: null,
      pluginPopularRes: null,
      pluginRatingRes: null,
      pluginFreshRes: null,
    }
  }
}

async function loadCategoryNames() {
  'use cache'
  cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })
  cacheTag(HUB_CACHE_TAG)
  // 2026-11-21：取分类表用于卡片标签清洗——/hot 的站点卡此前直接渲染
  // site.tags 原始值，于是 # ai-编程 / # 对话ai / # ai赋能 这类分类 slug
  // 和大小写失范标签直接漏到界面。清洗需要"分类名集合"做重复判定。
  const categoriesRes = await hubGetWithRetry<
    Array<{ title?: string; name?: string; subcategories?: Array<{ title?: string; name?: string }> }>
  >('/api/categories', 0)
  return categoriesRes
}

/** 两个榜单共用一次服务端取数；失败各自降级为空数组 */
async function loadHot() {
  const [
    { trendingRes, freshRes, pluginTrendingRes, pluginPopularRes, pluginRatingRes, pluginFreshRes },
    categoriesRes,
  ] = await Promise.all([loadHotRanks(), loadCategoryNames()])
  /**
   * 收集全部分类名（一级 + 二级）供卡片标签清洗使用。
   *
   * /api/categories 返回的是树：一级带 subcategories。这里展开成扁平集合，
   * 供 tag-hygiene 的 isPollutedTag 判断「这个标签是否只是分类名的复读」。
   * 取不到（中枢降级）时返回空集——清洗退化为只做 slug/大小写规范化，
   * 不会因为拿不到分类表而让标签全部消失。
   */
  const categoryNames: string[] = []
  for (const c of categoriesRes ?? []) {
    const top = String(c?.title ?? c?.name ?? '').trim()
    if (top) categoryNames.push(top)
    for (const sub of c?.subcategories ?? []) {
      const s2 = String(sub?.title ?? sub?.name ?? '').trim()
      if (s2) categoryNames.push(s2)
    }
  }

  const pick = (res: { hits: RankHit[] } | null): HubSite[] =>
    (res?.hits ?? []).map((h) => h.site).filter((s): s is HubSite => Boolean(s))
  const pickPlugins = (res: HubPluginsResponse | null): HubPluginItem[] => res?.items ?? []
  return {
    trending: pick(trendingRes),
    fresh: pick(freshRes),
    // 上次热度重算时刻：无事件行时 null，前端不显示、不编造
    recomputedAt: trendingRes?.recomputedAt ?? null,
    degraded: trendingRes === null || freshRes === null,
    pluginRankings: {
      trending: pickPlugins(pluginTrendingRes),
      popular: pickPlugins(pluginPopularRes),
      rating: pickPlugins(pluginRatingRes),
      fresh: pickPlugins(pluginFreshRes),
    } satisfies PluginRankGroups,
    categoryNames,
    pluginDegraded:
      pluginTrendingRes === null ||
      pluginPopularRes === null ||
      pluginRatingRes === null ||
      pluginFreshRes === null,
  }
}

/**
 * 热榜服务端页：读 ?tab=/?fq=/?domain= 作首帧初值，loadHot 取榜。
 *
 * 数据来源：服务端 loadHot（趋势/新站/插件排行）。
 */
export default function HotPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  return (
    <>
      <PageShell as="main" id="main-content" width="list">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '热榜', path: '/hot' },
          ]}
          jsonLd={false}
        />
        <Suspense fallback={<HotBodySkeleton />}>
          <HotBody searchParams={searchParams} />
        </Suspense>
      </PageShell>
      <Footer />
    </>
  )
}

function HotBodySkeleton() {
  return (
    <div role="status" aria-label="正在加载热榜" className="space-y-4">
      <p className="text-sm text-muted-foreground">正在加载热榜…</p>
      <Skeleton className="h-10 rounded-xl" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Skeleton className="h-56 rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
      </div>
    </div>
  )
}

async function HotBody({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = await searchParams
  // U-239 + U-240：深链首帧初值——?tab= 决定首帧页签、?fq= 决定首帧筛选词，
  // 服务端直出，不再等挂载 effect 才恢复（消掉深链先 trending/全量再闪切）。
  // 非法 tab 回落 trending；fq 走 normalizeSearchQuery 口径（截断 256）。
  // canonical 仍固定 /hot，?fq=/?tab= 变体由 canonical 收敛，无需新增 robots 规则。
  const tabParam = Array.isArray(sp.tab) ? sp.tab[0] : sp.tab
  const initialTab = tabParam === 'new' ? 'new' : tabParam === 'plugins' ? 'plugins' : 'trending'
  const initialFilterQuery = normalizeSearchQuery(sp.fq)
  // 2026-11-21：?domain= 领域分榜的首帧值（非法值由 parseDomain 归一到 all）
  const domainParam = Array.isArray(sp.domain) ? sp.domain[0] : sp.domain
  const initialDomain = parseDomain(domainParam)
  const { trending, fresh, recomputedAt, degraded, pluginRankings, pluginDegraded, categoryNames } =
    await loadHot()
  // ItemList 只列默认视图可见集（trending 且无 fq/domain 筛选）：canonical
  // 收敛的变体视图不输出，避免结构化数据与可见列表不一致。origin 只认
  // 配置口径（NAVHUB_SITE_URL，生产为 www），缺失/空榜不输出空清单；
  // 不读请求头取 origin——那会把静态路由拖成动态渲染。
  const origin = configuredSiteOrigin()
  const isDefaultView =
    initialTab === 'trending' && !initialFilterQuery && initialDomain === 'all'
  // BreadcrumbList 与 generateMetadata 共用 getHotCounts 可索引判定：
  // 榜单取不到或两榜皆空的 noindex 降级壳不再漏结构化数据，可见面包屑
  // 仍在静态壳渲染（jsonLd={false}）。getHotCounts 为 'use cache'，
  // 与 metadata 同请求复用缓存，不新增中枢取数面。
  const counts = await getHotCounts()
  const indexable = counts !== null && counts.siteEntries + counts.pluginEntries > 0
  return (
    <>
      {origin && indexable ? (
        <JsonLd
          data={breadcrumbLd(origin, [
            { label: '首页', path: '/' },
            { label: '热榜', path: '/hot' },
          ])}
        />
      ) : null}
      {origin && isDefaultView && trending.length > 0 ? (
        <JsonLd
          data={itemListLd(
            origin,
            trending.map((s) => ({ id: s.id, title: s.title })),
            '今日热榜',
          )}
        />
      ) : null}
      <HotView
        initialTrending={projectHotSites(trending)}
        initialFresh={projectHotSites(fresh)}
        recomputedAt={recomputedAt}
        degraded={degraded}
        initialPluginRankings={pluginRankings}
        pluginDegraded={pluginDegraded}
        initialTab={initialTab}
        initialFilterQuery={initialFilterQuery}
        initialDomain={initialDomain}
        categoryNames={categoryNames}
      />
    </>
  )
}
