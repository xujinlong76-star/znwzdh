import type { Metadata } from 'next'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { JsonLd } from '@/components/json-ld'
import { hubGet } from '@/lib/server/hub'
import { PluginMarketBoard } from '@/components/plugin-market-board'
import {
  isShortlinkInvalidNotice,
  SHORTLINK_INVALID_NOTICE,
} from '@/lib/shortlink-notice'
import {
  buildMarketplaceQuery,
  DEFAULT_MARKETPLACE_SORT,
  parseMarketplaceFilters,
} from '@/lib/plugins/marketplace-filters'
import type { HubPluginFacets, HubPluginItem } from '@/lib/navhub-api'
import { marketplaceCollectionLd } from '@/lib/seo/json-ld'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { pageShareMetadata } from '@/lib/seo/metadata'

/**
 * 插件市场首页（服务端取数 + 客户端岛渲染）。
 *
 * 为什么服务端化（Batch E，2026-10-21）：插件卡片的 `/marketplace/{slug}`
 * 内链必须进 **SSR HTML**。改版前整页是客户端组件、useEffect 取数，
 * link-graph 实测 64 个插件详情页 100% 孤岛。现在服务端取数经 props
 * 下发给 PluginMarketBoard 岛，首帧渲染即 SSR。
 *
 * 筛选口径与客户端同源：`parseMarketplaceFilters` 是纯函数，深链
 * （/marketplace?q=xxx&kind=yyy）服务端解析同一套参数取数——筛选视图
 * 同样 SSR 直出，不是只有默认视图有内容。
 *
 * revalidate=60：插件市场是低频变更内容，爬虫面走 Data Cache（Phase 6a
 * 口径）。hubGet 失败返回 null → 岛挂载后自动客户端重取 + 降级提示。
 *
 * 无筛选时才取精选与三榜（与岛内 effect 同款条件）：避免筛选视图带无关推荐。
 */

type HubPluginsResponse = { items: HubPluginItem[]; total: number; facets?: HubPluginFacets }

type RankGroups = {
  popular: HubPluginItem[]
  rating: HubPluginItem[]
  fresh: HubPluginItem[]
}

/** `/api/plugins` 单页上限 100（服务端硬限制），SSR 种子必须按 offset 取全。 */
const MARKET_LIST_PAGE_SIZE = 100
/** 首屏 SSR 最多种 300 个详情链接，避免插件规模失控时无限串行取数；其余仍有 sitemap。 */
const MARKET_SSR_LIMIT = 300

/**
 * 取全市场列表（受 MARKET_SSR_LIMIT 约束）。
 *
 * 之前直接写 `limit=1000` 会被 API 静默截到 100：市场超过 100 个插件后，
 * 第 101 个之后的详情页又变成没有首页内链的孤岛（正是服务端化要修的问题）。
 */
async function loadMarketPluginList(query: URLSearchParams): Promise<HubPluginsResponse | null> {
  const first = await hubGet<HubPluginsResponse>('/api/plugins?' + query.toString(), 60)
  if (!first) return null
  const items = [...first.items]
  const total = first.total
  // 还缺几块一次并发发起（300 条封顶 = 最多再两块）：offset 只由固定页大小决定，
  // 不依赖上一块的返回内容，串行 await 等于给市场页首屏白加两个中枢往返。
  // 第一块就没装满页 = 中枢已经没有更多了，不再按 total 补发（补发会按错位 offset 取回重复项）。
  const wanted = Math.min(total, MARKET_SSR_LIMIT)
  const offsets: number[] = []
  if (items.length >= MARKET_LIST_PAGE_SIZE) {
    for (let offset = items.length; offset < wanted; offset += MARKET_LIST_PAGE_SIZE) offsets.push(offset)
  }
  const blocks = await Promise.all(
    offsets.map((offset) => {
      const nextQuery = new URLSearchParams(query)
      nextQuery.set('offset', String(offset))
      return hubGet<HubPluginsResponse>('/api/plugins?' + nextQuery.toString(), 60)
    }),
  )
  // 按块序拼接，遇到失败/空块即停：宁可少种几条内链，也不要在种子列表里留空洞
  for (const block of blocks) {
    if (!block || block.items.length === 0) break
    items.push(...block.items)
    if (items.length >= MARKET_SSR_LIMIT) break
  }
  return { items, total }
}

function searchToString(sp: Record<string, string | string[] | undefined>): string {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(sp)) {
    if (Array.isArray(v)) for (const x of v) params.append(k, x)
    else if (v !== undefined) params.append(k, v)
  }
  const s = params.toString()
  return s ? '?' + s : ''
}

/**
 * 筛选视图不制造可索引的薄 URL：默认市场页可索引，带 q/kind/非默认 sort
 * 的视图一律 noindex,follow + 自指 canonical。canonical 走同一套归一化
 * （默认 sort 不写回），避免 ?sort=trending 与 /marketplace 各自成页。
 * 短链失效视图（?shortlink=invalid）同样是瞬态、不 noindex 会把它当
 * 成一个可收录的独立页——它只是 /marketplace 的一种到达方式。
 */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}): Promise<Metadata> {
  const sp = await searchParams
  const state = parseMarketplaceFilters(searchToString(sp))
  const shortlinkInvalid = isShortlinkInvalidNotice(sp)
  const filtered =
    Boolean(state.kind || state.q || state.tag || state.starred || state.installed) ||
    state.sort !== DEFAULT_MARKETPLACE_SORT ||
    shortlinkInvalid
  const canonical = `/marketplace${buildMarketplaceQuery(state)}`
  const title = state.q
    ? `插件市场 · 搜索「${state.q}」`
    : state.tag
      ? `插件市场 · 标签 #${state.tag}`
      : state.kind
        ? `插件市场 · ${state.kind}`
        : '插件市场'
  const description = state.q
    ? `在插件市场搜索「${state.q}」的结果，包含网址包、工作台预设与主题扩展。`
    : '声明式网址包、工作台预设与个性化配色主题扩展中心'
  return {
    title,
    description,
    alternates: { canonical },
    ...(await pageShareMetadata({ url: canonical, title, description })),
    ...(filtered ? { robots: { index: false, follow: true } } : {}),
  }
}

export default async function MarketplacePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = await searchParams
  const { kind, q, sort, tag, starred, installed } = parseMarketplaceFilters(searchToString(sp))
  const hasFilter =
    Boolean(q || kind || tag || starred || installed) || sort !== DEFAULT_MARKETPLACE_SORT
  // 短链打不开时 /s 处理器 302 到这里（?shortlink=invalid）：以前参数没人读，
  // 用户被悄悄扔到通用页、没有任何解释。只认处理器实际发出的那一个值。
  const showShortlinkInvalid = isShortlinkInvalidNotice(sp)

  const listQuery = new URLSearchParams()
  if (kind) listQuery.set('kind', kind)
  if (q) listQuery.set('q', q)
  if (tag) listQuery.set('tag', tag)
  listQuery.set('sort', sort)
  // 列表主网格用 slim=1&facets=1 瘦身并同步拉取全市场高频标签与类型统计，既保留完整 SSR <Link> 入链，又显著压缩首屏 HTML 体积
  listQuery.set('slim', '1')
  listQuery.set('facets', '1')
  // 全量种子（当前市场 64+ 个插件）：分页式「加载更多」是客户端追加，
  // 第二页起的插件卡片没有 SSR 入链（link-graph 实测 40/64 孤岛）。
  // API 单页上限 100，必须按 offset 取到 total；「加载更多」按钮在
  // items.length === total 时自然隐藏。筛选交互后仍走 24/页的分页 UX。
  listQuery.set('limit', String(MARKET_LIST_PAGE_SIZE))

  // loadMarketPluginList reads facets from first chunk cleanly
  const firstMeta = await hubGet<HubPluginsResponse>('/api/plugins?' + listQuery.toString(), 60)
  let list: HubPluginsResponse | null = null
  if (firstMeta) {
    if (firstMeta.total > firstMeta.items.length && firstMeta.items.length >= MARKET_LIST_PAGE_SIZE) {
      list = (await loadMarketPluginList(listQuery)) ?? firstMeta
    } else {
      list = firstMeta
    }
  }

  const [featuredRes, popularRes, ratingRes, freshRes] = await Promise.all(
    hasFilter
      ? [null, null, null, null]
      : [
          hubGet<HubPluginsResponse>('/api/plugins?featured=true&sort=featured&slim=1&limit=6', 60),
          hubGet<HubPluginsResponse>('/api/plugins?sort=popular&slim=1&limit=5', 60),
          hubGet<HubPluginsResponse>('/api/plugins?sort=rating&slim=1&limit=5', 60),
          hubGet<HubPluginsResponse>('/api/plugins?sort=new&slim=1&limit=5', 60),
        ],
  )

  const rankings: RankGroups | null = popularRes && ratingRes && freshRes
    ? {
        popular: popularRes.items,
        rating: ratingRes.items,
        fresh: freshRes.items,
      }
    : null

  const origin = configuredSiteOrigin()

  return (
    <Container as="main" id="main-content">
      {origin && !hasFilter && list && list.items.length > 0 && (
        <JsonLd data={marketplaceCollectionLd(origin, list.items)} />
      )}
      <div className="py-6 sm:py-10 space-y-6">
        {showShortlinkInvalid && (
          <div
            data-testid="shortlink-invalid-notice"
            role="alert"
            className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3"
          >
            <div>
              <p className="text-sm font-medium">{SHORTLINK_INVALID_NOTICE.title}</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {SHORTLINK_INVALID_NOTICE.body}
              </p>
            </div>
          </div>
        )}
        <PluginMarketBoard
          initialItems={list ? list.items : null}
          initialTotal={list?.total ?? 0}
          initialFacets={firstMeta?.facets ?? null}
          initialFeatured={featuredRes ? featuredRes.items : null}
          initialRankings={rankings}
        />
      </div>
      <Footer />
    </Container>
  )
}
