import type {
  Category,
  PluginKind,
  PluginManifest,
  PluginStatus,
  Site,
  SiteAction,
  SiteLiveMetrics,
  SiteRelation,
  SiteStatus,
  TaxonomyProposal,
  TaxonomyProposalKind,
  TaxonomyProposalStatus,
} from "@navhub/core";
export type { TaxonomyProposal, TaxonomyProposalKind, TaxonomyProposalStatus };
export type { PluginKind, PluginManifest, PluginStatus };
import type { Dialect } from "../driver.ts";

export interface SiteInput {
  url: string;
  title?: string | undefined;
  description?: string | null | undefined;
  categoryId: string;
  subCategoryId?: string | null | undefined;
  iconKey?: string | null | undefined;
  screenshotKey?: string | null | undefined;
  tags?: string[] | undefined;
  status?: SiteStatus | undefined;
  enabled?: boolean | undefined;
  sort?: number | undefined;
  featured?: boolean | undefined;
  source?: string | null | undefined;
  actions?: SiteAction[] | undefined;
  relations?: SiteRelation[] | undefined;
  liveMetrics?: SiteLiveMetrics | undefined;
  workspaces?: string[] | undefined;
  facets?: Record<string, string[]> | undefined;
  metadata?: Record<string, unknown> | undefined;
}

/** updateSite 的补丁形态：字段可显式传 undefined 表示「不改」（与 Partial 的区别仅在 exactOptional 下）。 */
export type SitePatch = { [K in keyof SiteInput]?: SiteInput[K] | undefined };

/* ------------------------- 新领域记录类型 ------------------------- */

export interface DashboardOverview {
  overview: {
    totalSites: number;
    activeSites: number;
    brokenSites: number;
    pendingSites: number;
    archivedSites: number;
    trashedSites: number;
    categories: number;
    tags: number;
    collections: number;
    favorites: number;
  };
  metrics24h: {
    newSites: number;
    healthChecks: number;
    healthFailed: number;
    healthRate: number | null;
    avgLatencyMs: number | null;
    jobsTotal: number;
    jobsCompleted: number;
    jobsFailed: number;
    jobsPending: number;
    jobsRunning: number;
    auditLogs: number;
    authFailures: number;
    eventsTotal: number;
    searches: number;
    clicks: number;
    zeroResults: number;
    /** U-155：DIY 入口漏斗 24h 计数（外观点击 / 开启 DIY / Ctrl+E 使用） */
    diyAppearanceClicks: number;
    diyOpenClicks: number;
    diyShortcutE: number;
  };
  storage: {
    dbSizeBytes: number | null;
    walSizeBytes: number | null;
    tableCounts: Record<string, number>;
  };
  /** 用户域运营视图（T19）：DAU 与收藏分布是「用户中心是否被用起来」的最小指标集 */
  userCenter: {
    /** 近 24h 有行为事件（click/search/favorite）的独立身份数 */
    dau: number;
    /** 近 7 天每天活跃身份数（含今天，长度 ≤7，旧在前） */
    dau7d: Array<{ day: string; count: number }>;
    /** 至少有 1 条未删收藏的身份数 */
    identitiesWithFavorites: number;
    /** 人均收藏数（按有收藏的身份算） */
    avgFavoritesPerIdentity: number | null;
    /** 收藏数 P50 / P95（按身份聚合） */
    favoritesP50: number | null;
    favoritesP95: number | null;
  };
}

export interface CategoryDistributionItem {
  id: string;
  title: string;
  icon: string | null;
  siteCount: number;
  percentage: number;
  brokenCount?: number;
}

export interface CategorySemanticDetail {
  category: Category;
  related: Array<{
    id: string;
    title: string;
    titleEn?: string | null | undefined;
    icon?: string | null | undefined;
    siteCount: number;
  }>;
}

export interface SiteKnowledgeGraph {
  centerSiteId: string;
  nodes: Array<{
    id: string;
    title: string;
    url: string;
    iconKey?: string | null | undefined;
    categoryId?: string;
    categoryTitle?: string | undefined;
    isCenter?: boolean;
  }>;
  edges: Array<{
    source: string;
    target: string;
    relationType: string;
    labelZh: string;
    symmetric: boolean;
    note?: string | undefined;
  }>;
}

export interface MatchedSiteRelation extends SiteRelation {
  sourceSite: Site | null;
}


export interface SecurityOverview {
  recentFailures: Array<{ action: string; ip: string | null; count: number; lastAt: number }>;
  totalAuthFailures24h: number;
  recentAudits: Array<{ id: number; actor: string; actorKind: string; action: string; target: string | null; createdAt: number }>;
  tokenStats: {
    total: number;
    active: number;
    expired: number;
    revoked: number;
  };
}

export interface FavoriteRecord {
  id: string;
  userId: string;
  siteId: string;
  folderId: string | null;
  note: string | null;
  /** 标签（T22）：最多 8 个、每个 1-24 字符；null = 未打标签 */
  tags: string[] | null;
  /** Quicklinks 快捷前缀（归一后）；与 templateUrl 成对，同有或同无 */
  quickPrefix: string | null;
  /** Quicklinks 模板 URL（含恰好一个 `{q}`）；与 quickPrefix 成对 */
  templateUrl: string | null;
  createdAt: number;
  updatedAt: number;
  /** 软删墓碑时间戳；非空即「已删」。增量同步靠它把删除传播给客户端。 */
  deletedAt?: number | null;
}

export interface FavoriteFolderRecord {
  id: string;
  userId: string;
  name: string;
  sort: number;
  createdAt: number;
}

/**
 * 追剧条目的更新节奏标注。站内没有任何平台排播数据源，节奏只能由用户
 * 按平台公示自己标注（或留 unknown）；服务端只存不造，unknown 永远不产生
 * 「已更新」断言，只产生「去看看」的入口。
 */
export type WatchCadence =
  | { kind: "daily" }
  | { kind: "weekly"; weekdays: number[] }
  | { kind: "finished" }
  | { kind: "unknown" };

/** 考试关注（U-379）：一场考试一行，勾选节点以 JSON 数组存在 checked_json 里 */
export interface ExamFollowRecord {
  id: string;
  userId: string;
  /** 考试 id（事实源 exam-calendar.ts 的 EXAMS 子集；服务端只校验形状，不硬编码名单） */
  examId: string;
  /** 已勾选的节点 label（只记已关注考试的；行级 LWW 覆盖整组勾选） */
  checked: string[];
  createdAt: number;
  updatedAt: number;
  /** 软删墓碑时间戳；非空即「已取消关注」。增量同步靠它把取消关注传播给客户端。 */
  deletedAt?: number | null;
}

export interface WatchEntryRecord {
  id: string;
  userId: string;
  /** 同步键：`${platformSiteId}::${归一化剧名}`，同一用户内唯一 */
  key: string;
  title: string;
  platformSiteId: string;
  platformTitle: string;
  /** 官方播放页（平台站地址快照）；前端渲染时仍须过 safeHref */
  playUrl: string;
  icon: string | null;
  /** 看到第几集（0 = 还没开始），只由用户手动改 */
  episode: number;
  priority: "high" | "normal";
  cadence: WatchCadence;
  remind: boolean;
  /** 已在某天手动关掉当天提醒的本地日期（YYYY-MM-DD）；与节奏判定同口径 */
  dismissedOn: string | null;
  /** 最近一次改进度的时间戳（提醒判定：今天已改进度就不再提醒） */
  lastProgressAt: number;
  createdAt: number;
  updatedAt: number;
  /** 软删墓碑时间戳；非空即「已删」。增量同步靠它把删除传播给客户端。 */
  deletedAt?: number | null;
}

/** 全网热榜缓存条目（只存标题+链接+热度+来源侧摘要原文，不搬运正文、不存图片） */
export interface HotlistEntryRecord {
  source: string;
  rank: number;
  title: string;
  url: string;
  /** 源站给的热度数值（各源口径不同，只并列展示、绝不跨源混算） */
  hotValue: number | null;
  /** 源站给的热度标签原文（如「沸」「热」），没有则为 null */
  hotLabel: string | null;
  /** 来源侧给的摘要原文（现阶段只有知乎官方接口返回 Summary）；没有则为 null */
  summary?: string | null;
  fetchedAt: number;
}

/** 热榜源的最近一次抓取状态（前端据此标「更新时间/数据可能过期」） */
export interface HotlistSourceRecord {
  source: string;
  /** ok = 最近一次成功；failed = 最近一次失败（条目仍是上次成功的缓存）；pending = 还没抓过 */
  status: "ok" | "failed" | "pending";
  lastOkAt: number | null;
  lastAttemptAt: number | null;
  lastError: string | null;
  itemCount: number;
}

/** 每日简报（按天生成并落库，公共版；个性化在追提醒在读时按用户现算，不落这张表） */
export interface DailyBriefRecord {
  /** 本地日期 YYYY-MM-DD（Asia/Shanghai） */
  date: string;
  generatedAt: number;
  /** 小猫猫开场一句话（锚定当天真实条目生成；openingMode 记录它是模型还是模板） */
  opening: string;
  openingMode: "ai" | "template";
  /** 组版后的完整公共载荷（JSON 文本，形状由 brief 模块定义） */
  payload: string;
}

export interface UserProfileRecord {
  userId: string;
  topCategories: string[];
  topTags: string[];
  visitedSiteIds: string[];
  favoriteSiteIds: string[];
  searchCount: number;
  updatedAt: number;
}

export interface UserVaultRecord {
  userId: string;
  payload: string;
  version: number;
  updatedAt: number;
}

/**
 * 导入 E2EE 加密信封同步记录（user_import_vault_sync 一行）。
 * envelope 为 EncryptedVaultEnvelope v2 全量 JSON（密文），服务端不解析明文。
 * deletedAt 非空 = 删除墓碑：行仍保留 30 天供同步裁决，过期硬删。
 */
export interface ImportVaultRecord {
  userId: string;
  envelope: string;
  envelopeVersion: number;
  revision: number;
  updatedAt: number;
  deletedAt: number | null;
}

/** 导入同步冲突快照（user_import_vault_conflict_snapshots 一行）。 */
export interface ImportVaultConflictSnapshot {
  id: string;
  userId: string;
  envelope: string;
  revision: number;
  createdAt: number;
}

export interface UserRecord {
  id: string;
  username: string;
  role: string;
  email: string | null;
  avatar: string | null;
  source: string;
  /** 邮箱是否已验证（注册/找回密码流程） */
  emailVerified: boolean;
  /** 口令版本：每次改密/重置自增，旧登录校验结果不得建立新会话 */
  passwordVersion: number;
}

/** API token 记录（**不含 token_hash 明文**——哈希只在查询入参里出现，不进返回值） */
export interface ApiTokenRecord {
  id: string;
  name: string;
  scopes: string[];
  /** 归属用户身份（T20）：非空 = 用户自建的个人令牌，用户域以它为身份；null = 实例级令牌 */
  ownerIdentity: string | null;
  expiresAt: number | null;
  lastUsedAt: number | null;
  createdAt: number;
  /**
   * 软吊销时间戳。非 null = 已停用，鉴权一律拒绝。
   *
   * 为什么要有"停用"而不是只有"删除"：审核日志里 token 是以 id 记录的，
   * 硬删之后 audit_logs.target 变成悬空 id，"哪条凭据做过什么"就永远查不到了。
   */
  revokedAt: number | null;
  /** 上次轮换时间；null = 从未轮换。轮换**不**重写 created_at */
  rotatedAt: number | null;
  /** 明文前缀（如 nh_1a2b3c），仅用于列表区分凭据 */
  tokenPrefix: string | null;
}

/** 审计日志记录；diff 已解析（库里存的是 JSON 文本） */
export interface AuditLogRecord {
  id: number;
  actor: string;
  actorKind: string;
  action: string;
  target: string | null;
  diff: unknown;
  ip: string | null;
  createdAt: number;
}

export interface JobRecord {
  id: string;
  kind: string;
  payload: unknown;
  status: string;
  attempts: number;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  /** 下次可被认领的时间（退避中任务的 pending 到点时间；NULL = 立即可认领） */
  nextRunAt: number | null;
  /**
   * 长任务进度（异步恢复等）。0/0 = 未上报过，不是「进度 0%」——
   * 调用方要区分「还没开始报」与「刚开始」，否则一进页面就显示一个假的 0%。
   */
  progressDone: number;
  progressTotal: number;
  /** 业务幂等键（P14-B）；null = 该任务不参与去重 */
  dedupeKey: string | null;
}

export interface TagWithCount {
  id: string;
  name: string;
  slug: string;
  count: number;
  group: string;
  color?: string | null;
  description?: string | null | undefined;
  aliases: string[];
}

/**
 * 共现相关标签（基于站点共享的标签关联，packages/store 零实现 → 本次新增）。
 *
 * 为什么是「共现」而不是「语义相似」：标签本身没有向量、没有描述覆盖率，
 * 唯一可靠信号是「同一批站点同时挂了这两个标签」。两个标签共现的站点越多，
 * 它们越像「同一主题的不同侧面」——这是纯 SQL 从 site_tags 聚合就能拿到的
 * 信号，不需要任何模型，也不引入新表。
 *
 * sharedSites = 同时挂了「本标签」与「该相关标签」的**存活**站点数
 * （与 listTagsWithCounts 同口径：deleted_at IS NULL / enabled / status='active'），
 * 这样相关标签的排序不会被软删除站点抬上去。
 */
export interface RelatedTag {
  id: string;
  name: string;
  slug: string;
  group: string;
  color: string | null;
  /** 共现存活站点数；越大越相关 */
  sharedSites: number;
}

export interface TagAliasRecord {
  alias: string;
  tagId: string;
  createdAt: number;
}

export interface SiteFacetRecord {
  siteId: string;
  facetKey: string;
  facetValue: string;
}

export interface FacetCountRecord {
  facetKey: string;
  facetValue: string;
  count: number;
}

export interface MaintenanceStatus {
  ok: boolean;
  dialect: Dialect;
  integrity: string;
  dbSizeBytes: number | null;
  pageCount?: number | undefined;
  pageSize?: number | undefined;
  freePages?: number | undefined;
  tableCounts: Record<string, number>;
}

/* ------------------------- 插件市场 (Plugin Marketplace) ------------------------- */

/** 插件记录；manifest / tags 已从 JSON 列解析 */
export interface PluginRecord {
  id: string;
  slug: string;
  kind: PluginKind;
  name: string;
  description: string;
  icon: string | null;
  tags: string[];
  author: string | null;
  authorKind: string | null;
  /** 作者归属（内部字段；REST 公共响应会剔除） */
  ownerIdentity?: string | null;
  /** 作者公开页 key（ownerIdentity 的不可逆哈希） */
  ownerKey?: string | null;
  license: string | null;
  homepage: string | null;
  version: string;
  manifest: PluginManifest;
  status: PluginStatus;
  reviewNote: string | null;
  reviewedAt: number | null;
  /** 待审核版本的变更说明（内部字段；通过/驳回后清空） */
  pendingChangelog?: string | null;
  /** 双轨制 (Shadow Release)：在售版本继续服务，新版本在待审中暂存 */
  pendingVersion?: string | null;
  pendingManifest?: PluginManifest | null;
  /** 驳回快照（B6 撤销驳回）：reject 时存下的被驳回版本/状态；无待撤销驳回时全为 NULL。
   * rejectedManifest 为内部快照，公共序列化剥离；其余 5 列仅 ownerView 可见。 */
  rejectedVersion?: string | null;
  rejectedManifest?: PluginManifest | null;
  rejectedChangelog?: string | null;
  rejectedPrevStatus?: string | null;
  rejectedAt?: number | null;
  rejectedNote?: string | null;
  /** 认证作者标记 */
  authorVerified?: boolean;
  /** 衍生自哪个插件（Remix 来源） */
  forkedFromSlug?: string | null;
  /** 被衍生创作（Remix）次数统计 */
  remixCount?: number;
  source: string;
  installCount: number;
  starCount: number;
  reportCount: number;
  featured: boolean;
  featuredRank: number;
  /** 列表聚合：仅统计 visible 评价（无评价为 0） */
  ratingAvg: number;
  reviewCount: number;
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
}

/** 安装记录（复合主键 plugin_id + identity；removed_at 非空 = 已卸载；disabled_at 非空 = 已禁用） */
export interface PluginInstallRecord {
  pluginId: string;
  identity: string;
  version: string;
  meta: unknown;
  installedAt: number;
  removedAt: number | null;
  /** 禁用时刻（毫秒时间戳）；null = 启用中。禁用只停插件的运行效果（主题/搜索引擎），不删数据、不降版本 */
  disabledAt: number | null;
}

/** 安装时冲突（安装前检测到、需用户确认才继续） */
export interface PluginInstallConflict {
  /** 冲突类型：search-prefix（同 !前缀被两个包注册）/ site-url（两包收了同一站点）/ bundle-member（组合包成员级冲突，预留） */
  type: "search-prefix" | "site-url" | "bundle-member";
  /** warn = 装了会顶掉/重复别人的东西；info = 仅提示、无实际损害 */
  severity: "warn" | "info";
  /** 一句话说明，可直接展示给用户 */
  message: string;
  /** 冲突对方的插件 slug（多个时取第一个，其余进 detail） */
  otherSlug: string;
  otherName: string;
  detail?: Record<string, unknown>;
}

/** 单插件安装趋势（按天聚合的真实安装成功事件） */
export interface PluginInstallTrendDay {
  date: string;
  installs: number;
}

export interface PluginInstallTrend {
  pluginId: string;
  slug: string;
  days: number;
  /** 窗口内真实安装成功总数（重复安装同一身份不重复计） */
  total: number;
  /** 按天序列（零安装的日子补 0，不跳过、不编造） */
  series: PluginInstallTrendDay[];
}

/** 作者档案（owner_key 主键；作者本人维护，公开读） */
export interface PluginAuthorProfile {
  ownerKey: string;
  displayName: string | null;
  bio: string | null;
  /** 头像只允许 emoji 或短文本（与 manifest icon 同口径，禁止远程图片地址） */
  avatar: string | null;
  /** 作者链接：homepage / github / x 三个可选字段，各为 http(s) 绝对地址 */
  links: { homepage?: string; github?: string; x?: string };
  /** 作者捐赠链接（可选）：http(s) 绝对地址；未填不显示 */
  donateUrl: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PluginAuthorProfileInput {
  displayName?: string | null;
  bio?: string | null;
  avatar?: string | null;
  links?: { homepage?: string | null | undefined; github?: string | null | undefined; x?: string | null | undefined } | undefined;
  donateUrl?: string | null;
}

/** 审计用调用者标识（来自 req.auth；identityOf 仅展示、不可信） */
export interface PluginActor {
  actor: string;
  actorKind?: string | undefined;
  ip?: string | undefined;
}

/** 插件版本历史快照 */
export interface PluginVersionRecord {
  id: string;
  pluginId: string;
  version: string;
  manifest: PluginManifest;
  changelog: string | null;
  checksum: string;
  publishedAt: number;
  createdAt: number;
}

/** 插件举报记录（去重审计用） */
export interface PluginReportRecord {
  pluginId: string;
  identity: string;
  ip?: string | null | undefined;
  reason: string;
  createdAt: number;
}

/** 插件真实评价记录 */
export interface PluginReviewRecord {
  id: string;
  pluginId: string;
  identity: string;
  rating: number;
  title: string | null;
  content: string | null;
  installedVersion: string;
  /** visible | hidden（hidden 不进公开列表与评分统计） */
  status: "visible" | "hidden" | string;
  reportCount: number;
  moderationNote: string | null;
  moderatedAt: number | null;
  moderatedBy: string | null;
  authorReply?: string | null;
  authorRepliedAt?: number | null;
  /** 被投「有用」的累计次数（plugin_review_helpful_votes 去重计数，见 togglePluginReviewHelpful） */
  helpfulCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface PluginReviewStats {
  avgRating: number;
  reviewCount: number;
  ratingDistribution: Record<number, number>;
}

/** 管理台评价治理列表项（附插件名/slug，避免前端再查一次） */
export interface PluginReviewAdminItem extends PluginReviewRecord {
  pluginSlug: string;
  pluginName: string;
  pluginKind: string;
}

/** 市场漏斗（按日聚合） */
export interface PluginFunnelDay {
  date: string;
  views: number;
  installClicks: number;
  installs: number;
  uninstalls: number;
  reports: number;
}

export interface PluginFunnelMetrics {
  days: number;
  totals: { views: number; installClicks: number; installs: number; uninstalls: number; reports: number };
  conversion: { viewToClick: number; clickToInstall: number; viewToInstall: number };
  series: PluginFunnelDay[];
  topInstalled: Array<{ slug: string; name: string; installCount: number }>;
}

/** 治理告警（只读建议，不自动改变状态） */
export interface PluginGovernanceAlert {
  kind: "pending_sla" | "reported" | "review_reported";
  slug: string;
  name: string;
  status: string;
  detail: string;
  value: number;
  createdAt: number;
}

export interface ShortLinkRecord {
  code: string;
  target: string;
  pluginSlug: string | null;
  clicks: number;
  createdAt: number;
}

/**
 * 站点 AI 透视的持久结果。
 *
 * 有效性由两个判据共同决定，都在读取侧比完再返回，因此不体现在字段上：
 * `model`（换模型就不能再供旧文案）与提示词指纹（站点被改写/换分类/同分类候选变动后，
 * 旧结论描述的是已经不成立的输入）。
 * 只存大模型真实产出——降级兜底文案写进来会让一次失败永久固化（写入侧约束）。
 */
export interface SiteRadarRecord {
  radar: unknown;
  model: string;
  updatedAt: number;
}
