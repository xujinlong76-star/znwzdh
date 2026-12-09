/**
 * NavHub 中枢 API 客户端子模块：核心展示类型：HubSite / HubSearchResult / HubTag 等（字段逐个取自契约生成物）。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import type { SearchResponse, SitePayload } from '../rest-contracts.generated'

export interface HubSiteRelation {
  id: string
  sourceSiteId: string
  targetSiteId?: string | null
  targetTitle: string
  targetUrl: string
  relationType: 'alternative' | 'complementary' | 'ecosystem' | 'part_of' | 'upstream' | 'mirror' | 'related'
  isFreeOrOpenSource?: boolean
  note?: string | null
  confidence?: number
  bidirectional?: boolean
  site?: HubSite | null
  sourceSite?: HubSite | null
}

export interface HubSiteRelationsPayload {
  siteId: string
  siteTitle: string
  outgoing: HubSiteRelation[]
  incoming: HubSiteRelation[]
  all: HubSiteRelation[]
  total: number
}

/**
 * 站点在契约里的形状。
 * 生成物里 SitePayload 是独立组件（列表/搜索/榜单/详情共用同一份 schema），
 * 直接引用它，不再借道某个具体响应的内联展开。
 */
export type ContractSite = SitePayload

/**
 * UI 展示形态。
 *
 * 字段类型不手抄：核心字段逐个从契约生成物取（`ContractSite['x']`），契约改名、
 * 改类型或放宽可空性，这里会直接编译失败——而手抄接口只会静默漂移成运行时
 * undefined。展示层**额外**的字段（relations/actions/liveMetrics）由 UI 自己
 * 补齐，服务端默认不返回，所以单独列出。
 */
export interface HubSite {
  id: ContractSite['id']
  url: ContractSite['url']
  title: ContractSite['title']
  titleEn?: ContractSite['titleEn']
  // 契约里 description/iconKey 是可选可空的：本地快照与老版本中枢都真的不带，
  // UI 必须按「可能缺失」渲染，所以这里跟随契约而不是声称恒有值。
  description?: ContractSite['description']
  descriptionEn?: ContractSite['descriptionEn']
  iconKey?: ContractSite['iconKey']
  // 截图键不在 SitePayload 契约里：详情/决策接口会随站点对象带回，列表不带，UI 按可能缺失处理
  screenshotKey?: string | null
  tags: ContractSite['tags']
  categoryId: ContractSite['categoryId']
  status: ContractSite['status']
  visitCount?: ContractSite['visitCount']
  trendScore?: ContractSite['trendScore']
  health?: ContractSite['health']
  source?: ContractSite['source']
  facets?: ContractSite['facets']
  relations?: HubSiteRelation[]
  actions?: Array<{ id: string; label: string; urlTemplate: string; placeholder?: string; icon?: string }>
  liveMetrics?: { githubStars?: number; latestVersion?: string; openSource?: boolean; license?: string; latencyMs?: number }
  createdAt?: ContractSite['createdAt']
  updatedAt?: ContractSite['updatedAt']
}

export interface HubSearchHit {
  siteId: string
  score: number
  contributions: Record<string, { rank: number; value: number }>
  site: HubSite | null
}

/**
 * 检索响应（前端视图）。
 *
 * 标量字段直接继承中枢契约（Pick 出来的形状与 /api/openapi.json 同源），
 * 只把命中形态换成本地的 HubSearchHit：契约里 hit.site 是完整的 SitePayload，
 * 而 UI 用的是更宽的展示形态 HubSite（多了 relations/actions/liveMetrics，
 * health 允许整块缺席）。这层差异是展示需要，不是契约漂移——
 * 契约一旦改名/改类型，Pick 这里的字段会立刻编译失败。
 *
 * 分页语义：offset = 本次分页偏移（0 = 第一页）；hasMore = 召回池内还有余量
 * （不是全库总数），据它渲染「加载更多」。fallback 只在零结果放宽时出现。
 */
export interface HubSearchResult
  extends Pick<
    SearchResponse,
    | 'channelsUsed'
    | 'semanticAvailable'
    | 'tookMs'
    | 'offset'
    | 'hasMore'
    | 'fallback'
    | 'suggestions'
    | 'popular'
    | 'inferredFacets'
    | 'inferredTag'
    | 'inferredCategory'
    | 'excludedTerms'
    | 'didYouMean'
    | 'correction'
    | 'queryExpansion'
  > {
  hits: HubSearchHit[]
  /** A3：零结果放宽时被丢弃的分面条件（中枢 SearchResult.relaxedFacets 透传），前端据此点名提示 */
  relaxedFacets?: Record<string, string[]>
  /** 客户端标记：true 表示请求失败走了降级 */
  degraded?: boolean
  /** 知识图谱对标方案与实体关联命中（如搜 "figma" 命中其开源平替 "Penpot"） */
  relationHits?: HubSiteRelation[]
  /** 搜索结果中前序命中站点聚合出的高频相关标签 */
  relatedTags?: Array<{ name: string; slug: string; count: number }>
}

export interface HubTag {
  id: string
  name: string
  slug: string
  count: number
}

// 取请求超时信号：调用方给了就用它，否则用 AbortSignal.timeout 生成默认超时
