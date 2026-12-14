import { Suspense } from 'react'
import type { Metadata } from 'next'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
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
import type { HubPluginItem } from '@/lib/navhub-api'
import { inferPluginDomain, type PluginDomain } from '@/lib/plugins/plugin-domain-theme'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { HUB_KEYWORDS } from '@/lib/seo/keywords'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { breadcrumbLd, pluginItemListLd } from '@/lib/seo/json-ld'
import { JsonLd } from '@/components/json-ld'

/**
 * 插件市场首页（服务端取数 + 客户端岛渲染）。
 *
 * 为什么服务端化（Batch E，2026-10-21）：插件卡片的 `/marketplace/{slug}`
 * 内链必须进 **SSR HTML**。改版前整页是客户端组件、useEffect 取数，
 * link-graph 实测当时 64 个插件详情页 100% 孤岛。现在服务端取数经 props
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

type HubPluginsResponse = { items: HubPluginItem[]; total: number }
type MarketPluginSeedResult = HubPluginsResponse & {
  domainCounts: Record<'all' | PluginDomain, number>
}

type RankGroups = {
  popular: HubPluginItem[]
  rating: HubPluginItem[]
  fresh: HubPluginItem[]
}

/** `/api/plugins` 单页上限 100（服务端硬限制），SSR 种子必须按 offset 取全。 */
const MARKET_LIST_PAGE_SIZE = 100
/**
 * 首屏 SSR 最多种多少个详情链接（2026-12-01 从 300 降到 120，2026-12-13 降到 48）。
 *
 * 300 张卡是 6,186 个 DOM 节点；120 张时整页仍有 1.39MB —— 每张卡要内联约 7 个
 * lucide 图标 SVG（实测 569 个 <svg> 共 271KB），再经 SSR HTML + RSC 载荷各存一份。
 * 市场只有 80 余个插件，「加载更多（N/total）」分页足以覆盖剩余浏览，插件详情页
 * 也各有 sitemap 条目，故首屏收敛到 48 张（整页约省 40%），其余交给客户端分页。
 */
const MARKET_SSR_LIMIT = 48

/**
 * 取全市场列表（受 MARKET_SSR_LIMIT 约束）。
 *
 * 之前直接写 `limit=1000` 会被 API 静默截到 100：市场超过 100 个插件后，
 * 第 101 个之后的详情页又变成没有首页内链的孤岛（正是服务端化要修的问题）。
 */
async function loadMarketPluginList(query: URLSearchParams): Promise<MarketPluginSeedResult | null> {
  const first = await hubGet<HubPluginsResponse>('/api/plugins?' + query.toString(), 60)
  if (!first) return null
  const items = [...first.items]
  const total = first.total
  // 在按 MARKET_SSR_LIMIT 截断前，先基于完整页数据算出全量垂类计数（40 字节轻量对象），
  // 消除首屏 Tab 计数合计 48 与「全部精选 77」不一致的问题。
  const domainCounts: Record<'all' | PluginDomain, number> = {
    all: total > 0 ? total : items.length,
    ai: 0,
    dev: 0,
    saas: 0,
    lifestyle: 0,
    public: 0,
  }
  for (const item of items) {
    domainCounts[inferPluginDomain(item)] += 1
  }
  // 还缺几块一次并发发起（120 条封顶 = 最多再补一块）：offset 只由固定页大小决定，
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
  // 单页装满 100 条且全量不足 100 时不会进上面的补块分支，这里统一收口：
  // SSR 种子超过 MARKET_SSR_LIMIT 的部分交给客户端「加载更多」按 offset 取。
  if (items.length > MARKET_SSR_LIMIT) items.length = MARKET_SSR_LIMIT
  return { items, total, domainCounts }
}

// 把 searchParams 对象拼回查询字符串（无参数返回空串）。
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
    Boolean(state.kind || state.q || state.starred) ||
    state.sort !== DEFAULT_MARKETPLACE_SORT ||
    shortlinkInvalid
  // 星标是 per-identity 视图：不进 canonical（也不被索引），只保留通用筛选
  const canonical = `/marketplace${buildMarketplaceQuery({ ...state, starred: false })}`
  const title = state.q
    ? `插件市场 · 搜索「${state.q}」`
    : state.kind
      ? `插件市场 · ${state.kind}`
      : '插件市场'
  const description = state.q
    ? `在插件市场搜索「${state.q}」的结果，包含网址包、工作台预设与主题扩展。`
    : '声明式网址包、工作台预设与个性化配色主题扩展中心'
  return {
    title: title,
    description: description,
    keywords: HUB_KEYWORDS.marketplace,
    alternates: { canonical },
    ...(await pageShareMetadata({ url: canonical, title, description })),
    ...(filtered ? { robots: { index: false, follow: true } } : {}),
  }
}

/**
 * 插件市场服务端页：解析筛选参数并 SSR 首屏列表与四组排行。
 *
 * 数据来源：loadMarketPluginList + 中枢 /api/plugins（精选/热门/评分/最新）。
 */
export default function MarketplacePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  return (
    <Suspense fallback={null}>
      <MarketplaceBody searchParams={searchParams} />
    </Suspense>
  )
}

async function MarketplaceBody({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = await searchParams
  const { kind, q, sort, starred } = parseMarketplaceFilters(searchToString(sp))
  const hasFilter = Boolean(q || kind || starred) || sort !== DEFAULT_MARKETPLACE_SORT
  // 短链打不开时 /s 处理器 302 到这里（?shortlink=invalid）：以前参数没人读，
  // 用户被悄悄扔到通用页、没有任何解释。只认处理器实际发出的那一个值。
  const showShortlinkInvalid = isShortlinkInvalidNotice(sp)

  const listQuery = new URLSearchParams()
  if (kind) listQuery.set('kind', kind)
  if (q) listQuery.set('q', q)
  listQuery.set('sort', sort)
  // 全量种子：分页式「加载更多」是客户端追加，
  // 第二页起的插件卡片没有 SSR 入链（Batch E 实测 40/64 孤岛，见页头注释）。
  // API 单页上限 100，必须按 offset 取到 total；「加载更多」按钮在
  // items.length === total 时自然隐藏。筛选交互后仍走 24/页的分页 UX。
  listQuery.set('limit', String(MARKET_LIST_PAGE_SIZE))

  const [list, featuredRes, popularRes, ratingRes, freshRes] = await Promise.all([
    // 星标是 per-identity 数据：服务端没有浏览器身份，SSR 不取列表，
    // 交给岛挂载后带身份客户端取（initialItems=null 时走骨架 + 正常加载）。
    starred ? Promise.resolve(null) : loadMarketPluginList(listQuery),
    ...(hasFilter
      ? [null, null, null, null]
      : [
          hubGet<HubPluginsResponse>('/api/plugins?featured=true&sort=featured&limit=6', 60),
          hubGet<HubPluginsResponse>('/api/plugins?sort=popular&limit=5', 60),
          hubGet<HubPluginsResponse>('/api/plugins?sort=rating&limit=5', 60),
          hubGet<HubPluginsResponse>('/api/plugins?sort=new&limit=5', 60),
        ]),
  ])

  const rankings: RankGroups | null = popularRes && ratingRes && freshRes
    ? {
        popular: popularRes.items,
        rating: ratingRes.items,
        fresh: freshRes.items,
      }
    : null

  const origin = configuredSiteOrigin()
  const marketItems = list?.items ?? []

  return (
    <Container as="main" id="main-content">
      {!hasFilter && origin ? (
        <JsonLd
          data={[
            breadcrumbLd(origin, [
              { label: '首页', path: '/' },
              { label: '插件市场', path: '/marketplace' },
            ]),
            ...(marketItems.length > 0 ? [pluginItemListLd(origin, marketItems, '插件市场')] : []),
          ]}
        />
      ) : null}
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
          initialDomainCounts={list?.domainCounts ?? null}
          initialFeatured={featuredRes ? featuredRes.items : null}
          initialRankings={rankings}
          initialQ={q}
        />
      </div>
      <Footer />
    </Container>
  )
}
