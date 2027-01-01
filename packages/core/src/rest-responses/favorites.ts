import { z } from "zod";
import { SitePayload } from "./site.ts";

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
  // Quicklinks 对：成对出现（同有或同 null）；旧服务端不带这两个键
  quickPrefix: z.string().nullable().optional(),
  templateUrl: z.string().nullable().optional(),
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

/** 收藏夹的公开导航页：严格对应 publicView，仓储的 ownerIdentity 不得出现在回执里。 */
export const PublicPagePayload = z.strictObject({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  folderId: z.string().nullable(),
  status: z.enum(["published", "unpublished"]),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const PublicPageCreateResponse = z.strictObject({
  page: PublicPagePayload,
  url: z.string().startsWith("/pub/"),
});

export const PublicPageUpdateResponse = z.strictObject({ page: PublicPagePayload });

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
