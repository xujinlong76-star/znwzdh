import type { Metadata } from 'next'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { hubGet } from '@/lib/server/hub'
import { loadHotlist } from '@/lib/server/brief'
import type { HubSite, HubPluginItem } from '@/lib/navhub-api'
import type { PluginRankGroups } from '@/lib/plugins/marketplace-rankings'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { normalizeSearchQuery } from '@/lib/search-page'
import HotView from './hot-view'

/**
 * 榜单页（服务端取数 + 客户端岛）。
 *
 * 为什么服务端化：站点卡片的 `/site/{id}` 内链要进 SSR HTML；改版前整页
 * useEffect 取数，爬虫首轮只看到骨架屏。取数顺带把 metadata 从 layout
 * 收回 page（layout 只剩骨架，已删除）。
 *
 * revalidate=300：与 /api/hotlist、/api/brief/today 的服务端取数
 * （lib/server/brief.ts loadHotlist/loadBriefToday 默认 300）对齐；
 * 热榜每小时才抓一次，300 秒缓存不丢新鲜度。/hot 是爬虫面，
 * 缓存让重复抓取不再每次打穿中枢。
 */

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: '今日热榜',
    description: '全网热榜（微博/百度/头条/抖音/B站）每小时汇总一次，另附站内新品榜与插件排行',
    alternates: { canonical: '/hot' },
    ...(await pageShareMetadata({
      url: '/hot',
      title: '今日热榜',
      description: '全网热榜（微博/百度/头条/抖音/B站）每小时汇总一次，另附站内新品榜与插件排行',
    })),
  }
}

export const revalidate = 300

type RankHit = { site: HubSite }

type HubPluginsResponse = { items: HubPluginItem[]; total: number }

/**
 * 插件排行取数口径与市场首页三榜 + 默认排序完全一致（P2-10）：
 * trending = 市场默认排序「7 天飙升榜」，popular / rating / fresh
 * 与市场页同 endpoint、同 limit=5；失败各自降级为空数组，不拖垮站点榜。
 */
const PLUGIN_RANK_LIMIT = 5

/** 两个榜单共用一次服务端取数；失败各自降级为空数组 */
async function loadHot() {
  const [
    trendingRes,
    freshRes,
    pluginTrendingRes,
    pluginPopularRes,
    pluginRatingRes,
    pluginFreshRes,
    categoriesRes,
    // 2026-11-29 真实热榜轮：trending 页签的数据源从站内排行切为
    // 全网平台热榜（只读 loadHotlist，不改 lib/server/brief.ts）。
    // trending 一路仍取：initialTrending 供 HotView 算冷/热双态
    // （新品卡片的徽标口径）与 degraded 判定，不再渲染成榜单。
    hotlist,
  ] = await Promise.all([
      hubGet<{ hits: RankHit[] }>('/api/rank/trending?limit=30', 60),
      hubGet<{ hits: RankHit[] }>('/api/rank/new?limit=30', 60),
      hubGet<HubPluginsResponse>(`/api/plugins?sort=trending&limit=${PLUGIN_RANK_LIMIT}`, 60),
      hubGet<HubPluginsResponse>(`/api/plugins?sort=popular&limit=${PLUGIN_RANK_LIMIT}`, 60),
      hubGet<HubPluginsResponse>(`/api/plugins?sort=rating&limit=${PLUGIN_RANK_LIMIT}`, 60),
      hubGet<HubPluginsResponse>(`/api/plugins?sort=new&limit=${PLUGIN_RANK_LIMIT}`, 60),
      // 2026-11-21：取分类表用于卡片标签清洗——/hot 的站点卡此前直接渲染
      // site.tags 原始值，于是 # ai-编程 / # 对话ai / # ai赋能 这类分类 slug
      // 和大小写失范标签直接漏到界面。清洗需要"分类名集合"做重复判定。
      hubGet<Array<{ title?: string; name?: string; subcategories?: Array<{ title?: string; name?: string }> }>>(
        '/api/categories',
        3600,
      ),
      loadHotlist(),
    ])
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
    // 全网热榜（trending 页签的新数据源）：中枢不可达时为 null，
    // 是失败不是空，HotView 走降级提示 + 重试，不渲染空态冒充内容
    hotlist,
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

export default async function HotPage({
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
  const { trending, fresh, hotlist, degraded, pluginRankings, pluginDegraded, categoryNames } =
    await loadHot()
  return (
    <Container as="main" id="main-content">
      <div className="py-4 sm:py-8 space-y-5 sm:space-y-6">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '全网热榜', path: '/hot' },
          ]}
        />
        <HotView
          initialTrending={trending}
          initialFresh={fresh}
          initialHotlist={hotlist}
          degraded={degraded}
          initialPluginRankings={pluginRankings}
          pluginDegraded={pluginDegraded}
          initialTab={initialTab}
          initialFilterQuery={initialFilterQuery}
          categoryNames={categoryNames}
        />
      </div>
      <Footer />
    </Container>
  )
}
