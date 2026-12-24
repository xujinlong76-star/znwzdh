import { Suspense } from 'react'
import type { Metadata } from 'next'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import MarketplaceLoading from './marketplace-loading'
import { hubGet, hubGetWithRetry } from '@/lib/server/hub'
import { PluginMarketBoard } from '@/components/plugin-market-board'
import {
  isShortlinkInvalidNotice,
  SHORTLINK_INVALID_NOTICE,
} from '@/lib/shortlink-notice'
import {
  buildMarketplaceQuery,
  DEFAULT_MARKETPLACE_SORT,
  isMarketplaceKind,
  marketplaceKindLabel,
  parseMarketplaceFilters,
} from '@/lib/plugins/marketplace-filters'
import { projectMarketplaceCard, type MarketplaceCard } from '@/lib/plugins/marketplace-card'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { marketplaceItemListLd } from '@/lib/plugins/marketplace-itemlist'
import { JsonLd } from '@/components/json-ld'
import { marketplaceCatalogHref } from '@/lib/plugins/marketplace-catalog'
import { capMarketSeedItems, MARKET_LIST_PAGE_SIZE, marketSeedLimitForView, planMarketSeedBlocks } from '@/lib/market-seed-plan'
import { clampMetaTitle } from '@/lib/seo/meta-title'

/**
 * 从查询参数中取出「显式传入但不在白名单」的 kind。
 * 未知 kind 不能交给 parseMarketplaceFilters 静默清空：那会让带错参数的
 * 用户回退看到全量市场（12-23 深测），默认视图还可能被收录。
 */
function invalidMarketplaceKind(
  sp: Record<string, string | string[] | undefined>,
): string | null {
  const raw = sp.kind
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? ''
  return value !== '' && !isMarketplaceKind(value) ? value : null
}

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

type HubPluginsResponse = { items: MarketplaceCard[]; total: number }

type RankGroups = {
  popular: MarketplaceCard[]
  rating: MarketplaceCard[]
  fresh: MarketplaceCard[]
}

/**
 * 首屏 SSR 最多种多少个详情链接（300→120→48，方案A 2026-12-17）。
 *
 * 300 张插件卡在实测里是 6,186 个 DOM 节点（P1-2，Lighthouse 阈值 3,000 的
 * 两倍多）。市场本身有「加载更多（N/total）」分页，首屏种 48 张足以覆盖
 * 内链与首屏价值，其余由客户端分页与 sitemap 兜底；顺带把首屏取数从
 * 单块取数、不再补块。
 * 筛选视图（noindex）只种 24，见 marketSeedLimitForView（深测 1217 空壳修复）。
 */

/**
 * 市场列表 SSR 取数的有界等待（深测 1217）。
 *
 * 公网实测冷缓存的 kind/sort 视图中枢响应可达十余秒（/api/hub 直测
 * limit=5 也要 4–8s），hubGet 默认 10s race 超时即返回 null，页面只剩
 * 骨架空壳。列表是本页主体内容，值得比榜单更长的等待 + 一次重试
 * （重试多半命中第一次底层 fetch 已填好的 Data Cache）；榜单/精选是
 * 附属区，保持默认超时快速降级。
 */
const MARKET_LIST_TIMEOUT_MS = 20_000

/**
 * 取市场列表种子（受 seedLimit 约束：默认视图 48，筛选视图 24）。
 *
 * 之前直接写 `limit=1000` 会被 API 静默截到 100：市场超过 100 个插件后，
 * 第 101 个之后的详情页又变成没有首页内链的孤岛（正是服务端化要修的问题）。
 */
async function loadMarketPluginList(
  query: URLSearchParams,
  seedLimit: number,
): Promise<HubPluginsResponse | null> {
  const pageSize = Math.min(MARKET_LIST_PAGE_SIZE, seedLimit)
  const first = await hubGetWithRetry<HubPluginsResponse>(
    '/api/plugins?' + query.toString(),
    60,
    MARKET_LIST_TIMEOUT_MS,
  )
  if (!first) return null
  const items = [...first.items]
  const total = first.total
  // 还缺几块一次并发发起（48 封顶单块即够，补块逻辑保留兼容）：offset 只由固定页大小决定，
  // 不依赖上一块的返回内容，串行 await 等于给市场页首屏白加两个中枢往返。
  // 第一块就没装满页 = 中枢已经没有更多了，不再按 total 补发（补发会按错位 offset 取回重复项）。
  const blocks = await Promise.all(
    planMarketSeedBlocks(items.length, total, seedLimit, pageSize).map(({ offset, limit }) => {
      const nextQuery = new URLSearchParams(query)
      nextQuery.set('offset', String(offset))
      nextQuery.set('limit', String(limit))
      return hubGet<HubPluginsResponse>('/api/plugins?' + nextQuery.toString(), 60)
    }),
  )
  // 按块序拼接，遇到失败/空块即停：宁可少种几条内链，也不要在种子列表里留空洞
  for (const block of blocks) {
    if (!block || block.items.length === 0) break
    items.push(...block.items)
    if (items.length >= seedLimit) break
  }
  return { items: capMarketSeedItems(items, seedLimit), total }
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
  const invalidKind = invalidMarketplaceKind(sp)
  const filtered =
    invalidKind !== null ||
    Boolean(state.kind || state.q || state.starred) ||
    state.sort !== DEFAULT_MARKETPLACE_SORT ||
    shortlinkInvalid
  // 星标是 per-identity 视图：不进 canonical（也不被索引），只保留通用筛选
  // 默认视图与正文同源取数（同 query、60s Data Cache 与正文首块共享）：
  // 取数失败或目录为空时页面只剩空壳，下发 noindex,follow——与 /sites、
  // /brief、/scenes、/videos 降级口径一致，不拿空壳冒充完整目录进索引
  // （本页在 sitemap 静态清单内）。筛选视图本就 noindex，不额外取数。
  // 不用 connection()：详情页注释已证伪其在 metadata 内的用法。
  // 恢复后标记自动消失；非空目录保持可索引、canonical 不变。
  const degraded = filtered
    ? false
    : await hubGet<HubPluginsResponse>(
        `/api/plugins?sort=${DEFAULT_MARKETPLACE_SORT}&limit=${MARKET_LIST_PAGE_SIZE}`,
        60,
      ).then((list) => list === null || list.items.length === 0)
  const canonical = `/marketplace${buildMarketplaceQuery({ ...state, starred: false })}`
  const title = clampMetaTitle(
    invalidKind !== null
      ? '插件市场 · 类型无效'
      : state.q
      ? `插件市场 · 搜索「${state.q}」`
      : state.kind
        ? `插件市场 · ${state.kind}`
        : '插件市场',
  )
  const description = invalidKind !== null
    ? '请求的插件类型不存在，请返回插件市场浏览全部插件。'
    : state.q
    ? `在插件市场搜索「${state.q}」的结果，包含网址包、工作台预设与主题扩展。`
    : '声明式网址包、工作台预设与个性化配色主题扩展中心'
  return {
    title,
    description,
    alternates: { canonical },
    ...(await pageShareMetadata({ url: canonical, title, description })),
    ...(filtered || degraded ? { robots: { index: false, follow: true } } : {}),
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
    <>
      <Container className="pt-4">
        <nav aria-label="插件目录入口">
          <a href={marketplaceCatalogHref(1)} className="inline-flex items-center text-sm text-primary underline">
            分页浏览全部插件
          </a>
        </nav>
      </Container>
      <Suspense fallback={<MarketplaceLoading />}>
        <MarketplaceBody searchParams={searchParams} />
      </Suspense>
    </>
  )
}

export async function MarketplaceBody({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = await searchParams
  const invalidKind = invalidMarketplaceKind(sp)
  if (invalidKind !== null) {
    return (
      <Container as="main" id="main-content">
        <div className="py-6 sm:py-10">
          <div
            data-testid="marketplace-invalid-kind"
            role="alert"
            className="rounded-lg border border-border bg-muted/40 p-4 space-y-2"
          >
            <p className="text-sm font-medium">无效的插件类型：{invalidKind}</p>
            <p className="text-sm text-muted-foreground">
              目前支持的插件类型为网站包、工作台预设、主题、搜索引擎包与组合包。
            </p>
            <a href="/marketplace" className="inline-flex min-h-11 items-center text-sm text-primary underline">
              返回插件市场浏览全部插件
            </a>
          </div>
        </div>
        <Footer />
      </Container>
    )
  }
  const { kind, q, sort, starred } = parseMarketplaceFilters(searchToString(sp))
  const hasFilter = Boolean(q || kind || starred) || sort !== DEFAULT_MARKETPLACE_SORT
  // 短链打不开时 /s 处理器 302 到这里（?shortlink=invalid）：以前参数没人读，
  // 用户被悄悄扔到通用页、没有任何解释。只认处理器实际发出的那一个值。
  const showShortlinkInvalid = isShortlinkInvalidNotice(sp)

  const listQuery = new URLSearchParams()
  if (kind) listQuery.set('kind', kind)
  if (q) listQuery.set('q', q)
  listQuery.set('sort', sort)
  listQuery.set('view', 'card')
  // 全量种子：分页式「加载更多」是客户端追加，
  // 第二页起的插件卡片没有 SSR 入链（Batch E 实测 40/64 孤岛，见页头注释）。
  // API 单页上限 100，必须按 offset 取到 total；「加载更多」按钮在
  // items.length === total 时自然隐藏。筛选交互后仍走 24/页的分页 UX。
  // 筛选视图 noindex 只种首屏（#865），默认视图全量种子保 SSR 内链
  const seedLimit = marketSeedLimitForView(hasFilter)
  listQuery.set('limit', String(Math.min(MARKET_LIST_PAGE_SIZE, seedLimit)))

  const [list, featuredRes, popularRes, ratingRes, freshRes] = await Promise.all([
    // 星标是 per-identity 数据：服务端没有浏览器身份，SSR 不取列表，
    // 交给岛挂载后带身份客户端取（initialItems=null 时走骨架 + 正常加载）。
    starred ? Promise.resolve(null) : loadMarketPluginList(listQuery, seedLimit),
    ...(hasFilter
      ? [null, null, null, null]
      : [
          hubGet<HubPluginsResponse>('/api/plugins?featured=true&sort=featured&limit=6&view=card', 60),
          hubGet<HubPluginsResponse>('/api/plugins?sort=popular&limit=5&view=card', 60),
          hubGet<HubPluginsResponse>('/api/plugins?sort=rating&limit=5&view=card', 60),
          hubGet<HubPluginsResponse>('/api/plugins?sort=new&limit=5&view=card', 60),
        ]),
  ])

  const rankings: RankGroups | null = popularRes && ratingRes && freshRes
    ? {
        popular: popularRes.items.map(projectMarketplaceCard),
        rating: ratingRes.items.map(projectMarketplaceCard),
        fresh: freshRes.items.map(projectMarketplaceCard),
      }
    : null

  // ItemList 只在默认可索引视图输出：筛选/星标/短链失效视图已 noindex，
  // 给它们结构化清单等于背书不该收录的 URL（与 /hot 默认视图口径一致）。
  // origin 只认配置口径（NAVHUB_SITE_URL，生产 www），缺失不输出、不读请求头。
  const origin = configuredSiteOrigin()
  const itemListLd =
    !hasFilter && !showShortlinkInvalid && origin && list
      ? marketplaceItemListLd(origin, list.items)
      : null

  return (
    <Container as="main" id="main-content">
      {itemListLd ? <JsonLd data={itemListLd} /> : null}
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
          initialItems={list ? list.items.map(projectMarketplaceCard) : null}
          initialTotal={list?.total ?? 0}
          initialFeatured={featuredRes ? featuredRes.items.map(projectMarketplaceCard) : null}
          initialRankings={rankings}
          initialQ={q}
          initialKind={kind}
          initialSort={sort}
          initialStarred={starred}
        />
      </div>
      <Footer />
    </Container>
  )
}
