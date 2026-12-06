
const WorkspaceMemberPayload = z.looseObject({
  userId: z.string(),
  username: z.string(),
  role: z.enum(["owner", "maintainer", "member", "viewer"]),
  joinedAt: z.number(),
  avatar: z.string().optional(),
  email: z.string().optional(),
});

const WorkspacePayload = z.looseObject({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().optional(),
  type: z.enum(["personal", "team"]),
  role: z.enum(["owner", "maintainer", "member", "viewer"]),
  icon: z.string().optional(),
  memberCount: z.number().int(),
  isDefault: z.boolean().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const WorkspaceCreateResponse = z.looseObject({
  ok: z.literal(true),
  workspace: WorkspacePayload,
});

export const WorkspaceUpdateResponse = WorkspaceCreateResponse;

export const WorkspaceDeleteResponse = z.looseObject({
  ok: z.literal(true),
  deletedId: z.string(),
});

/** POST/DELETE /api/workspaces/{id}/members 共用名册回执 */
export const WorkspaceMembersResponse = z.looseObject({
  ok: z.literal(true),
  members: z.array(WorkspaceMemberPayload),
});

/**
 * POST /api/speculation/rules：W3C Speculation Rules 编译结果。
 * rules/script 随浏览器规范演进，契约只承诺信封与可空性，不重写规范本身。
 */
export const SpeculationRulesResponse = z.looseObject({
  ok: z.literal(true),
  hasRules: z.boolean(),
  rules: z.unknown().nullable(),
  script: z.string(),
  fallbackTags: z.array(z.unknown()),
});

/* ------------------------------------------------------------------ *
 * 绑定表：路由键 -> 响应契约
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * 收藏（写侧与列表）
 * ------------------------------------------------------------------ */

/**
 * 收藏行。
 * `userId` 是调用方自己的规范化身份（别名合并后的），对调用方不是秘密，
 * 但它不是集成方该依赖的业务字段——契约只承诺收藏内容本身。
 * `site` 只有列表接口会内联（详情写接口不带），所以是可选。
 */
export const FavoritePayload = z.looseObject({
  id: z.string(),
  siteId: z.string(),
  folderId: z.string().nullable(),
  note: z.string().nullable(),
  tags: z.array(z.string()).nullable().optional(),
  createdAt: z.number(),
  updatedAt: z.number().optional(),
  deletedAt: z.number().nullable().optional(),
  site: SitePayload.nullable().optional(),
});

export const FavoriteFolderPayload = z.looseObject({
  id: z.string(),
  name: z.string(),
  sort: z.number(),
  createdAt: z.number(),
  // 同名夹去重命中时路由会附带 existed=true（没有这个字段就是新建）
  existed: z.boolean().optional(),
});

/**
 * GET /api/favorites：全量模式（无 limit）与分页模式（带 limit）共用。
 * 分页模式额外给 total/hasMore/identity；全量模式恒定全量，不能给 total 假装分页。
 */
export const FavoritesListResponse = z.looseObject({
  items: z.array(FavoritePayload),
  folders: z.array(FavoriteFolderPayload),
  total: z.number().int().optional(),
  hasMore: z.boolean().optional(),
  identity: z.string().optional(),
});

export const FavoriteCreateResponse = z.looseObject({
  favorite: FavoritePayload,
  // true = 这条收藏早已存在（重复收藏是幂等操作，不是错误）
  existed: z.boolean(),
});

/**
 * 问问我的收藏前置状态（GET /api/ask/status）：收藏条数、够不够 5 条开问、
 * 模型是否就绪、3 条取自真实收藏标题的动态示例。只读，不占额度。
 */
export const AskStatusResponse = z.looseObject({
  favoritesCount: z.number().int(),
  canAsk: z.boolean(),
  llmReady: z.boolean(),
  samples: z.array(z.string()),
});

/**
 * 跨站对照（GET /api/compare）：2–4 个已收藏站点的七维对照行。
 * 每格 `{ value, source, verified, verifiedAt }`：value 为单值或 label 数组，
 * 缺失时为 null 且 verified 为 false；maintenance 格另带 lastCheckedAt
 *（与 verifiedAt 相同，单独列出供调用方直接取用）；price 格另带 stale
 *（90–180 天“可能过期”）与 sourceUrl（官方定价页 URL）。
 */
export const ComparisonCellPayload = z.looseObject({
  value: z.union([z.string(), z.array(z.string())]).nullable(),
  source: z.string(),
  verified: z.boolean(),
  verifiedAt: z.number().nullable(),
  lastCheckedAt: z.number().nullable().optional(),
  /** 仅 price 格：90–180 天未核实的“可能过期”标记。 */
  stale: z.boolean().optional(),
  /** 仅 price 格：官方定价页 URL（有它前端才启用“从官方定价页抓取”）。 */
  sourceUrl: z.string().nullable().optional(),
  /** 仅 price 格：编辑表单回填用的原始记录字段。 */
  amountMinor: z.number().optional(),
  currency: z.string().optional(),
  period: z.string().optional(),
  freeTierLimit: z.string().nullable().optional(),
});

export const CompareItemPayload = z.looseObject({
  siteId: z.string(),
  title: z.string(),
  url: z.string(),
  pricing: ComparisonCellPayload,
  platform: ComparisonCellPayload,
  form: ComparisonCellPayload,
  maintenance: ComparisonCellPayload,
  note: ComparisonCellPayload,
  migration: ComparisonCellPayload,
  /**
   * 价格数值格（Batch 4 Phase 2 P2-2）。CompareResponse 是 looseObject，
   * 旧快照/旧返回里没有 price 格也能通过校验；这里以 optional 记下
   * 第七格的形状，不收紧历史数据。
   */
  price: ComparisonCellPayload.optional(),
  /** U-7 公开四格（分类内名次/收藏量/标签/简介要点），旧快照没有亦可通过。 */
  rank: ComparisonCellPayload.optional(),
  favorites: ComparisonCellPayload.optional(),
  tags: ComparisonCellPayload.optional(),
  summary: ComparisonCellPayload.optional(),
});

export const CompareResponse = z.looseObject({
  ok: z.literal(true),
  /** U-7 双模式：favorites=全部在本人收藏；public=只比公开数据。旧返回无此字段。 */
  mode: z.enum(["favorites", "public"]).optional(),
  items: z.array(CompareItemPayload),
});

/**
 * 对照快照（POST /api/compare/snapshots，Batch 4 Phase 2 P2-3）：
 * 快照对外形态，不含 owner_identity。items 与 GET /api/compare 共用
 * CompareItemPayload——快照存的就是服务端现算的同一对照行；P2-2 之前
 * 的旧快照可能没有 price 格，price 在 CompareItemPayload 里已是 optional。
 */
export const ComparisonSnapshotPayload = z.looseObject({
  id: z.string(),
  siteIds: z.array(z.string()),
  items: z.array(CompareItemPayload),
  createdAt: z.number(),
});

export const ComparisonSnapshotCreateResponse = z.looseObject({
  ok: z.literal(true),
  snapshot: ComparisonSnapshotPayload,
});

/**
 * 对照分享（POST /api/compare/snapshots/:id/publish、PATCH/DELETE
 * /api/compare/shares/:slug，Batch 4 Phase 2 P2-4）：shareView 的对外
 * 形态，不含 owner_identity；发布回执在 share 上多一个公开链接 url。
 */
export const ComparisonSharePayload = z.looseObject({
  slug: z.string(),
  fields: z.array(z.string()),
  status: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const ComparisonSharePublishResponse = z.looseObject({
  ok: z.literal(true),
  share: ComparisonSharePayload.extend({ url: z.string() }),
});

export const ComparisonShareUpdateResponse = z.looseObject({
  ok: z.literal(true),
  share: ComparisonSharePayload,
});

/**
 * 站点价格（POST/DELETE /api/sites/:id/price、POST /api/sites/:id/price/scrape，
 * Batch 4 Phase 2 P2-2）：priceView 的对外形态。currency/period 在 core 里
 * 与 SitePriceEntry 同口径记 string（枚举的 canonical 清单在
 * apps/api/src/routes/site-prices.ts 的 PRICE_CURRENCIES/PRICE_PERIODS，
 * 后端 400 拦截非法值）。
 */
export const SitePricePayload = z.looseObject({
  id: z.string(),
  siteId: z.string(),
  amountMinor: z.number(),
  currency: z.string(),
  period: z.string(),
  freeTierLimit: z.string().nullable(),
  sourceType: z.enum(["manual", "official_scrape"]),
  sourceUrl: z.string().nullable(),
  verifiedAt: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const SitePriceUpsertResponse = z.looseObject({
  ok: z.literal(true),
  price: SitePricePayload,
});

/** DELETE /api/sites/:id/price 回执：幂等，无记录也回 200 { deleted: false }。 */
export const SitePriceDeleteResponse = z.looseObject({
  ok: z.literal(true),
  deleted: z.boolean(),
});

/** 抓取返回的一条价格候选（PriceScrapeCandidate 的契约形态）。 */
export const PriceScrapeCandidatePayload = z.looseObject({
  text: z.string(),
  amount: z.number().nullable(),
  amountMinor: z.number().nullable(),
  currency: z.string().nullable(),
  period: z.string().nullable(),
  confirmToken: z.string().nullable(),
});

export const PriceScrapeResponse = z.looseObject({
  ok: z.literal(true),
  siteId: z.string(),
  sourceUrl: z.string().nullable(),
  robots_disallowed: z.boolean(),
  candidates: z.array(PriceScrapeCandidatePayload),
  message: z.string(),
});

/**
 * 刷新验证（POST /api/sites/:id/verify，Batch 4 Phase 2 P2-1）：
 * 202 已受理后台验证 / 200 robots 置灰，两者同形。
 */
export const SiteVerifyResponse = z.looseObject({
  ok: z.literal(true),
  siteId: z.string(),
  status: z.enum(["pending", "robots_disallowed"]),
  robots_disallowed: z.boolean(),
  message: z.string(),
  lastCheckedAt: z.number().nullable(),
});

/** 对照快照列表（GET /api/compare/snapshots，Batch 4 Phase 2 P2-3）。 */
export const ComparisonSnapshotListResponse = z.looseObject({
  ok: z.literal(true),
  snapshots: z.array(ComparisonSnapshotPayload),
});

/** 两快照逐格 diff（GET /api/compare/snapshots/{id}/diff，P2-3）。 */
export const SnapshotDiffChangePayload = z.looseObject({
  siteId: z.string(),
  title: z.string(),
  dimension: z.enum(["pricing", "price", "platform", "form", "maintenance", "note", "migration"]),
  kind: z.enum(["value_changed", "became_verified", "verification_added"]),
  oldValue: z.string().nullable(),
  newValue: z.string().nullable(),
  oldVerified: z.boolean(),
  newVerified: z.boolean(),
});

export const ComparisonSnapshotDiffResponse = z.looseObject({
  ok: z.literal(true),
  diff: z.looseObject({
    base: z.object({ id: z.string(), createdAt: z.number() }),
    against: z.object({ id: z.string(), createdAt: z.number() }),
    changes: z.array(SnapshotDiffChangePayload),
  }),
});

/**
 * 公开分享的对照格（projectCell 的投影形态，P2-4）：只有白名单字段
 *（pricing/platform/form/maintenance/price），note/migration 永不进结果；
 * 价格原始字段（amountMinor/currency/period/freeTierLimit/sourceUrl）一律
 * 不复制；stale 只在 price 格 90–180 天为 true 时保留。
 */
export const PublishedComparisonCellPayload = z.looseObject({
  value: z.union([z.string(), z.array(z.string())]).nullable(),
  source: z.string(),
  verified: z.boolean(),
  verifiedAt: z.number().nullable(),
  stale: z.boolean().optional(),
});

export const PublishedComparisonItemPayload = z.looseObject({
  siteId: z.string(),
  title: z.string(),
  url: z.string(),
  pricing: PublishedComparisonCellPayload.optional(),
  platform: PublishedComparisonCellPayload.optional(),
  form: PublishedComparisonCellPayload.optional(),
  maintenance: PublishedComparisonCellPayload.optional(),
  price: PublishedComparisonCellPayload.optional(),
  rank: PublishedComparisonCellPayload.optional(),
  favorites: PublishedComparisonCellPayload.optional(),
  tags: PublishedComparisonCellPayload.optional(),
  summary: PublishedComparisonCellPayload.optional(),
});

export const PublishedComparisonSnapshotPayload = z.looseObject({
  id: z.string(),
  siteIds: z.array(z.string()),
  items: z.array(PublishedComparisonItemPayload),
  createdAt: z.number(),
});

/** 公开读分享（GET /api/compare/shares/:slug，P2-4）：share 只有 slug/fields/createdAt，永不含 owner。 */
export const ComparisonShareReadResponse = z.looseObject({
  ok: z.literal(true),
  share: z.looseObject({
    slug: z.string(),
    fields: z.array(z.string()),
    createdAt: z.number(),
  }),
  snapshot: PublishedComparisonSnapshotPayload,
});

/** 探活结论（GET /api/sites/:id/verify 的 outcome，P2-1）：SiteProbeResult 的契约形态。 */
export const SiteProbeOutcomePayload = z.looseObject({
  kind: z.enum(["ok", "blocked", "parked", "dead", "unverified", "server-error"]),
  status: z.number().optional(),
  latencyMs: z.number(),
  redirectTo: z.string().nullable().optional(),
  reason: z.string(),
  robotsDisallowed: z.boolean().optional(),
  fromCache: z.boolean().optional(),
  checkedAt: z.number().optional(),
});

/** 轮询刷新验证状态（GET /api/sites/:id/verify，P2-1）。 */
export const SiteVerifyStatusResponse = z.looseObject({
  ok: z.literal(true),
  siteId: z.string(),
  status: z.enum(["idle", "pending", "done", "robots_disallowed"]),
  outcome: SiteProbeOutcomePayload.nullable(),
  robots_disallowed: z.boolean(),
  finishedAt: z.number().nullable(),
  lastCheckedAt: z.number().nullable(),
  previousLastCheckedAt: z.number().nullable(),
});

export const FavoriteUpdateResponse = z.looseObject({
  ok: z.literal(true),
  favorite: FavoritePayload,
});

/** 收藏夹改名/排序回执：载荷键是 folder 而不是 favorite */
export const FavoriteFolderUpdateResponse = z.looseObject({
  ok: z.literal(true),
  folder: FavoriteFolderPayload,
});

/** DELETE /api/favorites（清空）回执：removed 是清掉的条数 */
export const FavoriteRemovalResponse = z.looseObject({
  ok: z.literal(true),
  removed: z.number().int(),
});

/** DELETE /api/favorites/{siteId} 回执：removed 是布尔（这一条是否真的被删）。两种语义不能共用同一 schema */
export const FavoriteSiteRemovalResponse = z.looseObject({
  ok: z.literal(true),
  removed: z.boolean(),
});

/* ------------------------------------------------------------------ *
 * 精选专题
 * ------------------------------------------------------------------ */

export const COLLECTION_KIND_VALUES = ["topic", "geo", "roadmap"] as const;
const CollectionKindSchema = z.enum(COLLECTION_KIND_VALUES);

export const CollectionPayload = z.looseObject({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string().nullable().optional(),
  kind: CollectionKindSchema,
  icon: z.string().nullable().optional(),
  sort: z.number(),
  enabled: z.boolean(),
  siteCount: z.number().int().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const CollectionListResponse = z.array(CollectionPayload);

/** 专题详情里的站点：站点全量字段 + 该专题内的条目注记与排序 */
export const CollectionSitePayload = z.looseObject({
  ...SitePayload.shape,
  collectionNote: z.string().nullable().optional(),
  collectionSort: z.number().optional(),
});

export const CollectionDetailResponse = z.looseObject({
  collection: CollectionPayload,
  sites: z.array(CollectionSitePayload),
});

/** POST /api/collections 与 PATCH /api/collections/{id} 均直接返回专题对象 */

export const CollectionDeleteResponse = z.looseObject({
  ok: z.literal(true),
  id: z.string(),
});

/** 专题条目 add/update/remove 的共用回执 */
export const CollectionItemMutationResponse = z.looseObject({
  ok: z.literal(true),
  collectionId: z.string(),
  siteId: z.string(),
});

/* ------------------------------------------------------------------ *
 * 插件安装生命周期（写侧）
 * ------------------------------------------------------------------ */

/**
 * 安装/卸载响应里的插件卡片。
 * 写路由直接回传仓储记录（当前未走 publicPlugin() 剔敏），因此 ownerIdentity /
 * pendingChangelog 这类内部字段**可能出现**；looseObject 放行多余字段，
 * 但契约只承诺下面这些公开字段，调用方不该依赖内部字段。
 */
const PluginMutationPayload = z.looseObject({
  id: z.string(),
  slug: z.string(),
  kind: PluginKindSchema,
  name: z.string(),
  description: z.string(),
  icon: z.string().nullable(),
  tags: z.array(z.string()),
  author: z.string().nullable(),
  authorKind: z.string().nullable(),
  version: z.string(),
  status: z.string(),
  source: z.string(),
  installCount: z.number().int(),
  starCount: z.number().int(),
  ratingAvg: z.number(),
  reviewCount: z.number().int(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

/**
 * 安装落库的增量结果。
 * bundle 的逐成员明细只在装 bundle 时出现；site-pack 的类目缺口/父级不一致
 * 也只是告警字段——都不写成 required，免得为空时契约假红。
 */
const PluginInstallAppliedPayload = z.looseObject({
  sitesAdded: z.number().int(),
  sitesSkipped: z.number().int(),
  categoriesCreated: z.number().int(),
  createdSiteIds: z.array(z.string()),
  enginesAdded: z.number().int().optional(),
  categoryGaps: z.array(z.string()).optional(),
  categoryParentMismatches: z.array(z.string()).optional(),
  bundleItems: z
    .array(
      z.looseObject({
        slug: z.string(),
        kind: PluginKindSchema,
        name: z.string(),
        alreadyInstalled: z.boolean(),
        sitesAdded: z.number().int(),
        sitesSkipped: z.number().int(),
        enginesAdded: z.number().int(),
      }),
    )
    .optional(),
});

export const PluginInstallResponse = z.looseObject({
  ok: z.literal(true),
  plugin: PluginMutationPayload,
  // install 记录含调用方身份：存在性与版本是客户端「已装版本」提示的依据
  install: z.looseObject({
    pluginId: z.string(),
    version: z.string(),
    installedAt: z.number(),
    removedAt: z.number().nullable(),
  }),
  // true = 重复安装（幂等），计数未变
  alreadyInstalled: z.boolean(),
  applied: PluginInstallAppliedPayload,
});

/**
 * 卸载回执。
 * removed=false 是幂等语义（本来就没装），不是错误；sitesRemoved 与 categoriesRemoved
 * 是 result.removedSites/removedCategories 的对外别名，两套键同时存在是历史形状。
 */
export const PluginUninstallResponse = z.looseObject({
  ok: z.literal(true),
  plugin: PluginMutationPayload,
  removed: z.boolean(),
  removedSites: z.number().int(),
  removedCategories: z.number().int(),
  sitesRemoved: z.number().int(),
  categoriesRemoved: z.number().int(),
});

export const PluginStarResponse = z.looseObject({
  ok: z.literal(true),
  starred: z.boolean(),
  starCount: z.number().int(),
});

/**
 * 禁用/启用已安装插件回执（D 批）：扁平契约，disabled 由安装记录的
 * disabledAt 派生；changed=false 是幂等语义（已经是目标状态，不是错误）。
 * disable 与 enable 共用同一形状。
 */
export const PluginDisableResponse = z.looseObject({
  ok: z.literal(true),
  slug: z.string(),
  version: z.string(),
  disabled: z.boolean(),
  disabledAt: z.number().nullable(),
  changed: z.boolean(),
});

/** 作者档案（D 批）：与 store 的 PluginAuthorProfile 同形 */
export const PluginAuthorProfilePayload = z.looseObject({
  ownerKey: z.string(),
  displayName: z.string().nullable(),
  bio: z.string().nullable(),
  avatar: z.string().nullable(),
  links: z.looseObject({
    homepage: z.string().optional(),
    github: z.string().optional(),
    x: z.string().optional(),
  }),
  donateUrl: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const PluginAuthorProfileResponse = z.looseObject({
  ok: z.literal(true),
  profile: PluginAuthorProfilePayload,
});

/**
 * 真实回滚回执（B-1）：安装回执 + 回滚三元组（从哪个版本回滚到哪个版本、
 * 移除了多少新版独有站点）。路由返回 { ok: true, ...store 回滚结果 }。
 */
export const PluginRollbackResponse = PluginInstallResponse.extend({
  rolledBackFrom: z.string(),
  rolledBackTo: z.string(),
  sitesRemoved: z.number().int(),
});

/** 评价记录（B-3 删除回执里的快照）：与 store 的 PluginReviewRecord 同形 */
export const PluginReviewPayload = z.looseObject({
  id: z.string(),
  pluginId: z.string(),
  identity: z.string(),
  rating: z.number(),
  title: z.string().nullable(),
  content: z.string().nullable(),
  installedVersion: z.string(),
  status: z.string(),
  reportCount: z.number().int(),
  moderationNote: z.string().nullable(),
  moderatedAt: z.number().nullable(),
  moderatedBy: z.string().nullable(),
  authorReply: z.string().nullable().optional(),
  authorRepliedAt: z.number().nullable().optional(),
  helpfulCount: z.number().int(),
  helpfulByMe: z.boolean().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

/** 单插件安装趋势（D 批）：GET /api/plugins/{slug}/trend?days=30 */
export const PluginInstallTrendResponse = z.looseObject({
  ok: z.literal(true),
  pluginId: z.string(),
  slug: z.string(),
  days: z.number().int(),
  total: z.number().int(),
  series: z.array(
    z.looseObject({
      date: z.string(),
      installs: z.number().int(),
    }),
  ),
});

/** 评价删除回执（B-3）：硬删除，review 是删除前的快照 */
export const PluginReviewDeleteResponse = z.looseObject({
  ok: z.literal(true),
  deleted: z.literal(true),
  review: PluginReviewPayload,
});

/** 评价「有用」投票切换回执（P2-3）：helpful=true 为投上，false 为撤回 */
export const PluginReviewHelpfulResponse = z.looseObject({
  ok: z.literal(true),
  helpful: z.boolean(),
  helpfulCount: z.number().int(),
  review: PluginReviewPayload,
});

/** PATCH /api/plugins/{slug}/featured：精选位变更后回传公开插件卡片 */
export const PluginFeaturedResponse = z.looseObject({
  ok: z.literal(true),
  plugin: PluginMutationPayload,
});

/** 无载荷写回执（DELETE 收藏夹等「只表示成功」的端点） */
export const OkResponse = z.looseObject({ ok: z.literal(true) });

/** 截图上传回执（POST /api/admin/sites/{id}/screenshot，U-5）：验收通过才回 200 */
export const ScreenshotUploadResponse = z.looseObject({
  ok: z.literal(true),
  screenshotKey: z.string(),
  bytes: z.number(),
  width: z.number(),
  height: z.number(),
});

/** 截图失败登记回执（POST /api/admin/sites/{id}/screenshot/failure，U-5） */
export const ScreenshotFailureResponse = z.looseObject({
  ok: z.literal(true),
  failures: z.number(),
  attempts: z.number(),
});

/** 截图覆盖统计（GET /api/admin/screenshots/stats 与 due 的 stats，U-5） */
export const ScreenshotStatsResponse = z.looseObject({
  activeSites: z.number(),
  withScreenshot: z.number(),
  captureOk: z.number(),
  captureFailed: z.number(),
  dueNow: z.number(),
});

/** 截图到期清单（GET /api/admin/screenshots/due，U-5） */
export const ScreenshotDueResponse = z.looseObject({
  items: z.array(
    z.looseObject({
      id: z.string(),
      url: z.string(),
      title: z.string(),
      attempts: z.number(),
      failures: z.number(),
      refresh: z.boolean(),
    }),
  ),
  stats: ScreenshotStatsResponse,
});

/** 带消息文案的成功回执（邮箱验证 / 密码重置等） */
export const OkMessageResponse = z.looseObject({
  ok: z.literal(true),
  message: z.string(),
});

/** POST /api/account/register：注册成功回执 */
export const AccountRegisterResponse = z.looseObject({
  ok: z.literal(true),
  user: z.looseObject({
    id: z.string(),
    username: z.string(),
    email: z.string(),
  }),
  message: z.string(),
});

/* ------------------------------------------------------------------ *
 * 通知中心（站内信 + 投递台账）
 * ------------------------------------------------------------------ */

/**
 * 一条站内通知。`readAt` 为 null 表示未读；`body` 可空（只有标题的提醒）。
 * identity 是服务端规范化后的收件人键，前端只当不透明串用。
 */
export const NotificationItemPayload = z.looseObject({
  id: z.string(),
  identity: z.string(),
  kind: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  readAt: z.number().nullable(),
  createdAt: z.number(),
});

/** GET /api/me/notifications 与 GET /api/admin/notifications 共用的分页壳 */
export const NotificationListResponse = z.looseObject({
  items: z.array(NotificationItemPayload),
  hasMore: z.boolean(),
  unread: z.number().int(),
  nextOffset: z.number().int(),
});

/** GET /api/me/notifications/unread-count：角标轮询的最小载荷 */
export const NotificationUnreadCountResponse = z.looseObject({
  ok: z.literal(true),
  unread: z.number().int(),
});

/**
 * GET /api/admin/notifications/deliveries：投递台账。
 * status/attempts/nextAttemptAt 是重试判据，缺一个后台就只能看不能判。
 */
export const NotificationDeliveryItemPayload = z.looseObject({
  id: z.string(),
  identity: z.string(),
  channel: z.string(),
  kind: z.string(),
  status: z.enum(["pending", "delivered", "deferred", "failed"]),
  attempts: z.number().int(),
  nextAttemptAt: z.number().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.number(),
  deliveredAt: z.number().nullable(),
});

export const NotificationDeliveryListResponse = z.looseObject({
  items: z.array(NotificationDeliveryItemPayload),
  hasMore: z.boolean(),
  nextOffset: z.number().int(),
});

/**
 * GET /api/categories/{id}/impact：删类目前的影响面预演。
 * 四个计数必须是服务端算好的数——前端自己遍历全树会把「能不能删」的判断
 * 变成一次客户端复制，两侧口径一旦分叉就等于没有护栏。
 */
export const CategoryImpactResponse = z.looseObject({
  category: z.looseObject({
    id: z.string(),
    title: z.string(),
    slug: z.string().nullable(),
    enabled: z.boolean(),
    parentId: z.string().nullable(),
    anchor: z.string(),
  }),
  childCategories: z.number().int(),
  descendantCategories: z.number().int(),
  directSites: z.number().int(),
  subtreeSites: z.number().int(),
});

/* ------------------------------------------------------------------ *
 * 视频库只读查询（/api/videos）
 * ------------------------------------------------------------------ */

/**
 * 视频条目：列表与详情共用同一形状。
 * `videoConfig`（章节树/字幕）只在详情或 `compact=0` 时返回，内部形状归视频域维护，
 * 这里只约束它会以对象出现，不把章节协议复制进契约。
 */
export const VideoItemPayload = z.looseObject({
  id: z.string(),
  categoryId: z.string(),
  title: z.string(),
  href: z.string(),
  description: z.string().nullable(),
  icon: z.string().nullable(),
  enabled: z.boolean(),
  sort: z.number().int(),
  platform: z.string().nullable(),
  externalId: z.string().nullable(),
  author: z.string().nullable(),
  durationSec: z.number().nullable(),
  publishedAt: z.string().nullable(),
  qualityScore: z.number().nullable(),
  freshnessScore: z.number().nullable(),
  healthStatus: z.string().nullable(),
  sourceType: z.string().nullable(),
  pinned: z.boolean(),
  updatedAt: z.number(),
  // 详情/compact=0 才出现；脏数据缺 config 时服务端归一成 null，不是省略
  videoConfig: z.record(z.string(), z.unknown()).nullable().optional(),
});

/**
 * GET /api/videos：分页壳。
 * `source` 必须如实标注本次供数走了关系表（db）还是 KV 文档（kv）——
 * 灰度期靠它核对读路径是否真的切过去，而不是只看响应有没有数据。
 */
export const VideoListResponse = z.looseObject({
  source: z.enum(["db", "kv"]),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
  returned: z.number().int(),
  items: z.array(VideoItemPayload),
});

/** GET /api/videos/{id}：详情，始终带完整 videoConfig 之外的条目字段 */
export const VideoDetailResponse = z.looseObject({
  source: z.enum(["db", "kv"]),
  item: VideoItemPayload,
});

/* ------------------------------------------------------------------ *
 * 写路由回执（P1-8：write/admin 路由的可生成契约）
 * ------------------------------------------------------------------ */

/** 标签增删改的通用回执：各操作按仓库返回附带 unbound/moved/alias 之一 */
export const TagMutationResponse = z.looseObject({
  ok: z.literal(true),
  unbound: z.number().int().optional(),
  moved: z.number().int().optional(),
  alias: z.string().optional(),
});

export const CategoryMergeResponse = z.looseObject({
  ok: z.literal(true),
  movedSites: z.number().int(),
  removedCategories: z.number().int(),
});

const SiteBulkPlanItem = z.object({
  id: z.string(),
  action: z.enum(["apply", "skip"]),
  reason: z.string().optional(),
});

/** POST /api/sites/bulk：dryRun 与执行态共用一份形状（字段按阶段出现） */
export const SiteBulkResponse = z.looseObject({
  dryRun: z.boolean(),
  op: z.enum(["delete", "setCategory", "setStatus"]),
  total: z.number().int().optional(),
  wouldApply: z.number().int().optional(),
  applied: z.number().int().optional(),
  skipped: z.number().int().optional(),
  plan: z.array(SiteBulkPlanItem),
});

/** POST /api/sites/batch：批量导入回执（201） */
export const SiteBatchResponse = z.looseObject({
  ok: z.literal(true),
  created: z.number().int(),
  duplicates: z.number().int(),
  categoryDegraded: z.number().int(),
  sites: z.array(SitePayload),
});

/** 任务记录的最小可依赖形状（GET /api/jobs/:id 与 retry 响应共用） */
export const JobSummaryPayload = z.looseObject({
  id: z.string(),
  kind: z.string(),
  status: z.string(),
  attempts: z.number().int(),
  error: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  nextRunAt: z.number().nullable().optional(),
  progressDone: z.number().int().optional(),
  progressTotal: z.number().int().optional(),
});

export const JobEnqueuedResponse = z.object({
  id: z.string(),
  kind: z.string(),
});

export const JobCancelResponse = z.object({
  ok: z.literal(true),
  id: z.string(),
  status: z.enum(["cancelled", "cancelling"]),
  abortedLocally: z.boolean(),
});

export const JobRetryResponse = z.object({
  ok: z.literal(true),
  job: JobSummaryPayload,
});

export const JobPruneResponse = z.object({
  ok: z.literal(true),
  pruned: z.number().int(),
  olderThanDays: z.number().int(),
});

/** API 凭据的公开字段（不含明文与哈希） */
const apiTokenCoreShape = {
  id: z.string(),
  name: z.string(),
  scopes: z.array(z.string()),
  ownerIdentity: z.string().nullable(),
  expiresAt: z.number().nullable(),
  lastUsedAt: z.number().nullable(),
  createdAt: z.number(),
  revokedAt: z.number().nullable(),
  rotatedAt: z.number().nullable(),
  tokenPrefix: z.string().nullable(),
};

export const ApiTokenPayload = z.looseObject(apiTokenCoreShape);

/** GET /api/tokens：凭据列表（按创建时间倒序） */
export const ApiTokenListResponse = z.array(ApiTokenPayload);

/** POST /api/tokens 与 rotate 的唯一区别是 note 文案；明文只在此出现一次 */
export const ApiTokenIssueResponse = z.looseObject({
  ...apiTokenCoreShape,
  token: z.string(),
  note: z.string(),
});

/** POST /api/admin/notifications/read-all */
export const NotificationReadAllResponse = z.object({
  ok: z.literal(true),
  marked: z.number().int(),
});

/** PATCH /api/submissions/{number}：审核回执 */
/** 原因生成被额度挡住时的结构化信息（与 llm-quota 的响应体同口径） */
export const SubmissionReviewReasonQuota = z.object({
  scope: z.enum(["identity", "anonymous", "system"]),
  metric: z.enum(["calls", "tokens"]),
  limit: z.number().int(),
  used: z.number().int(),
  blockedBy: z.enum(["usage", "reservation", "both"]),
  retryAfterSeconds: z.number().int(),
});

export const SubmissionReviewResponse = z.object({
  ok: z.literal(true),
  message: z.string(),
  siteId: z.string(),
  /** 原因文本来源：AI 生成 / 通用模板 / 额度用完降级（不许模板冒充 AI） */
  reasonSource: z.enum(["ai", "template", "quota"]).optional(),
  reasonQuota: SubmissionReviewReasonQuota.optional(),
});

/** GET /api/submissions/feedback：收录反馈（提交后网址收录情况汇报） */
export const SubmissionFeedbackItem = z.object({
  siteId: z.string(),
  title: z.string(),
  url: z.string(),
  submittedAt: z.number(),
  status: z.enum(["pending", "approved", "rejected"]),
  reason: z.string(),
  reviewedAt: z.number().nullable(),
});

export const SubmissionFeedbackResponse = z.object({
  ok: z.literal(true),
  items: z.array(SubmissionFeedbackItem),
});

/* ------------------------------------------------------------------ *
 * 运维/存储管理面回执
 * ------------------------------------------------------------------ */

export const MaintenanceStatusResponse = z.looseObject({
  ok: z.boolean(),
  dialect: z.enum(["sqlite", "pg"]),
  integrity: z.string(),
  dbSizeBytes: z.number().nullable(),
  pageCount: z.number().optional(),
  pageSize: z.number().optional(),
  freePages: z.number().optional(),
  tableCounts: z.record(z.string(), z.number()),
});

export const MaintenanceActionResult = z.looseObject({
  ok: z.boolean(),
  tookMs: z.number(),
  message: z.string().optional(),
  skipped: z.boolean().optional(),
  logSize: z.number().optional(),
});

/* ------------------------------------------------------------------ *
 * 链接巡检后台（A10）：坏站清单与可见性处置回执
 * ------------------------------------------------------------------ */

export const LinkHealthItem = z.looseObject({
  siteId: z.string(),
  title: z.string(),
  url: z.string(),
  categoryId: z.string(),
  status: z.string(),
  enabled: z.boolean(),
  consecutiveFailures: z.number(),
  lastCheckedAt: z.number().nullable(),
  httpStatus: z.number().nullable(),
  error: z.string().nullable(),
  errorKind: z.string(),
});

export const LinkHealthOverviewResponse = z.looseObject({
  ok: z.boolean(),
  summary: z.looseObject({
    totalSites: z.number(),
    checkedSites: z.number(),
    uncheckedSites: z.number(),
    coveragePct: z.number(),
    brokenCount: z.number(),
    failingCount: z.number(),
    failThreshold: z.number(),
    lastPatrolAt: z.number().nullable(),
  }),
  items: z.array(LinkHealthItem),
});

export const LinkHealthVisibilityResponse = z.looseObject({
  ok: z.boolean(),
  updated: z.number(),
  results: z.array(
    z.looseObject({
      siteId: z.string(),
      ok: z.boolean(),
      enabled: z.boolean().optional(),
      reason: z.string().optional(),
    }),
  ),
});

export const StorageWriteResponse = z.looseObject({
  ok: z.literal(true),
  note: z.string(),
  version: z.number().optional(),
});

export const StorageDeleteResponse = z.object({
  ok: z.literal(true),
  path: z.string(),
});

// R11 正规入口 POST /api/site/asset：服务端复验后自算 sha256 拼名，url/name 以此为准
export const SiteAssetUploadResponse = z.object({
  success: z.literal(true),
  url: z.string(),
  name: z.string(),
  bytes: z.number(),
  mime: z.string(),
  kind: z.string(),
  sha256: z.string(),
  width: z.number().nullable(),
  height: z.number().nullable(),
});

const StorageAssetPayload = z.looseObject({
  references: z.array(z.string()),
  kind: z.string(),
  createdAt: z.number(),
  mime: z.string().nullable(),
  sha256: z.string().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  path: z.string(),
  name: z.string(),
  bytes: z.number(),
  updatedAt: z.number(),
});

export const StorageAssetListResponse = z.object({
  assets: z.array(StorageAssetPayload),
  limit: z.number().int(),
});

/** POST /api/admin/audit/scan：自治巡检报告 */
export const SiteAuditScanResponse = z.looseObject({
  ok: z.literal(true),
  scanned: z.number().int(),
  summary: z.looseObject({
    scannedAt: z.number(),
    totalSites: z.number().int(),
    activeCount: z.number().int(),
    brokenCount: z.number().int(),
    healthScore: z.number(),
    issues: z.array(z.looseObject({ siteId: z.string(), url: z.string(), title: z.string() })),
  }),
});

/** POST /api/admin/audit/apply：采纳自愈建议 */
export const SiteAuditApplyResponse = z.looseObject({
  ok: z.literal(true),
  action: z.enum(["wayback", "replacement", "dismiss"]),
  siteId: z.string(),
});

/* ------------------------------------------------------------------ *
 * 公开读路由：Top-20 高频端点补齐
 * ------------------------------------------------------------------ */

/** GET /api/tags/resolve：别名归一化解析 */
export const ResolveTagResponse = z.looseObject({
  ok: z.literal(true),
  tag: TagPayload,
});

/** GET /api/tags/{id}/related：标签共现相邻主题（标签页不再是没有出口的死胡同） */
export const RelatedTagsResponse = z.looseObject({
  ok: z.literal(true),
  tagId: z.string(),
  tagSlug: z.string(),
  related: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      slug: z.string(),
      group: z.string(),
      color: z.string().nullable(),
      sharedSites: z.number().int(),
    }),
  ),
});

const FacetDefinitionPayload = z.looseObject({
  key: z.string(),
  label: z.string(),
  labelEn: z.string().optional(),
  description: z.string().optional(),
  multiselect: z.boolean().optional(),
  options: z.array(z.looseObject({ value: z.string(), label: z.string(), labelEn: z.string().optional() })),
});

const FacetGroupSummaryPayload = z.looseObject({
  key: z.string(),
  label: z.string(),
  labelEn: z.string().optional(),
  description: z.string().optional(),
  options: z.array(
    z.looseObject({
      value: z.string(),
      label: z.string(),
      labelEn: z.string().optional(),
      count: z.number().int(),
    }),
  ),
});

/** GET /api/facets：受控分面定义 + 当前筛选下的计数 */
export const FacetsResponse = z.looseObject({
  ok: z.literal(true),
  definitions: z.array(FacetDefinitionPayload),
  facets: z.array(FacetGroupSummaryPayload),
});

/** GET /api/sites/{id}/facets：单个站点的分面值 */
export const SiteFacetsResponse = z.looseObject({
  ok: z.literal(true),
  siteId: z.string(),
  facets: z.record(z.string(), z.array(z.string())),
});

/**
 * GET /api/sites/{id}/decision：详情页决策数据（五件套 + 热度信号）。
 * 全部真实数据：价格=facets.pricing 受控词（未标注回 null）、
 * 名次=分类内与公开列表同序、收藏量=真实计数、趋势=health_checks
 * 历史（不足 3 次回 null）。null 都是「无数据明说」，不是故障。
 */
export const SiteDecisionResponse = z.looseObject({
  pricing: z
    .looseObject({ value: z.string(), label: z.string() })
    .nullable(),
  categoryRank: z
    .looseObject({
      rank: z.number().int(),
      total: z.number().int(),
      percentile: z.number().nullable(),
    })
    .nullable(),
  favoritesCount: z.number().int(),
  health: z.looseObject({
    ok: z.boolean().nullable(),
    httpStatus: z.number().int().nullable(),
    latencyMs: z.number().nullable(),
    lastCheckedAt: z.number().nullable(),
    checks: z.number().int(),
    okRate: z.number().nullable(),
    trend: z.enum(["stable", "flaky", "down"]).nullable(),
  }),
  screenshotKey: z.string().nullable(),
  visitCount: z.number().int(),
});

/**
 * POST /api/sites/decision-batch：批量卡片信号（首页/分类卡回填）。
 * 每站只含卡面三信号（价格/名次分位/健康趋势），口径与单站 decision
 * 逐字一致；不可见/不存在的 id 不在 signals 里出现。
 */
export const SiteCardSignal = z.looseObject({
  pricing: z
    .looseObject({ value: z.string(), label: z.string() })
    .nullable(),
  categoryRank: z
    .looseObject({
      rank: z.number().int(),
      total: z.number().int(),
      percentile: z.number().nullable(),
    })
    .nullable(),
  health: z.looseObject({
    ok: z.boolean().nullable(),
    lastCheckedAt: z.number().nullable(),
    checks: z.number().int(),
    okRate: z.number().nullable(),
    trend: z.enum(["stable", "flaky", "down"]).nullable(),
  }),
});

export const SiteDecisionBatchResponse = z.looseObject({
  signals: z.record(z.string(), SiteCardSignal),
});

/** GET /api/plugins/{slug}：详情页需要的插件卡片 + 私有状态 */
export const PluginDetailResponse = z.looseObject({
  plugin: PluginMutationPayload.extend({
    installed: z.boolean(),
    starred: z.boolean(),
    installedVersion: z.string().nullable(),
    installedAt: z.number().nullable(),
    hasUpgrade: z.boolean(),
    upgradeDiff: z.unknown(),
    reviewStats: z.unknown(),
    myReview: z.unknown(),
    isOwner: z.boolean(),
  }),
  summary: z.unknown(),
});

/** PUT /api/sites/{id}/relations：覆盖写回执（回读的完整关系集） */
export const RelationsUpdateResponse = z.looseObject({
  ok: z.literal(true),
  siteId: z.string(),
  total: z.number().int(),
  relations: z.array(SiteRelationSchema),
});

/* ------------------------------------------------------------------ *
 * 分类/标签治理（taxonomy）
 * ------------------------------------------------------------------ */

const TaxonomyProposalPayload = z.looseObject({
  id: z.string(),
  kind: z.enum(TAXONOMY_PROPOSAL_KINDS),
  targetId: z.string(),
  targetTitle: z.string().optional(),
  currentValue: z.string().optional(),
  suggestedValue: z.string(),
  confidence: z.number(),
  reason: z.string(),
  status: z.enum(["pending", "applied", "dismissed"]),
  meta: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.number(),
  appliedAt: z.number().nullable().optional(),
});

/** POST /api/taxonomy/audit：全站治理审计报告 */
export const TaxonomyAuditResponse = z.looseObject({
  ok: z.literal(true),
  dryRun: z.boolean(),
  proposalsCount: z.number().int(),
  byKind: z.record(z.string(), z.number()),
  proposals: z.array(TaxonomyProposalPayload),
});

/** 单条提案的采纳/驳回回执 */
export const TaxonomyProposalMutationResponse = z.looseObject({
  ok: z.literal(true),
  message: z.string().optional(),
  proposal: TaxonomyProposalPayload,
});

/** POST /api/taxonomy/proposals/batch：批量结果如实分成功/失败 */
export const TaxonomyBatchResponse = z.looseObject({
  ok: z.literal(true),
  action: z.enum(["apply", "dismiss"]),
  total: z.number().int(),
  successCount: z.number().int(),
  failedCount: z.number().int(),
  errors: z.array(z.string()),
});

/* ------------------------------------------------------------------ *
 * 投稿与短链
 * ------------------------------------------------------------------ */

export const SubmissionCreateResponse = z.object({
  ok: z.literal(true),
  message: z.string(),
  siteId: z.string(),
});

export const ShortlinkCreateResponse = z.object({
  ok: z.literal(true),
  code: z.string(),
  path: z.string(),
  target: z.string(),
});

/* ------------------------------------------------------------------ *
 * 站点纠错上报与复核（升级第 10 条，apps/api/src/routes/site-reports.ts）
 * ------------------------------------------------------------------ */

/** 上报问题类型（与路由 SITE_REPORT_KINDS 同值；toReport 解析后只剩合法值） */
export const SiteReportKind = z.enum([
  "wrong-description",
  "dead-link",
  "wrong-category",
  "wrong-pricing",
  "other",
]);

export const SiteReportSource = z.enum(["site-detail", "search", "peek"]);

export const SiteReportStatus = z.enum(["open", "in_progress", "resolved", "rejected"]);

/** POST /api/sites/{id}/reports：成功只返回 { ok, id }（路由注释冻结契约，201） */
export const SiteReportCreateResponse = z.object({
  ok: z.literal(true),
  id: z.string(),
});

/** 复核列表单条（路由 toReport 的原样形状；站点已清理时标题/链接为 null） */
export const SiteReportItemResponse = z.object({
  id: z.string(),
  siteId: z.string(),
  siteTitle: z.string().nullable(),
  siteUrl: z.string().nullable(),
  kinds: z.array(SiteReportKind),
  kindLabels: z.array(z.string()),
  detail: z.string(),
  contact: z.string().nullable(),
  source: SiteReportSource,
  status: SiteReportStatus,
  createdAt: z.number(),
});

/** GET /api/admin/site-reports：复核列表（ok 信封） */
export const SiteReportsListResponse = z.object({
  ok: z.literal(true),
  items: z.array(SiteReportItemResponse),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});

/** PATCH /api/admin/site-reports/{id}：流转回执（只改状态） */
export const SiteReportReviewResponse = z.object({
  ok: z.literal(true),
  id: z.string(),
  status: SiteReportStatus,
});

/* ------------------------------------------------------------------ *
 * 绑定表
 * ------------------------------------------------------------------ */

export interface ResponseSchemaBinding {
  /**
   * 响应体契约。`noContent: true` 的绑定没有响应体，此字段可省略——
   * 204 端点若硬塞一个 `{ok:true}` schema，文档会说谎（客户端会尝试解析空 body）。
   */
  schema?: z.ZodTypeAny;
  /**
   * OpenAPI components.schemas 里的组件名。
   * 显式命名（而不是从路由派生）是为了让生成的客户端类型可直接引用。
   */
  name: string;
  /**
   * 成功状态码，默认 "200"。
   * 写路由常以 201 表示「已创建」，收藏创建还会在幂等命中时回 200——
   * 声明多个状态码时 OpenAPI 里每个都指向同一份组件。
   */
  status?: string | string[];
  /** true = 成功响应无 body（204）。与 schema 互斥。 */
  noContent?: true;
}

/* ------------------------------------------------------------------ *
 * 统一错误包络（P2-2）
 * ------------------------------------------------------------------ */

/**
 * 错误响应契约。
 *
 * 兼容口径：`error` 仍是字符串（B1 后为机器码，与 `code` 同值）——前端与 BFF 里大量
 * `data.error || "..."` 在直接读它。一次改成嵌套对象会让所有存量调用方拿到 `[object Object]`，
 * 所以新增字段并列扩展：
 *   - `code`：稳定错误码（客户端按它分支，而不是匹配中文文案）
 *   - `requestId`：Fastify 请求 id，报障时把它交给运维即可定位日志
 *   - `details`：校验 issue 等结构化细节（旧路由里的 `detail` 已统一为 `details`）
 *   - `retryable`：明确「重试是否有意义」，避免客户端对所有 5xx 盲目重试
 *
 * looseObject 是因为历史路由会附带 `siteId` / `existingSiteId` 这类上下文；
 * 它们不是统一契约的一部分，但也不该让文档与实现互相否认。
 */
export const ErrorResponse = z.looseObject({
  error: z.string().describe("机器码（与 code 同值；兼容字段：存量客户端直接读这个字符串）"),
  code: z.string().optional().describe("稳定错误码（如 INVALID_ARGUMENT / NOT_FOUND / INTERNAL_ERROR）"),
  message: z.string().optional().describe("给人看的文案（新客户端优先读它；error 现为机器码）"),
  requestId: z.string().optional().describe("请求 id，用于在日志中定位同一次失败"),
  details: z.unknown().optional().describe("结构化细节（字段校验 issues 等）"),
  retryable: z.boolean().optional().describe("是否值得重试（false 时客户端不应自动重试）"),
});

/** GET /api/admin/ai/prices：模型单价簿 + 旧版单一价回落值 */
export const AdminAiPricesResponse = z.looseObject({
  prices: z.array(
    z.looseObject({
      model: z.string(),
      /** 输入价（¥/1K tokens） */
      promptPer1kRmb: z.number(),
      /** 输出价（¥/1K tokens） */
      completionPer1kRmb: z.number(),
      updatedAt: z.number(),
    }),
  ),
  /** 旧版单一价（¥/1K，输入输出同价）：单价簿没命中的模型才回落到它；无回落值时为 null */
  legacyUnitPriceRmb: z.number().nullable(),
});

/** POST /api/import/health-probe：导入体检批量探活（2026-11-30 commit 2）。
 * 单条结果形状与前端 ImportBookmarkHealth 逐字同源（state / httpStatus /
 * latencyMs / checkedAt / reason）；state 取值含 'unchecked'（私密跳过与
 * 预算用尽都落这里，checkedAt 为 null）。慢是前端展示档（accessible +
 * latencyMs > 3000ms），不在服务端单列，故 summary 里没有 slow。 */
export const ImportHealthProbeResultPayload = z.looseObject({
  id: z.string(),
  url: z.string(),
  state: z.enum([
    "accessible",
    "dead",
    "suspect-bot",
    "suspect-parked",
    "suspect-soft404",
    "suspect-thin",
    "anomaly",
    "unchecked",
  ]),
  httpStatus: z.number().nullable(),
  latencyMs: z.number().nullable(),
  checkedAt: z.number().nullable(),
  reason: z.string(),
});

export const ImportHealthProbeResponse = z.looseObject({
  ok: z.boolean(),
  received: z.number(),
  probed: z.number(),
  privateSkipped: z.number(),
  results: z.array(ImportHealthProbeResultPayload),
  summary: z.looseObject({
    received: z.number(),
    probed: z.number(),
    privateSkipped: z.number(),
    accessible: z.number(),
    dead: z.number(),
    suspect: z.number(),
    bot: z.number(),
    unchecked: z.number(),
  }),
});

/**
 * POST /api/vault/import-sync：导入 E2EE 加密信封同步成功回执。
 * 409 冲突回执不走本契约（ErrorResponse + current/conflictSnapshotId，见路由）。
 */
export const ImportVaultSyncResponse = z.looseObject({
  ok: z.literal(true),
  revision: z.number().int().describe("保存后的新 revision（后端强制 +1）"),
  updatedAt: z.number().int(),
  envelopeVersion: z.number().int().describe("信封版本（v2 = 2），与同步 revision 是两回事"),
});

/** 导入信封 v2 全量 JSON（与 POST 入参 envelope 的 zod 校验同形）。 */
export const ImportVaultEnvelopeSchema = z.looseObject({
  version: z.literal(2),
  cipherTextBase64: z.string(),
  ivHex: z.string(),
  itemCount: z.number().int(),
  updatedAt: z.number().int(),
  dekAlg: z.literal("AES-256-GCM"),
  kdf: z.object({
    name: z.literal("PBKDF2"),
    hash: z.literal("SHA-256"),
    iterations: z.number().int(),
  }),
  wrappedDek: z.object({
    password: z.object({
      saltHex: z.string(),
      ivHex: z.string(),
      cipherTextBase64: z.string(),
    }),
    recovery: z.object({
      saltHex: z.string(),
      ivHex: z.string(),
      cipherTextBase64: z.string(),
    }),
  }),
});

/**
 * GET /api/vault/import-sync：拉取当前导入信封成功回执。
 * 无信封/已墓碑不走本契约（404 + code IMPORT_VAULT_CLEARED，见路由）。
 */
export const ImportVaultSyncGetResponse = z.looseObject({
  ok: z.literal(true),
  envelope: ImportVaultEnvelopeSchema.describe("当前导入信封（EncryptedVaultEnvelope v2 全量 JSON）"),
  revision: z.number().int().describe("同步 revision（后端乐观并发计数，与信封版本是两回事）"),
  envelopeVersion: z.number().int().describe("信封版本（v2 = 2）"),
  updatedAt: z.number().int(),
});

/** 快讯单条结构（W355） */
export const NewsItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  sourceUrl: z.string().nullable(),
  publishedAt: z.number(),
  tags: z.array(z.string()),
  status: z.enum(["pending", "approved", "rejected"]),
  derivedFrom: z.string().nullable(),
  siteIds: z.array(z.string()),
});

export const NewsListResponse = z.object({
  ok: z.literal(true),
  degraded: z.string().nullable(),
  total: z.number().int().nonnegative(),
  items: z.array(NewsItemSchema),
});

export const NewsDetailResponse = z.object({
  ok: z.literal(true),
  item: NewsItemSchema,
});

export const NewsCreateResponse = z.object({
  ok: z.literal(true),
  item: NewsItemSchema,
});

export const NewsReviewResponse = z.object({
  ok: z.literal(true),
  item: NewsItemSchema.nullable(),
  note: z.string().optional(),
});

/**
 * better-auth 会话读取（GET /api/auth-nh/session，DS1204-B9 补绑）：
 * 已登录返回 {session, user}，未登录走 401 错误包络（不在本契约内）。
 * 字段由 better-auth 决定，只钉死前端消费的核心字段，其余 loose 透传。
 */
export const AuthSessionResponse = z.looseObject({
  session: z.looseObject({
    id: z.string(),
    userId: z.string(),
    expiresAt: z.string(),
  }),
  user: z.looseObject({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    emailVerified: z.boolean(),
  }),
});

export const RESPONSE_SCHEMA_BINDINGS: Record<string, ResponseSchemaBinding> = {
  "GET /api/auth-nh/session": { schema: AuthSessionResponse, name: "AuthSessionResponse" },
  "GET /api/health": { schema: HealthResponse, name: "HealthResponse" },
  // 会话治理读取（ADR-0012 P2）：Web 侧网关拿治理字段做管理员判定与防串号
  "GET /api/search": { schema: SearchResponse, name: "SearchResponse" },
  // POST 与 GET 共用同一处理器，必须共用同一份契约，否则两边会各自漂移
  "POST /api/search": { schema: SearchResponse, name: "SearchResponse" },
  // 搜索框热词：/search 空态「大家都在搜」chips 的数据源（只读公开端点）
  "GET /api/search/hotwords": { schema: SearchHotwordsResponse, name: "SearchHotwordsResponse" },
  "GET /api/sites": { schema: SiteListResponse, name: "SiteListResponse" },
  "GET /api/categories": { schema: CategoryListResponse, name: "CategoryListResponse" },
  "GET /api/categories/page": { schema: CategoryPageResponse, name: "CategoryPageResponse" },
  "GET /api/categories/counts": { schema: CategoryCountsResponse, name: "CategoryCountsResponse" },
  "GET /api/tags": { schema: TagListResponse, name: "TagListResponse" },
  "GET /api/rank/trending": { schema: RankTrendingResponse, name: "RankTrendingResponse" },
  "GET /api/rank/new": { schema: RankNewResponse, name: "RankNewResponse" },
  // 场景包落地页取数：列表是索引页数据源、详情是 /scenes/{id} 的数据源
  "GET /api/scenes": { schema: SceneListResponse, name: "SceneListResponse" },
  "GET /api/scenes/{id}": { schema: SceneDetailResponse, name: "SceneDetailResponse" },
  // 场景 P2 增长三件套（main 67fd4f2 新增）：生成/投稿/我的投稿
  "POST /api/scenes/generate": { schema: SceneGenerateResponse, name: "SceneGenerateResponse" },
  "POST /api/scenes/submissions": { schema: SceneSubmissionCreateResponse, name: "SceneSubmissionCreateResponse" },
  "GET /api/scenes/submissions/mine": { schema: SceneSubmissionsMineResponse, name: "SceneSubmissionsMineResponse" },
  // 全网热榜缓存与每日简报：/brief 页与首页简报模块的数据源
  "GET /api/hotlist": { schema: HotlistResponse, name: "HotlistResponse" },
  "GET /api/brief/today": { schema: BriefTodayResponse, name: "BriefTodayResponse" },
  "GET /api/brief/history": { schema: BriefHistoryResponse, name: "BriefHistoryResponse" },
  // 短剧开播日历：/drama 页“开播日历”区块的数据源（快照只读）
  "GET /api/drama/calendar": { schema: DramaCalendarResponse, name: "DramaCalendarResponse" },
  // 短剧真榜单：/drama 页“三榜”区块的数据源（快照只读）
  "GET /api/drama/rankings": { schema: DramaRankingsResponse, name: "DramaRankingsResponse" },
  "GET /api/plugins": { schema: PluginListResponse, name: "PluginListResponse" },
  "GET /api/plugins/installed": { schema: InstalledPluginsResponse, name: "InstalledPluginsResponse" },
  // 单插件安装趋势（D 批）：真实安装记录按天聚合
  "GET /api/plugins/{slug}/trend": { schema: PluginInstallTrendResponse, name: "PluginInstallTrendResponse" },
  "GET /api/plugins/taps": { schema: PluginTapsResponse, name: "PluginTapsResponse" },
  "GET /api/plugins/taps/public": { schema: PublicPluginTapsResponse, name: "PublicPluginTapsResponse" },
  // 单站详情与列表共用同一份站点形状（路由直接返回站点对象，没有外壳）
  "GET /api/sites/{id}": { schema: SitePayload, name: "SitePayload" },
  "GET /api/search-history": { schema: SearchHistoryPageResponse, name: "SearchHistoryPageResponse" },
  "GET /api/me": { schema: MeOverviewResponse, name: "MeOverviewResponse" },
  "GET /api/me/safety": { schema: MeSafetyResponse, name: "MeSafetyResponse" },
  "GET /api/me/drama-check-states": { schema: DramaCheckStatesResponse, name: "DramaCheckStatesResponse" },
  "GET /api/favorites": { schema: FavoritesListResponse, name: "FavoritesListResponse" },
  // 问问我的收藏前置状态：POST /api/ask 是 SSE 流式（见未绑定清单），只绑这个只读端点
  "GET /api/ask/status": { schema: AskStatusResponse, name: "AskStatusResponse" },
  // 跨站对照：2–4 个已收藏站点的六维对照（Batch 4 Phase 1）
  "GET /api/compare": { schema: CompareResponse, name: "CompareResponse" },
  // 对照快照与分享（Batch 4 Phase 2 P2-3/P2-4）：新建 201，上下线/删除 200
  "POST /api/compare/snapshots": {
    schema: ComparisonSnapshotCreateResponse,
    name: "ComparisonSnapshotCreateResponse",
    status: "201",
  },
  "POST /api/compare/snapshots/{id}/publish": {
    schema: ComparisonSharePublishResponse,
    name: "ComparisonSharePublishResponse",
    status: "201",
  },
  "PATCH /api/compare/shares/{slug}": {
    schema: ComparisonShareUpdateResponse,
    name: "ComparisonShareUpdateResponse",
  },
  "DELETE /api/compare/shares/{slug}": { schema: OkResponse, name: "OkResponse" },
  // 站点截图采集（U-5）：上传/失败登记/清除三条写 + 到期清单与统计两条管理读
  "POST /api/admin/sites/{id}/screenshot": { schema: ScreenshotUploadResponse, name: "ScreenshotUploadResponse" },
  "POST /api/admin/sites/{id}/screenshot/failure": { schema: ScreenshotFailureResponse, name: "ScreenshotFailureResponse" },
  "DELETE /api/admin/sites/{id}/screenshot": { schema: OkResponse, name: "OkResponse" },
  "GET /api/admin/screenshots/due": { schema: ScreenshotDueResponse, name: "ScreenshotDueResponse" },
  "GET /api/admin/screenshots/stats": { schema: ScreenshotStatsResponse, name: "ScreenshotStatsResponse" },
  // 站点价格与刷新验证（Batch 4 Phase 2 P2-2/P2-1）：verify 的 202 与 200 同形
  "POST /api/sites/{id}/price": { schema: SitePriceUpsertResponse, name: "SitePriceUpsertResponse" },
  "DELETE /api/sites/{id}/price": { schema: SitePriceDeleteResponse, name: "SitePriceDeleteResponse" },
  "POST /api/sites/{id}/price/scrape": { schema: PriceScrapeResponse, name: "PriceScrapeResponse" },
  "POST /api/sites/{id}/verify": {
    schema: SiteVerifyResponse,
    name: "SiteVerifyResponse",
    status: ["200", "202"],
  },
  // 对照快照/分享的读端（Batch 4 Phase 2 P2-3/P2-4）与验证轮询（P2-1）
  "GET /api/compare/snapshots": {
    schema: ComparisonSnapshotListResponse,
    name: "ComparisonSnapshotListResponse",
  },
  "GET /api/compare/snapshots/{id}/diff": {
    schema: ComparisonSnapshotDiffResponse,
    name: "ComparisonSnapshotDiffResponse",
  },
  "GET /api/compare/shares/{slug}": {
    schema: ComparisonShareReadResponse,
    name: "ComparisonShareReadResponse",
  },
  "GET /api/sites/{id}/verify": {
    schema: SiteVerifyStatusResponse,
    name: "SiteVerifyStatusResponse",
  },
  "GET /api/collections": { schema: CollectionListResponse, name: "CollectionListResponse" },
  "GET /api/collections/{slug}": { schema: CollectionDetailResponse, name: "CollectionDetailResponse" },
  // 通知中心：用户面与管理端共用分页壳（管理端多一个收件人维度，形状一致）
  "GET /api/me/notifications": { schema: NotificationListResponse, name: "NotificationListResponse" },
  "GET /api/admin/notifications": { schema: NotificationListResponse, name: "NotificationListResponse" },
  "GET /api/me/notifications/unread-count": {
    schema: NotificationUnreadCountResponse,
    name: "NotificationUnreadCountResponse",
  },
  "GET /api/admin/ai/prices": { schema: AdminAiPricesResponse, name: "AdminAiPricesResponse" },
  "GET /api/admin/notifications/deliveries": {
    schema: NotificationDeliveryListResponse,
    name: "NotificationDeliveryListResponse",
  },
  "GET /api/categories/{id}/impact": { schema: CategoryImpactResponse, name: "CategoryImpactResponse" },
  "GET /api/categories/{id}": { schema: CategoryPayload, name: "CategoryPayload" },
  "GET /api/categories/by-slug/{slug}": { schema: CategoryPayload, name: "CategoryPayload" },
  "GET /api/tags/resolve": { schema: ResolveTagResponse, name: "ResolveTagResponse" },
  "GET /api/facets": { schema: FacetsResponse, name: "FacetsResponse" },
  "GET /api/sites/{id}/facets": { schema: SiteFacetsResponse, name: "SiteFacetsResponse" },
  // 详情页决策数据：五件套 + 热度信号，null 均为无数据明说
  "GET /api/sites/{id}/decision": { schema: SiteDecisionResponse, name: "SiteDecisionResponse" },
  // 批量卡片信号：首页/分类卡回填，口径与单站 decision 一致
  "POST /api/sites/decision-batch": { schema: SiteDecisionBatchResponse, name: "SiteDecisionBatchResponse" },
  // 详情页相似推荐：与站点列表同形（直接返回站点数组，没有外壳）
  "GET /api/sites/{id}/similar": { schema: SiteListResponse, name: "SiteListResponse" },
  "GET /api/tags/{id}/related": { schema: RelatedTagsResponse, name: "RelatedTagsResponse" },
  "GET /api/plugins/{slug}": { schema: PluginDetailResponse, name: "PluginDetailResponse" },
  // 视频库只读查询：列表/详情共用条目形状，来源字段由服务端如实标注
  "GET /api/videos": { schema: VideoListResponse, name: "VideoListResponse" },
  "GET /api/videos/{id}": { schema: VideoDetailResponse, name: "VideoDetailResponse" },

  /* 写侧：创建返回 201，更新/删除返回 200；收藏创建在幂等命中时回 200 */
  "POST /api/sites": { schema: SitePayload, name: "SitePayload", status: "201" },
  "PATCH /api/sites/{id}": { schema: SitePayload, name: "SitePayload" },
  "POST /api/plugins/{slug}/install": { schema: PluginInstallResponse, name: "PluginInstallResponse" },
  "POST /api/plugins/{slug}/uninstall": { schema: PluginUninstallResponse, name: "PluginUninstallResponse" },
  "DELETE /api/plugins/{slug}/install": { schema: PluginUninstallResponse, name: "PluginUninstallResponse" },
  "POST /api/plugins/{slug}/star": { schema: PluginStarResponse, name: "PluginStarResponse" },
  // 禁用/启用（D 批）：与 install/uninstall 同口径的用户域写面，扁平回执
  "POST /api/plugins/{slug}/disable": { schema: PluginDisableResponse, name: "PluginDisableResponse" },
  "POST /api/plugins/{slug}/enable": { schema: PluginDisableResponse, name: "PluginDisableResponse" },
  // 真实回滚（B-1）：安装回执 + 回滚三元组
  "POST /api/plugins/{slug}/rollback": { schema: PluginRollbackResponse, name: "PluginRollbackResponse" },
  // 作者档案写入（D 批）：{ ok: true, profile }
  "POST /api/plugins/author/profile": { schema: PluginAuthorProfileResponse, name: "PluginAuthorProfileResponse" },
  // 管理员删评价（B-3）：硬删除，review 是删除前的快照
  "DELETE /api/plugins/{slug}/reviews/{id}": { schema: PluginReviewDeleteResponse, name: "PluginReviewDeleteResponse" },
  // 评价「有用」投票切换（P2-3）：一人一票，再点撤回
  "POST /api/plugins/{slug}/reviews/{id}/helpful": { schema: PluginReviewHelpfulResponse, name: "PluginReviewHelpfulResponse" },
  "POST /api/favorites": { schema: FavoriteCreateResponse, name: "FavoriteCreateResponse", status: ["200", "201"] },
  "PATCH /api/favorites/{siteId}": { schema: FavoriteUpdateResponse, name: "FavoriteUpdateResponse" },
  "DELETE /api/favorites/{siteId}": { schema: FavoriteSiteRemovalResponse, name: "FavoriteSiteRemovalResponse" },
  "DELETE /api/favorites": { schema: FavoriteRemovalResponse, name: "FavoriteRemovalResponse" },
  "POST /api/favorites/folders": { schema: FavoriteFolderPayload, name: "FavoriteFolderPayload", status: ["200", "201"] },
  "PATCH /api/favorites/folders/{id}": { schema: FavoriteFolderUpdateResponse, name: "FavoriteFolderUpdateResponse" },
  "DELETE /api/favorites/folders/{id}": { schema: OkResponse, name: "OkResponse" },
  "POST /api/collections": { schema: CollectionPayload, name: "CollectionPayload", status: "201" },
  "PATCH /api/collections/{id}": { schema: CollectionPayload, name: "CollectionPayload" },
  "DELETE /api/collections/{id}": { schema: CollectionDeleteResponse, name: "CollectionDeleteResponse" },
  "POST /api/collections/{id}/items": { schema: CollectionItemMutationResponse, name: "CollectionItemMutationResponse" },
  "PATCH /api/collections/{id}/items/{siteId}": { schema: CollectionItemMutationResponse, name: "CollectionItemMutationResponse" },
  "DELETE /api/collections/{id}/items/{siteId}": { schema: CollectionItemMutationResponse, name: "CollectionItemMutationResponse" },

  /* 站点/回收站写路由 */
  "DELETE /api/sites/{id}": { name: "NoContent", status: "204", noContent: true },
  "POST /api/sites/bulk": { schema: SiteBulkResponse, name: "SiteBulkResponse" },
  "POST /api/sites/batch": { schema: SiteBatchResponse, name: "SiteBatchResponse", status: "201" },
  "POST /api/trash/{id}/restore": { schema: SitePayload, name: "SitePayload" },
  "DELETE /api/trash/{id}": { name: "NoContent", status: "204", noContent: true },

  /* 类目/标签写路由 */
  "POST /api/categories": { schema: CategoryPayload, name: "CategoryPayload", status: "201" },
  "PATCH /api/categories/{id}": { schema: CategoryPayload, name: "CategoryPayload" },
  "POST /api/categories/{id}/move": { schema: CategoryPayload, name: "CategoryPayload" },
  "POST /api/categories/merge": { schema: CategoryMergeResponse, name: "CategoryMergeResponse" },
  "DELETE /api/categories/{id}": { name: "NoContent", status: "204", noContent: true },
  "PATCH /api/tags/{id}": { schema: OkResponse, name: "OkResponse" },
  "DELETE /api/tags/{id}": { schema: TagMutationResponse, name: "TagMutationResponse" },
  "POST /api/tags/merge": { schema: TagMutationResponse, name: "TagMutationResponse" },
  "POST /api/tags/{id}/aliases": { schema: TagMutationResponse, name: "TagMutationResponse" },
  "DELETE /api/tags/{id}/aliases/{alias}": { schema: OkResponse, name: "OkResponse" },
  "PUT /api/sites/{id}/facets": { schema: SiteFacetsResponse, name: "SiteFacetsResponse" },
  "PUT /api/sites/{id}/relations": { schema: RelationsUpdateResponse, name: "RelationsUpdateResponse" },

  /* 类目/标签治理 */
  "POST /api/taxonomy/audit": { schema: TaxonomyAuditResponse, name: "TaxonomyAuditResponse" },
  "POST /api/taxonomy/proposals/{id}/apply": {
    schema: TaxonomyProposalMutationResponse,
    name: "TaxonomyProposalMutationResponse",
  },
  "POST /api/taxonomy/proposals/{id}/dismiss": {
    schema: TaxonomyProposalMutationResponse,
    name: "TaxonomyProposalMutationResponse",
  },
  "POST /api/taxonomy/proposals/batch": { schema: TaxonomyBatchResponse, name: "TaxonomyBatchResponse" },

  /* 任务队列 */
  "POST /api/jobs": { schema: JobEnqueuedResponse, name: "JobEnqueuedResponse", status: "201" },
  "POST /api/jobs/{id}/cancel": { schema: JobCancelResponse, name: "JobCancelResponse" },
  "POST /api/jobs/{id}/retry": { schema: JobRetryResponse, name: "JobRetryResponse" },
  "POST /api/jobs/prune": { schema: JobPruneResponse, name: "JobPruneResponse" },

  /* API 凭据 */
  "GET /api/tokens": { schema: ApiTokenListResponse, name: "ApiTokenListResponse" },
  "POST /api/tokens": { schema: ApiTokenIssueResponse, name: "ApiTokenIssueResponse", status: "201" },
  "PATCH /api/tokens/{id}": { schema: ApiTokenPayload, name: "ApiTokenPayload" },
  "POST /api/tokens/{id}/rotate": { schema: ApiTokenIssueResponse, name: "ApiTokenIssueResponse" },
  "POST /api/tokens/{id}/revoke": { schema: ApiTokenPayload, name: "ApiTokenPayload" },
  "DELETE /api/tokens/{id}": { name: "NoContent", status: "204", noContent: true },

  /* 审核与通知 */
  "POST /api/submissions": { schema: SubmissionCreateResponse, name: "SubmissionCreateResponse", status: "201" },
  "PATCH /api/submissions/{number}": { schema: SubmissionReviewResponse, name: "SubmissionReviewResponse" },
  "GET /api/submissions/feedback": { schema: SubmissionFeedbackResponse, name: "SubmissionFeedbackResponse" },
  /* 站点纠错上报与复核（升级第 10 条） */
  "POST /api/sites/{id}/reports": { schema: SiteReportCreateResponse, name: "SiteReportCreateResponse", status: "201" },
  "GET /api/admin/site-reports": { schema: SiteReportsListResponse, name: "SiteReportsListResponse" },
  "PATCH /api/admin/site-reports/{id}": { schema: SiteReportReviewResponse, name: "SiteReportReviewResponse" },
  "POST /api/admin/notifications/read-all": {
    schema: NotificationReadAllResponse,
    name: "NotificationReadAllResponse",
  },
  "POST /api/me/notifications/read-all": {
    schema: NotificationReadAllResponse,
    name: "NotificationReadAllResponse",
  },
  "POST /api/me/notifications/{id}/read": {
    schema: NotificationReadAllResponse,
    name: "NotificationReadAllResponse",
  },

  /* 插件市场公开写路由 */
  "DELETE /api/plugins/{slug}/star": { schema: PluginStarResponse, name: "PluginStarResponse" },
  "PATCH /api/plugins/{slug}/featured": { schema: PluginFeaturedResponse, name: "PluginFeaturedResponse" },
  "POST /api/shortlinks": { schema: ShortlinkCreateResponse, name: "ShortlinkCreateResponse" },

  /* 运维/存储管理面 */
  "GET /api/admin/maintenance/status": { schema: MaintenanceStatusResponse, name: "MaintenanceStatusResponse" },
  "GET /api/admin/link-health": { schema: LinkHealthOverviewResponse, name: "LinkHealthOverviewResponse" },
  "POST /api/admin/link-health/visibility": { schema: LinkHealthVisibilityResponse, name: "LinkHealthVisibilityResponse" },
  "POST /api/admin/maintenance/checkpoint": { schema: MaintenanceActionResult, name: "MaintenanceActionResult" },
  "POST /api/admin/maintenance/optimize": { schema: MaintenanceActionResult, name: "MaintenanceActionResult" },
  "POST /api/admin/maintenance/vacuum": { schema: MaintenanceActionResult, name: "MaintenanceActionResult" },
  "GET /api/storage/list": { schema: StorageAssetListResponse, name: "StorageAssetListResponse" },
  "PUT /api/storage": { schema: StorageWriteResponse, name: "StorageWriteResponse" },
  "DELETE /api/storage": { schema: StorageDeleteResponse, name: "StorageDeleteResponse" },
  "POST /api/site/asset": { schema: SiteAssetUploadResponse, name: "SiteAssetUploadResponse" },
  "POST /api/admin/audit/scan": { schema: SiteAuditScanResponse, name: "SiteAuditScanResponse" },
  "POST /api/admin/audit/apply": { schema: SiteAuditApplyResponse, name: "SiteAuditApplyResponse" },
  "DELETE /api/admin/client-errors": { schema: OkResponse, name: "OkResponse" },

  /* 用户域写路由（设置/资料/令牌/会话/数据主权） */
  "PATCH /api/me/settings": { schema: MeSettingsResponse, name: "MeSettingsResponse" },
  "PATCH /api/me/profile": { schema: MeProfileUpdateResponse, name: "MeProfileUpdateResponse" },
  "POST /api/me/tokens": { schema: MeTokenCreateResponse, name: "MeTokenCreateResponse" },
  "DELETE /api/me/tokens/{id}": { schema: OkResponse, name: "OkResponse" },
  "DELETE /api/me/sessions/{id}": { schema: OkResponse, name: "OkResponse" },
  "POST /api/me/sessions/check": { schema: MeSessionCheckResponse, name: "MeSessionCheckResponse" },
  "POST /api/me/diagnostics": { schema: MeDiagnosticsResponse, name: "MeDiagnosticsResponse" },
  "POST /api/me/prune": { schema: MePruneResponse, name: "MePruneResponse" },
  "DELETE /api/me": { schema: MeDeleteResponse, name: "MeDeleteResponse" },
  "POST /api/me/merge": { schema: MeMergeResponse, name: "MeMergeResponse" },
  "POST /api/me/favorites/sync": { schema: MeFavoritesSyncResponse, name: "MeFavoritesSyncResponse" },
  /* 收藏回收站：墓碑即回收站（恢复 = add 复活，彻底删除 = 物理删行） */
  "GET /api/me/favorites/trash": { schema: MeFavoriteTrashListResponse, name: "MeFavoriteTrashListResponse" },
  "POST /api/me/favorites/trash/{siteId}/restore": {
    schema: MeFavoriteTrashRestoreResponse,
    name: "MeFavoriteTrashRestoreResponse",
  },
  "POST /api/me/favorites/trash/restore-batch": {
    schema: MeFavoriteTrashRestoreBatchResponse,
    name: "MeFavoriteTrashRestoreBatchResponse",
  },
  "DELETE /api/me/favorites/trash/{siteId}": {
    schema: MeFavoriteTrashPurgeResponse,
    name: "MeFavoriteTrashPurgeResponse",
  },
  "DELETE /api/me/favorites/trash": { schema: MeFavoriteTrashClearResponse, name: "MeFavoriteTrashClearResponse" },
  "POST /api/me/watchlist/sync": { schema: MeWatchlistSyncResponse, name: "MeWatchlistSyncResponse" },
  "POST /api/me/exams/sync": { schema: MeExamsSyncResponse, name: "MeExamsSyncResponse" },
  "GET /api/me/custom-sites": { schema: MeCustomSitesListResponse, name: "MeCustomSitesListResponse" },
  "POST /api/me/custom-sites": { schema: MeCustomSiteItemResponse, name: "MeCustomSiteItemResponse" },
  "PATCH /api/me/custom-sites/{id}": { schema: MeCustomSiteItemResponse, name: "MeCustomSiteItemResponse" },
  "DELETE /api/me/custom-sites/{id}": { schema: MeCustomSiteDeleteResponse, name: "MeCustomSiteDeleteResponse" },
  "POST /api/me/custom-sites/reorder": { schema: MeCustomSitesReorderResponse, name: "MeCustomSitesReorderResponse" },
  "GET /api/me/wanted": { schema: MeWantedSearchesListResponse, name: "MeWantedSearchesListResponse" },
  "POST /api/me/wanted": { schema: MeWantedSearchItemResponse, name: "MeWantedSearchItemResponse" },
  "DELETE /api/me/wanted/{id}": { schema: MeWantedSearchDeleteResponse, name: "MeWantedSearchDeleteResponse" },
  "POST /api/me/import": { schema: MeImportResponse, name: "MeImportResponse" },
  "POST /api/import/health-probe": { schema: ImportHealthProbeResponse, name: "ImportHealthProbeResponse" },
  "DELETE /api/profile": { schema: ProfileResetResponse, name: "ProfileResetResponse" },
  "DELETE /api/profile/signals/{kind}": {
    schema: ProfileSignalClearResponse,
    name: "ProfileSignalClearResponse",
  },
  "DELETE /api/search-history/{id}": { schema: OkResponse, name: "OkResponse" },
  "DELETE /api/search-history": { schema: OkResponse, name: "OkResponse" },
  "POST /api/search-history": { schema: SearchHistoryRecordResponse, name: "SearchHistoryRecordResponse" },
  "POST /api/search-history/batch-delete": {
    schema: SearchHistoryBatchDeleteResponse,
    name: "SearchHistoryBatchDeleteResponse",
  },
  "POST /api/users/sync": { schema: OauthUserSyncResponse, name: "OauthUserSyncResponse" },

  /* 公开遥测写路由：204 无响应体也算「已绑定」 */
  "POST /api/events": { schema: OkResponse, name: "OkResponse" },
  "POST /api/vitals": { name: "NoContent", status: "204", noContent: true },
  "POST /api/errors": { name: "NoContent", status: "204", noContent: true },

  /* 团队空间（名册写回执） */
  "POST /api/workspaces": { schema: WorkspaceCreateResponse, name: "WorkspaceCreateResponse", status: "201" },
  "PATCH /api/workspaces/{id}": { schema: WorkspaceUpdateResponse, name: "WorkspaceUpdateResponse" },
  "DELETE /api/workspaces/{id}": { schema: WorkspaceDeleteResponse, name: "WorkspaceDeleteResponse" },
  "POST /api/workspaces/{id}/members": {
    schema: WorkspaceMembersResponse,
    name: "WorkspaceMembersResponse",
  },
  "DELETE /api/workspaces/{id}/members/{userId}": {
    schema: WorkspaceMembersResponse,
    name: "WorkspaceMembersResponse",
  },
  "POST /api/speculation/rules": { schema: SpeculationRulesResponse, name: "SpeculationRulesResponse" },
  /* 账号生命周期（注册/验证/登录/找回/重置） */
  "POST /api/account/register": { schema: AccountRegisterResponse, name: "AccountRegisterResponse", status: "201" },
  "POST /api/account/verify-email": { schema: OkMessageResponse, name: "OkMessageResponse" },
  "POST /api/account/resend-verification": { schema: OkMessageResponse, name: "OkMessageResponse" },
  "POST /api/account/forgot-password": { schema: OkMessageResponse, name: "OkMessageResponse" },
  "POST /api/account/reset-password": { schema: OkMessageResponse, name: "OkMessageResponse" },
  "POST /api/account/login": { schema: AccountLoginResponse, name: "AccountLoginResponse" },
  // 导入 E2EE 加密信封同步（commit 6 Step 4）：成功回执固定四字段
  "POST /api/vault/import-sync": { schema: ImportVaultSyncResponse, name: "ImportVaultSyncResponse" },
  "GET /api/vault/import-sync": { schema: ImportVaultSyncGetResponse, name: "ImportVaultSyncGetResponse" },
  /* 快讯栏目（W355） */
  "GET /api/news": { schema: NewsListResponse, name: "NewsListResponse" },
  "GET /api/news/{id}": { schema: NewsDetailResponse, name: "NewsDetailResponse" },
  "POST /api/news": { schema: NewsCreateResponse, name: "NewsCreateResponse", status: "201" },
  "POST /api/admin/news/{id}/review": { schema: NewsReviewResponse, name: "NewsReviewResponse" },
};
