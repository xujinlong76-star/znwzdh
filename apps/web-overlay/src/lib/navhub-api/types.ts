/**
 * NavHub 中枢 API 客户端子模块：核心展示类型：HubSite / HubSearchResult / HubTag 等（字段逐个取自契约生成物）。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import type {
  BundleItem,
  PluginDiffResult,
  PluginManifest,
  PluginSummary,
  SearchEngineItem,
  SitePackCategory,
  SitePackSite,
  ThemeAccent,
  WorkspacePresetBoard,
} from '../plugins/plugin-manifest'
import type { SearchResponse, SitePayload } from '../rest-contracts.generated'
import type { SiteToolFacts } from '../site-decision'

/** 平替分级（core alternative-gate 语义）：A 策展对标 / B 向量同类替代 / C 同类站点，永不冒充 */
export type HubAlternativeTier = 'A' | 'B' | 'C'

/** 平替目标存活门槛结论（core alternativeHealthGate 形状）；老中枢缺字段时整块缺席，前端降级不升级宣称 */
export interface HubAlternativeHealthGate {
  state: 'fresh-accessible' | 'suspect-bot' | 'stale' | 'unchecked' | 'suspect' | 'dead' | (string & {})
  usableClaim: boolean
  lastCheckedAt: number | null
}

/**
 * healthGate 状态标注文案：usableClaim 才可宣称可用；suspect-bot 等保留行
 * 强制标注状态、不宣称可用。缺字段（老中枢）返回 null，不升级宣称。
 */
export function alternativeHealthLabel(gate?: HubAlternativeHealthGate | null): string | null {
  if (!gate) return null
  if (gate.usableClaim) return '近期巡检可用'
  switch (gate.state) {
    case 'suspect-bot':
      return '巡检被拒，可用性未证实'
    case 'stale':
      return '巡检已过期，可用性未证实'
    case 'unchecked':
      return '未巡检，可用性未证实'
    default:
      return '可用性未证实'
  }
}

export interface HubSiteRelation {
  id: string
  sourceSiteId: string
  targetSiteId?: string | null
  targetSlug?: string | null
  targetTitle: string
  targetUrl: string
  relationType: 'alternative' | 'complementary' | 'ecosystem' | 'part_of' | 'upstream' | 'mirror' | 'related'
  isFreeOrOpenSource?: boolean
  note?: string | null
  confidence?: number
  bidirectional?: boolean
  site?: HubSite | null
  sourceSite?: HubSite | null
  /** 目标站核验事实（战略轮次19，API 按 targetUrl 命中 tool-facts，未命中 null） */
  targetToolFacts?: SiteToolFacts | null
  /** 平替分级（A2 前端消费）：仅 tier='A' 可写「互为对标」；老中枢缺字段降级为同类关联 */
  tier?: HubAlternativeTier
  claimLabel?: string
  healthGate?: HubAlternativeHealthGate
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
  slug?: ContractSite['slug']
  url: ContractSite['url']
  title: ContractSite['title']
  titleEn?: ContractSite['titleEn']
  // 契约里 description/iconKey 是可选可空的：本地快照与老版本中枢都真的不带，
  // UI 必须按「可能缺失」渲染，所以这里跟随契约而不是声称恒有值。
  description?: ContractSite['description']
  descriptionEn?: ContractSite['descriptionEn']
  hoverDescription?: ContractSite['hoverDescription']
  seoDescription?: ContractSite['seoDescription']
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
  actions?: Array<{
    id: string
    label: string
    urlTemplate: string
    placeholder?: string
    icon?: string
    group?: string
    description?: string
    usage?: string
    popularity?: number
  }>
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
  /** 召回触顶截断（D1#2）：结果可能不止已展示，不宣称最后一页 */
  truncated?: boolean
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

/* ------------------------------ 插件共享类型（自 plugins.ts 下沉，解 plugins↔governance 环） ------------------------------ */

/** 版本升级变动明细（已安装版本 → 市场最新版本；与核心 diffPluginManifests 的 PluginDiffResult 对齐，缺省表示无可对比数据） */
export type PluginUpgradeDiff = PluginDiffResult

export interface HubPluginBundleMember {
  slug: string
  kind: string
  name: string | null
  icon: string | null
  version: string | null
  status: string
  available: boolean
  reason?: string
  summary?: {
    siteCount?: number
    categoryCount?: number
    engineCount?: number
    themeTokenCount?: number
    boardCount?: number
    bundleItemCount?: number
    bundleKinds?: string[]
  } | null
}

/** HubPluginItem.manifest.payload 的合并形状：字段按 kind 二选一出现，类型与 plugin-manifest 同源。 */
export interface HubPluginManifestPayload {
  sites?: SitePackSite[]
  categories?: SitePackCategory[]
  boards?: WorkspacePresetBoard[]
  /** 旧版工作台布局标记（仅真值判定，结构由工作台模块自理） */
  layout?: unknown
  tokens?: Record<string, string>
  accent?: ThemeAccent
  engines?: SearchEngineItem[]
  items?: BundleItem[]
}

export interface HubPluginItem {
  id: string
  slug: string
  kind: 'site-pack' | 'workspace-preset' | 'theme' | 'search-pack' | 'bundle'
  name: string
  description: string
  icon?: string | null
  author?: string | null
  authorKind?: string | null
  /** 作者公开页 key（身份不可逆哈希） */
  ownerKey?: string | null
  version: string
  tags?: string[]
  homepage?: string | null
  license?: string | null
  /**
   * 服务端落库前已校验的清单。载荷按 kind 只带其中一类字段，消费方普遍以
   * 可选链探字段（sites/boards/tokens…），故载荷用全可选的合并形状而非
   * PluginManifest 的判别联合——字段类型逐个取自 plugin-manifest 的真实
   * 载荷定义，不用 any；需要完整 PluginManifest 的入口（如 AI 工坊弹窗）
   * 在边界处显式收窄，服务端发布时仍会全量校验。
   */
  manifest: Omit<PluginManifest, 'payload'> & { payload: HubPluginManifestPayload }
  /** 服务端 summarizePluginManifest 派生的影响摘要（列表/详情响应附带） */
  summary?: PluginSummary
  source: string
  status: 'pending' | 'published' | 'rejected' | 'delisted' | 'quarantined'
  installCount: number
  starCount: number
  reportCount: number
  featured?: boolean
  featuredRank?: number
  ratingAvg?: number
  reviewCount?: number
  /** 待审版本的变更说明（仅作者中心/作者本人可见） */
  pendingChangelog?: string | null
  reviewNote?: string | null
  reviewedAt?: number | null
  publishedAt?: number | null
  createdAt: number
  updatedAt: number
  installed?: boolean
  starred?: boolean
  installedVersion?: string | null
  installedAt?: number | null
  upgradeDiff?: PluginUpgradeDiff | null
  /** 组合包成员解析结果（仅 kind=bundle 的详情响应返回） */
  bundleItems?: HubPluginBundleMember[]
  /** 组合包全部成员可用时为 true；任一成员失效则安装 fail closed */
  bundleReady?: boolean
  isOwner?: boolean
  authorVerified?: boolean
  forkedFromSlug?: string | null
  remixCount?: number
  pendingVersion?: string | null
  /** 待审新版完整清单（仅作者/管理员视图返回，公开接口已剥离，C-2） */
  /** 待审版本清单（与 manifest 同口径：载荷字段按 kind 可选出现） */
  pendingManifest?: Omit<PluginManifest, 'payload'> & { payload: HubPluginManifestPayload }
  /** 驳回快照（B6，仅 ownerView 返回）：被驳回的版本/驳回前状态/时间/备注；
   * 全为 null = 无待撤销的驳回。快照清单（rejectedManifest）永不返回。 */
  rejectedVersion?: string | null
  rejectedPrevStatus?: string | null
  rejectedAt?: number | null
  rejectedNote?: string | null
  aiAudit?: {
    score: number
    level: string
    auditedAt: number
  } | null
  reviewStats?: {
    avgRating: number
    reviewCount: number
    ratingDistribution: Record<number, number>
  } | null
  myReview?: HubPluginReviewItem | null
}

export interface HubPluginReviewItem {
  id: string
  pluginId: string
  identity: string
  rating: number
  title?: string | null
  content?: string | null
  installedVersion: string
  status?: 'visible' | 'hidden' | string
  reportCount?: number
  moderationNote?: string | null
  moderatedAt?: number | null
  moderatedBy?: string | null
  /** 作者官方回复（仅插件作者可写；服务端按作者身份校验） */
  authorReply?: string | null
  authorRepliedAt?: number | null
  /** 被投「有用」的累计次数（P2-3） */
  helpfulCount: number
  /** 当前请求身份是否给这条评价投过「有用」（列表带 identity 时回填） */
  helpfulByMe?: boolean
  /** 评价作者当前是否仍处于活跃安装状态（B-3）：false = 发表时已验证安装，现已卸载 */
  installedNow?: boolean
  createdAt: number
  updatedAt: number
}

