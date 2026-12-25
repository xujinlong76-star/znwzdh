/**
 * 数据库 schema —— 双驱动共享。
 *
 * 设计取舍：只使用 SQLite 与 PostgreSQL 都原生支持的列类型
 * （integer / real / text / blob），**不引入任何方言特定类型**。
 * 向量与全文索引由适配器层用虚拟表 / 扩展对象实现，而不是放进主 schema。
 *
 * 这样做的代价是向量列在 schema 里"看不见"，收益是同一份表定义能同时跑两种数据库，
 * 方言差异被收敛到 `driver.ts` 与 `vec.ts` 两个文件里。
 */
import { sqliteTable, text, integer, real, blob, index, uniqueIndex, primaryKey } from "drizzle-orm/sqlite-core";

// 默认时间戳：毫秒 epoch，供各表 created_at / updated_at 默认值用
const now = () => Date.now();

export const categories = sqliteTable("categories", {
  id: text("id").primaryKey(),
  /** 物化路径 "a/b/c"：避免"插入子类时父类可能不存在"的循环外键问题 */
  anchor: text("anchor").notNull(),
  parentId: text("parent_id"),
  title: text("title").notNull(),
  titleEn: text("title_en"),
  /** 类目 URL 标识（/category/{slug}）：可空，历史行由启动回填（见 migrateCategorySlugs） */
  slug: text("slug"),
  description: text("description"),
  icon: text("icon"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  sort: integer("sort").notNull().default(0),
  /** 来源：navsphere（前端快照托管）| api | ai | seed；null 视为前端托管（兼容旧数据） */
  source: text("source"),
  /** SKOS:altLabel - 分类同义词/备选标签 (JSON 字符串数组) */
  altLabels: text("alt_labels").notNull().default("[]"),
  /** SKOS:related - 跨分类概念关联 ID 列表 (JSON 字符串数组) */
  relatedCategories: text("related_categories").notNull().default("[]"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
}, (t) => [
  index("categories_anchor_idx").on(t.anchor),
  index("categories_parent_idx").on(t.parentId),
  index("idx_categories_parent_sort").on(t.parentId, t.sort),
]);

export const sites = sqliteTable("sites", {
  id: text("id").primaryKey(),
  /** 详情 URL 标识（/site/{slug}）：可空，存量行由启动回填（见 migrateSiteSlugs），落库后冻结 */
  slug: text("slug"),
  url: text("url").notNull(),
  title: text("title").notNull(),
  titleEn: text("title_en"),
  description: text("description"),
  descriptionEn: text("description_en"),
  hoverDescription: text("hover_description"),
  seoDescription: text("seo_description"),
  iconKey: text("icon_key"),
  screenshotKey: text("screenshot_key"),
  categoryId: text("category_id").notNull(),
  subCategoryId: text("sub_category_id"),
  /** 逗号分隔的标签，配合 site_tags 视图/join 使用；查询走 tags 表关联 */
  status: text("status").notNull().default("active"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  sort: integer("sort").notNull().default(0),
  weight: real("weight").notNull().default(0),
  featured: integer("featured", { mode: "boolean" }).notNull().default(false),
  source: text("source"),

  /* ---- 行为统计（由 events 聚合写入，供热度排序使用） ---- */
  /** 总点击次数 */
  visitCount: integer("visit_count").notNull().default(0),
  /** 最近一次点击时间 */
  lastVisitedAt: integer("last_visited_at"),
  /** 热度分（recompute_rank 任务重算；浏览排序的第二键） */
  trendScore: real("trend_score").notNull().default(0),
  /** 站点去重键（siteDedupeKey 归一化；入库守卫与部分唯一索引底座，2026-12-02 去重 v4） */
  urlKey: text("url_key").notNull().default(""),

  /* ---- 知名度（方案 A，2026-12-01：版本化数据文件回填，见 popularity-data.json） ---- */
  /** 外部知名度分 0–100（Tranco/Majestic/CrUX 等合成）；0 = 未评估/无公开证据 */
  popularityScore: real("popularity_score").notNull().default(0),
  /** 知名度来源明细（信号与抓取日期）；NULL/空 = 未评估，与「评估过但分低」可区分 */
  popularitySource: text("popularity_source"),
  /** editorial pin：官方入口叶内排 popularity 之前（编辑意图，非知名度结果） */
  popularityPin: integer("popularity_pin", { mode: "boolean" }).notNull().default(false),

  /* ---- 检索线索（写入期预计算，查询期零成本） ---- */
  /** CJK 二元分词后的 FTS 语料 */
  ftsTokens: text("fts_tokens").notNull().default(""),
  /** 全拼，如 qidongjiaoben */
  pinyinFull: text("pinyin_full").notNull().default(""),
  /** 首字母，如 qdjb */
  pinyinInitials: text("pinyin_initials").notNull().default(""),

  /* ---- 健康度 ---- */
  httpStatus: integer("http_status"),
  healthOk: integer("health_ok", { mode: "boolean" }),
  latencyMs: integer("latency_ms"),
  redirectTo: text("redirect_to"),
  healthError: text("health_error"),
  lastCheckedAt: integer("last_checked_at"),
  /**
   * 连续失败计数（03 §3.3，W1 §13 第 2 条 verdict ①：sites 表内嵌列）。
   * 由 updateSiteHealth 与 health 写回 + lastCheckedAt 同一次写入、同一事务
   * 可见；成功或 bot-blocked（未测准）时清零，失败时 +1。升级阈值见 core 的
   * CONSECUTIVE_FAILURES_THRESHOLD（= 2）。旧行默认 0（无历史 = 0 次失败）。
   */
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),

  /* ---- 软删除（回收站）：NULL=正常，非 NULL=删除时刻，可恢复 ---- */
  deletedAt: integer("deleted_at"),

  /* ---- 扩展元数据（4.0 生态微动作、平替雷达、LiveMetrics 与场景工作台 JSON） ---- */
  metadata: text("metadata"),

  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
}, (t) => [
  uniqueIndex("sites_url_uniq_v2").on(t.url),
  // sites_slug_idx 是部分唯一索引（WHERE slug IS NOT NULL，含软删行），
  // 由 migrateSiteSlugs 在回填后创建，不在此声明（drizzle 声明无 DDL 背书会误导）。
  index("sites_category_idx").on(t.categoryId),
  index("idx_sites_cat_status").on(t.categoryId, t.status),
  index("idx_sites_browse_covering").on(t.deletedAt, t.popularityScore, t.sort, t.trendScore, t.id),
  // P0-3（2026-11-27）：category_id OR sub_category_id 的 OR 谓词里，sub_category_id
  // 此前无索引 → 仪表板分类分布与插件占用检查全表扫（117ms/次，随库线性恶化）。
  index("sites_sub_category_idx").on(t.subCategoryId),
  index("sites_status_idx").on(t.status),
  index("sites_pinyin_full_idx").on(t.pinyinFull),
  index("sites_pinyin_initials_idx").on(t.pinyinInitials),
]);

export const tags = sqliteTable("tags", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  group: text("group_name").notNull().default("topic"),
  color: text("color"),
  description: text("description"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [
  // 注意：schema.ts 并非索引的单一事实源 —— driver.ts / migrate.ts 里还有
  // categories_slug_idx、site_tags_unique_idx 等不在此处的索引（已知漂移）。
  // 这里只登记本次新增的 name 约束，不做全量对齐。
  // name 与 slug 同为标签身份：只约束 slug 会出现「slug 唯一但 name 重复」，
  // 使 tag 解析与 addTagAlias 冲突检查出现歧义。
  uniqueIndex("tags_slug_idx").on(t.slug),
  uniqueIndex("tags_name_uniq").on(t.name),
]);

export const tagAliases = sqliteTable("tag_aliases", {
  alias: text("alias").primaryKey(),
  // 无真实 FK（手写 DDL 无 REFERENCES）：删标签的级联由仓储手写清理，
  // 完整性由 purge-completeness-guard.test.ts 钉住。勿在此声明 references
  // cascade —— 声明无 DDL 背书只会给人虚假安全感（2026-12-03 纠偏）。
  tagId: text("tag_id").notNull(),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [
  index("tag_aliases_tag_idx").on(t.tagId),
]);

// 站点关联表大半无真实 FK（手写 DDL 无 REFERENCES sites）：删站级联由
// purgeSite 手写 DELETE 完成，完整性由 purge-completeness-guard.test.ts
// 的 schema 驱动守卫钉住。勿声明 references cascade（2026-12-03 纠偏）。
// 例外（DS-14 纠正）：migrate.ts 建的 submission_reviews（:900）、
// site_reports（:907）、submission_owners（:1103）三表已声明
// REFERENCES sites(id) ON DELETE CASCADE。purgeSite 仍手写删全表，
// 不依赖 FK 开关（双后端一致的唯一路径）。
export const siteTags = sqliteTable("site_tags", {
  siteId: text("site_id").notNull(),
  tagId: text("tag_id").notNull(),
}, (t) => [
  index("site_tags_site_idx").on(t.siteId),
  index("site_tags_tag_idx").on(t.tagId),
]);

export const siteFacets = sqliteTable("site_facets", {
  siteId: text("site_id").notNull(),
  facetKey: text("facet_key").notNull(),
  facetValue: text("facet_value").notNull(),
}, (t) => [
  primaryKey({ columns: [t.siteId, t.facetKey, t.facetValue] }),
  index("site_facets_key_val_idx").on(t.facetKey, t.facetValue),
  index("site_facets_site_idx").on(t.siteId),
]);

export const siteRelations = sqliteTable("site_relations", {
  id: text("id").primaryKey(),
  sourceSiteId: text("source_site_id").notNull(),
  targetSiteId: text("target_site_id"),
  targetTitle: text("target_title").notNull(),
  targetUrl: text("target_url").notNull(),
  relationType: text("relation_type").notNull().default("related"),
  isFreeOrOpenSource: integer("is_free_or_open_source", { mode: "boolean" }).notNull().default(false),
  note: text("note"),
  confidence: real("confidence").notNull().default(1.0),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
}, (t) => [
  index("site_relations_source_idx").on(t.sourceSiteId),
  index("site_relations_target_idx").on(t.targetSiteId),
  index("site_relations_type_idx").on(t.relationType),
]);

export const collections = sqliteTable("collections", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  description: text("description"),
  kind: text("kind").notNull().default("topic"),
  icon: text("icon"),
  sort: integer("sort").notNull().default(0),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
}, (t) => [uniqueIndex("collections_slug_idx").on(t.slug)]);

export const collectionItems = sqliteTable("collection_items", {
  collectionId: text("collection_id").notNull(),
  siteId: text("site_id").notNull(),
  sort: integer("sort").notNull().default(0),
  note: text("note"),
}, (t) => [index("collection_items_col_idx").on(t.collectionId)]);

/**
 * 公开导航页（Batch 3 第 6 项）：用户把一个收藏文件夹发布成的公开只读页。
 * live 引用，不存条目快照；status='unpublished' 即下线。
 */
export const publicPages = sqliteTable("public_pages", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull(),
  ownerIdentity: text("owner_identity").notNull(),
  title: text("title").notNull(),
  description: text("description"),
  folderId: text("folder_id"),
  status: text("status").notNull().default("published"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
}, (t) => [
  uniqueIndex("public_pages_slug_idx").on(t.slug),
  index("public_pages_owner_idx").on(t.ownerIdentity),
]);

/**
 * 对照快照（Batch 4 Phase 2 P2-3）：用户点击“保存快照”那一刻冻结的对照表。
 *
 * 不可变：只 INSERT、不 UPDATE——没有任何接口改写已存行，变化只通过
 * “新快照 vs 旧快照”的逐格 diff 呈现。site_ids 与 snapshot_json 存 JSON
 * 字符串（站点 id 数组 / SiteComparisonItem[] 全表），读时原样解析。
 * owner_identity 存 canonical 身份；注销随删（见 data-inventory.ts）。
 */
export const comparisonSnapshots = sqliteTable("comparison_snapshots", {
  id: text("id").primaryKey(),
  ownerIdentity: text("owner_identity").notNull(),
  siteIds: text("site_ids").notNull(),
  snapshotJson: text("snapshot_json").notNull(),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [
  index("comparison_snapshots_owner_idx").on(t.ownerIdentity, t.createdAt),
]);

/**
 * 对照分享（Batch 4 Phase 2 P2-4）：P2-3 快照的冻结公开副本。
 *
 * 分享的对象是快照的冻结副本，不是实时对照接口、不是 /pub 的 live 文件夹
 * 引用：发布时把白名单字段的格子复制进 published_json，公开读只 serving
 * 这份副本。published_fields 存 JSON 数组（白名单子集）；published_json
 * 存冻结的公开副本（只含白名单格子的展示字段，见 compare-share.ts 的
 * buildPublishedItems）；note / migration 永不可公开，不进白名单。
 * snapshot_id UNIQUE：每快照最多一个有效分享行；下线后重发删旧行建新行，
 * 旧 slug 永不复活。owner_identity 存 canonical 身份；注销随删
 * （见 data-inventory.ts），不进导出包（派生公开态，不是用户原创内容）。
 */
export const comparisonSnapshotShares = sqliteTable("comparison_snapshot_shares", {
  id: text("id").primaryKey(),
  snapshotId: text("snapshot_id").notNull(),
  ownerIdentity: text("owner_identity").notNull(),
  slug: text("slug").notNull(),
  publishedFields: text("published_fields").notNull(),
  publishedJson: text("published_json").notNull(),
  status: text("status").notNull().default("published"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
}, (t) => [
  uniqueIndex("snapshot_shares_snapshot_idx").on(t.snapshotId),
  uniqueIndex("snapshot_shares_slug_idx").on(t.slug),
  index("snapshot_shares_owner_idx").on(t.ownerIdentity),
]);

/**
 * 对照价格数值（Batch 4 Phase 2 P2-2）：每用户每站只留最新一条
 * （UNIQUE (owner_identity, site_id)，upsert 覆盖写；价格历史由快照承担）。
 * 金额存最小货币单位整数（分/美分），杜绝浮点；verified_at 一律服务端写入，
 * 不接受客户端传入。owner_identity 存 canonical 身份；注销随删
 * （见 data-inventory.ts），导出进 sitePrices 字段。
 */
export const sitePrices = sqliteTable("site_prices", {
  id: text("id").primaryKey(),
  ownerIdentity: text("owner_identity").notNull(),
  siteId: text("site_id").notNull(),
  amountMinor: integer("amount_minor").notNull(),
  currency: text("currency").notNull(),
  period: text("period").notNull(),
  freeTierLimit: text("free_tier_limit"),
  sourceType: text("source_type").notNull(),
  sourceUrl: text("source_url"),
  verifiedAt: integer("verified_at").notNull(),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
}, (t) => [
  uniqueIndex("site_prices_owner_site_uidx").on(t.ownerIdentity, t.siteId),
  index("site_prices_owner_site_idx").on(t.ownerIdentity, t.siteId),
]);

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  username: text("username").notNull(),
  passwordHash: text("password_hash").notNull(),
  role: text("role").notNull().default("admin"),
  /** 终端用户资料（管理员账号这两列为空） */
  email: text("email"),
  avatar: text("avatar"),
  /** 身份来源：github（OAuth 登录用户）| local（内置管理员） */
  source: text("source").notNull().default("local"),
  /** 邮箱是否已验证（注册/找回密码流程）：0=未验证，1=已验证 */
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  /** 每次改密/重置自增；登录结果、JWT 与 session 校验共同消费 */
  passwordVersion: integer("password_version").notNull().default(0),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [uniqueIndex("users_username_idx").on(t.username)]);

export const sessions = sqliteTable("sessions", {
  token: text("token").primaryKey(),
  userId: text("user_id").notNull(),
  expiresAt: integer("expires_at").notNull(),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  // 会话治理（T8）：此前 sessions 是全库零读写的死表（纯 JWT 无吊销面）。
  // 激活后：token 存 JWT sid 的 sha256（不落原始 sid），revoked_at 非空即已踢出，
  // user_agent/last_seen_at 支撑设备列表展示。
  userAgent: text("user_agent"),
  revokedAt: integer("revoked_at"),
  lastSeenAt: integer("last_seen_at"),
});

/**
 * 整体吊销标记（P0-2）：用户级吊销兜底。
 *
 * revokeAllSessions 时写一行 revoked_before = now；isSessionRevoked 对
 * 无行会话（T8 前旧会话 / 从未走过 BFF 的会话）查到本记录即视为已吊销
 * （收敛版：误杀极少数从未登记的合法旧会话，改密场景下可接受）。
 */
export const revokedUsers = sqliteTable("revoked_users", {
  userId: text("user_id").primaryKey(),
  revokedBefore: integer("revoked_before").notNull(),
});

/**
 * 认证令牌（邮箱验证 / 密码重置）。
 *
 * 单用途、可消费、带过期：注册/重置流程生成一次性令牌，邮件里带明文链接，
 * 库里只存 sha256——库泄露也无法直接冒用。consumed_at 非空即已使用，
 * 保证「一个令牌只能用一次」。purpose 区分两种用途，避免跨用途复用。
 */
export const authTokens = sqliteTable("auth_tokens", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  purpose: text("purpose").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: integer("expires_at").notNull(),
  consumedAt: integer("consumed_at"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [
  index("auth_tokens_user_purpose_idx").on(t.userId, t.purpose, t.createdAt),
  index("auth_tokens_hash_idx").on(t.tokenHash),
]);

/**
 * 站内通知（T13）：面向终端用户的轻量消息（同步失败、备份超期提醒等）。
 * 只读消费走 /api/me/notifications；运营触发源写这里。read_at 非空即已读。
 */
export const notifications = sqliteTable("notifications", {
  id: text("id").primaryKey(),
  identity: text("identity").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  body: text("body"),
  /** 点击通知跳转的目标链接（站内路径或外链），可空 */
  link: text("link"),
  readAt: integer("read_at"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [index("notifications_identity_created_idx").on(t.identity, t.createdAt)]);

/**
 * 待找（搜索容错纠错 · 出口一）：零结果时用户把查询存下来，投稿审核通过
 * （新站变 active）时匹配命中则站内通知一次。匿名用户不进这张表
 * （前端 localStorage 只存查询串）。
 * 唯一约束 (identity, query)：重复存返回已有行，不建两行。
 */
export const wantedSearches = sqliteTable("wanted_searches", {
  id: text("id").primaryKey(),
  identity: text("identity").notNull(),
  query: text("query").notNull(),
  correctedQuery: text("corrected_query"),
  status: text("status").notNull().default("open"),
  notifiedSiteId: text("notified_site_id"),
  notifiedAt: integer("notified_at"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [
  uniqueIndex("wanted_searches_identity_query_idx").on(t.identity, t.query),
  index("wanted_searches_identity_status_idx").on(t.identity, t.status, t.createdAt),
]);

/** 采集来源注册表：管理台 GET/POST/PATCH/DELETE /api/admin/crawl-sources 的存储底座。 */
export const crawlSources = sqliteTable("crawl_sources", {
  id: text("id").primaryKey(),
  url: text("url").notNull(),
  kind: text("kind").notNull().default("sitemap"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  priority: integer("priority").notNull().default(0),
  intervalMs: integer("interval_ms").notNull().default(3_600_000),
  nextRunAt: integer("next_run_at").notNull(),
  lastRunAt: integer("last_run_at"),
  lastStatus: text("last_status"),
  lastError: text("last_error"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
}, (t) => [
  uniqueIndex("crawl_sources_url_idx").on(t.url),
  index("crawl_sources_enabled_next_idx").on(t.enabled, t.nextRunAt),
]);

/** 匿名身份 -> 登录身份的别名；合并后旧 anonId 仍能解析到 canonical id */
export const identityAliases = sqliteTable("identity_aliases", {
  alias: text("alias").primaryKey(),
  canonical: text("canonical").notNull(),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [index("identity_aliases_canonical_idx").on(t.canonical)]);

/** 合并记录（幂等 + 审计）；同一 source/target 只允许一条 */
export const identityMerges = sqliteTable("identity_merges", {
  id: text("id").primaryKey(),
  source: text("source").notNull(),
  target: text("target").notNull(),
  status: text("status").notNull().default("completed"),
  stats: text("stats"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [uniqueIndex("identity_merges_pair_idx").on(t.source, t.target)]);

export const apiTokens = sqliteTable("api_tokens", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** 只存哈希，永不落明文 */
  tokenHash: text("token_hash").notNull(),
  /** 逗号分隔的 scope：read,write,admin */
  scopes: text("scopes").notNull().default("read"),
  /** 归属用户身份（T20）：非空 = 用户自建个人令牌，用户域以它为身份 */
  ownerIdentity: text("owner_identity"),
  lastUsedAt: integer("last_used_at"),
  expiresAt: integer("expires_at"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  /** 软吊销时间；非空即失效，但记录保留以便审计可追溯 */
  revokedAt: integer("revoked_at"),
  /** 上次轮换时间；轮换不重写 created_at */
  rotatedAt: integer("rotated_at"),
  /** 明文前缀（如 nh_1a2b），仅用于列表区分，不含可还原部分 */
  tokenPrefix: text("token_prefix"),
}, (t) => [uniqueIndex("api_tokens_hash_idx").on(t.tokenHash)]);

export const events = sqliteTable("events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind").notNull(),
  siteId: text("site_id"),
  query: text("query"),
  categoryId: text("category_id"),
  meta: text("meta"),
  /** 行为归属身份（userId / anonId）：独立列供等值过滤（历史行由启动回填） */
  identity: text("identity"),
  /** 幂等事件 ID（客户端生成）：与 event_day 组成去重键，防重复上报 */
  eventId: text("event_id"),
  /** 事件所属日（epoch 天数）：按日聚合与去重窗口用 */
  eventDay: integer("event_day"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [
  index("events_kind_idx").on(t.kind),
  index("events_site_idx").on(t.siteId),
  index("events_created_idx").on(t.createdAt),
  index("events_identity_idx").on(t.identity),
]);

export const healthChecks = sqliteTable("health_checks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  siteId: text("site_id").notNull(),
  checkedAt: integer("checked_at").notNull(),
  ok: integer("ok", { mode: "boolean" }).notNull(),
  httpStatus: integer("http_status"),
  latencyMs: integer("latency_ms"),
  redirectTo: text("redirect_to"),
  error: text("error"),
}, (t) => [index("health_checks_site_idx").on(t.siteId)]);

export const auditLogs = sqliteTable("audit_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  actor: text("actor").notNull(),
  actorKind: text("actor_kind").notNull().default("user"),
  action: text("action").notNull(),
  target: text("target"),
  diff: text("diff"),
  ip: text("ip"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [index("audit_logs_created_idx").on(t.createdAt), index("audit_logs_actor_idx").on(t.actor)]);

export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  payload: text("payload"),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  runToken: text("run_token"),
  /** 下次可认领时刻（退避重试）：null = 立即可认领 */
  nextRunAt: integer("next_run_at"),
  /** 长任务进度（最新值而非事件流）：异步恢复等长任务上报用 */
  progressDone: integer("progress_done").notNull().default(0),
  progressTotal: integer("progress_total").notNull().default(0),
  /** 单次执行耗时（ms）：排查慢 tick 用 */
  durationMs: integer("duration_ms").notNull().default(0),
  /** 业务幂等键（P14-B）：同 (kind, dedupe_key) 至多一条活任务；null = 不去重 */
  dedupeKey: text("dedupe_key"),
  error: text("error"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
}, (t) => [index("jobs_status_idx").on(t.status)]);

/** 幂等键：MCP/API 的写操作去重 */
export const idempotency = sqliteTable("idempotency", {
  key: text("key").primaryKey(),
  response: text("response"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
});

/** embedding 存这里而不是 sites 表：lite 模式用 vec0 虚拟表，standard 模式用 pgvector */
export const embeddings = sqliteTable("embeddings", {
  siteId: text("site_id").primaryKey(),
  model: text("model").notNull(),
  dim: integer("dim").notNull(),
  /** lite 模式的原始向量（Float32Array 的小端字节），vec0 只是它的索引 */
  vector: blob("vector", { mode: "buffer" }),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

/**
 * 插件语义索引的持久层（与 embeddings 同构，键是插件 slug）。
 *
 * 为什么分表而不是把 "plugin:" 前缀塞进 embeddings.site_id：站点与插件的
 * KNN 检索是两组独立结果集，混在一张 vec0 表里会互相挤占 top-N 名额；
 * 分表后两边各自的 rehydrate 计数校验也互不影响（对方多写一行不该触发
 * 本方的全量重建）。
 */
export const pluginEmbeddings = sqliteTable("plugin_embeddings", {
  slug: text("slug").primaryKey(),
  model: text("model").notNull(),
  dim: integer("dim").notNull(),
  vector: blob("vector", { mode: "buffer" }),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

/**
 * 问问我的收藏的收藏向量持久层（P1-1 线A 1b）。
 *
 * 为什么独立落库而不是复用进程内 LRU：问答检索文本含收藏备注/标签，
 * 进程重启后 LRU 全冷，每次提问都要把全部收藏重编码一遍（收藏越多越慢，
 * 且与全站检索共用同一只 LRU 会互相逐出）。落库后按 text_hash 校验复用：
 * 备注/标签/标题/描述没变的条目零编码，变了的只重编码那一条。
 *
 * text_hash 是归一化后检索文本的 sha256——校验键与实际编码输入同口径，
 * 仅空白差异的备注编辑不会误判过期。派生数据：不进导出包（可由收藏
 * 本体重算），注销随用户删除（data-inventory 登记）。
 */
export const favoriteAskEmbeddings = sqliteTable("favorite_ask_embeddings", {
  userId: text("user_id").notNull(),
  siteId: text("site_id").notNull(),
  model: text("model").notNull(),
  dim: integer("dim").notNull(),
  vector: blob("vector", { mode: "buffer" }),
  textHash: text("text_hash").notNull(),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
}, (t) => [
  primaryKey({ columns: [t.userId, t.siteId] }),
  index("favorite_ask_embeddings_user_idx").on(t.userId),
]);

/**
 * 站点 AI 透视（`GET /api/sites/:id/radar`）的结果表。
 *
 * 一次透视要打一次大模型，实测 44–60 秒，而结论只取决于站点的标题/网址/描述
 * ——每次打开速览弹窗都重算既慢又贵。与 embeddings 同构：一站点一行，
 * 存 model 是为了换模型后旧结果自动失效（而不是永不过期地供着旧文案）。
 */
export const siteRadar = sqliteTable("site_radar", {
  siteId: text("site_id").primaryKey(),
  payload: text("payload").notNull(),
  model: text("model").notNull(),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

/* ------------------------------------------------------------------ *
 * 终端用户：收藏夹 / 收藏夹文件夹 / 个性化画像 / 搜索历史
 * ------------------------------------------------------------------ */

/** 用户收藏。匿名用户先用 localStorage，登录后合并至此 */
export const favorites = sqliteTable("favorites", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  siteId: text("site_id").notNull(),
  folderId: text("folder_id"),
  note: text("note"),
  /** 标签（T22）：JSON 字符串数组；null = 未打标签。契约见 repository/favorites.ts normalizeFavoriteTags */
  tags: text("tags"),
  /**
   * Quicklinks 快捷前缀（归一后：小写、不含 `!`）；与 templateUrl 成对，
   * 同有或同无。契约见 @navhub/core validateQuicklinkPair。
   */
  quickPrefix: text("quick_prefix"),
  /** Quicklinks 模板 URL（含恰好一个 `{q}`）；与 quickPrefix 成对 */
  templateUrl: text("template_url"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
  /**
   * 软删墓碑（与 migrate.ts:113 的 alter 表对齐；drizzle 定义此前漏了它，
   * SQL 侧可用、类型侧不可见）。非空 = 已删除，回收站即墓碑列表；
   * 恢复 = add 复活（清 deleted_at），彻底删除 = 物理 DELETE 行。
   */
  deletedAt: integer("deleted_at"),
}, (t) => [
  uniqueIndex("favorites_user_site_idx").on(t.userId, t.siteId),
  index("favorites_user_idx").on(t.userId),
]);

/** 收藏夹文件夹 */
export const favoriteFolders = sqliteTable("favorite_folders", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  name: text("name").notNull(),
  sort: integer("sort").notNull().default(0),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [index("favorite_folders_user_idx").on(t.userId)]);

/**
 * 个性化画像：由 events 聚合而来，供 /api/search 注入 personalize 信号。
 * 刻意做成「宽表 + JSON 文本列」而不是规范化的偏好表——读取路径每次搜索都要用，
 * 聚合是批量的，读写频率极度不对称。
 */
export const userProfiles = sqliteTable("user_profiles", {
  userId: text("user_id").primaryKey(),
  /** JSON: string[]  时间衰减加权后的 top 分类 id */
  topCategories: text("top_categories").notNull().default("[]"),
  /** JSON: string[]  top 标签 slug */
  topTags: text("top_tags").notNull().default("[]"),
  /** JSON: string[]  最近点击站点 id（保序） */
  visitedSiteIds: text("visited_site_ids").notNull().default("[]"),
  /** JSON: string[]  收藏站点 id */
  favoriteSiteIds: text("favorite_site_ids").notNull().default("[]"),
  searchCount: integer("search_count").notNull().default(0),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

/** 搜索历史：匿名存 anonId（localStorage 生成），登录后按 userId 归一。
 *  id 用自增整数而不是 uuid：这是 append-only 日志，自增主键同时解决
 *  「同毫秒多条记录的稳定排序」问题（与 events / audit_logs 一致）。 */
export const searchHistory = sqliteTable("search_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: text("user_id").notNull(),
  query: text("query").notNull(),
  resultCount: integer("result_count").notNull().default(0),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [
  index("search_history_user_idx").on(t.userId),
  index("search_history_created_idx").on(t.createdAt),
]);

/**
 * 用户端侧加密金库云端同步表（E2EE 零知识持久化）。
 * 服务端仅存密文 payload，无主密钥无法解密。
 */
export const userVaultSync = sqliteTable("user_vault_sync", {
  userId: text("user_id").primaryKey(),
  payload: text("payload").notNull(),
  version: integer("version").notNull().default(1),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

/**
 * 导入 E2EE 加密信封同步表（commit 6 Step 4）。
 *
 * 与 user_vault_sync 严格分离：DIY 配置已占用 user_vault_sync 的单行槽位，
 * 导入信封（EncryptedVaultEnvelope v2 全量 JSON）另起一张表，避免互相覆盖。
 * 服务端仅存密文 envelope，无主密钥无法解密；AAD 域隔离沿用信封自带
 * `navhub:e2ee:v{version}:{purpose}`，服务端不自造 AAD。
 *
 * revision 为乐观并发版本号：保存时后端强制 +1，客户端带 expectedRevision
 * 才能覆盖；deletedAt 为删除墓碑（软删）：删后 30 天内保留墓碑供同步裁决，
 * 过期由 purgeImportVaultTombstones 硬删。
 */
export const userImportVaultSync = sqliteTable("user_import_vault_sync", {
  userId: text("user_id").primaryKey(),
  /** EncryptedVaultEnvelope v2 全量 JSON（密文） */
  envelope: text("envelope").notNull(),
  /** 信封版本（v2 = 2），与同步 revision 是两回事 */
  envelopeVersion: integer("envelope_version").notNull().default(2),
  /** 乐观并发版本号：首次保存为 1，每次成功保存 +1 */
  revision: integer("revision").notNull().default(1),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
  /** 删除墓碑：非空 = 已删，30 天 TTL 后硬删 */
  deletedAt: integer("deleted_at"),
});

/**
 * 导入同步冲突快照表（commit 6 Step 4）。
 *
 * 版本冲突返回 409 之前，服务端把现行信封写一份快照存这里，供客户端
 * 合并/恢复；只存密文 envelope，不存明文。冲突罕见，insert-only，不自动清理。
 */
export const userImportVaultConflictSnapshots = sqliteTable("user_import_vault_conflict_snapshots", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  /** 冲突发生时服务端的现行信封（密文 JSON） */
  envelope: text("envelope").notNull(),
  /** 快照对应的服务端 revision */
  revision: integer("revision").notNull(),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [index("import_vault_conflict_user_idx").on(t.userId, t.createdAt)]);

/**
 * 同步成功/失败水位（第 15 项：数据安全可见补完）。
 *
 * 失败此前只有审计 + 通知，成功只有进程内计数（重启清零），所以服务端
 * 无法诚实地说「同步正常」——只能说「最近没失败过」。这张表只记时间戳
 * 与有限枚举错误码，绝不记用户内容（ops / 标题 / 异常原文都不落库）。
 * 主键 (identity, domain)，domain 取 favorites | watchlist。
 */
export const userSyncState = sqliteTable(
  "user_sync_state",
  {
    identity: text("identity").notNull(),
    domain: text("domain").notNull(),
    lastSuccessAt: integer("last_success_at"),
    lastFailureAt: integer("last_failure_at"),
    lastErrorCode: text("last_error_code"),
    updatedAt: integer("updated_at").notNull().$defaultFn(now),
  },
  (t) => [primaryKey({ columns: [t.identity, t.domain] })],
);

/**
 * 工作区明文存储（独立于 E2EE 金库，见 repository/workspace-blobs.ts）。
 *
 * 键沿用旧版格式（`workspaces:<identity>` / `ws_members:<identity>:<wsId>`），
 * 表由 migrate.ts 的幂等 DDL 创建；这里补 Drizzle 声明保持 schema 单一事实源。
 */
export const userWorkspaceBlobs = sqliteTable("user_workspace_blobs", {
  userId: text("user_id").primaryKey(),
  payload: text("payload").notNull(),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

/**
 * 系统全局状态表：用于存储模型检查点（LinUCB 等）与自动化任务调度运行水位。
 */
export const systemStates = sqliteTable("system_states", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

/**
 * 用户级 LLM 模型配置（个人设置中心）。
 *
 * 身份口径与收藏/画像一致：anon-xxx / userId / token:<id>。
 * provider 存 JSON（密钥字段为加密信封），避免为每个参数加列；
 * 单条记录可随身份注销/画像重置一并删除。
 */
export const userLlmConfigs = sqliteTable("user_llm_configs", {
  identity: text("identity").primaryKey(),
  provider: text("provider").notNull(),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

/**
 * 用户中心设置（画像开关等）。
 *
 * favoriteSignalCutoff：用户清掉「收藏信号」的时间点，早于它的收藏不再参与
 * 画像的 favoriteSiteIds；收藏本身保留（那是用户数据，不是被推断的偏好）。
 */
export const userSettings = sqliteTable("user_settings", {
  identity: text("identity").primaryKey(),
  personalizationEnabled: integer("personalization_enabled", { mode: "boolean" }).notNull().default(true),
  favoriteSignalCutoff: integer("favorite_signal_cutoff").notNull().default(0),
  preferencesJson: text("preferences_json").notNull().default("{}"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

/**
 * 分类与标签治理提案表（Taxonomy Proposals）
 * 存储 AI / 启发式规则生成的待审提案（分类契合迁移、冗余标签合并、零结果缺口等）
 */
export const taxonomyProposals = sqliteTable("taxonomy_proposals", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  targetId: text("target_id").notNull(),
  targetTitle: text("target_title"),
  currentValue: text("current_value"),
  suggestedValue: text("suggested_value").notNull(),
  confidence: real("confidence").notNull().default(0.8),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("pending"),
  meta: text("meta"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  appliedAt: integer("applied_at"),
}, (t) => [
  index("taxonomy_proposals_status_idx").on(t.status),
  index("taxonomy_proposals_kind_idx").on(t.kind),
  index("taxonomy_proposals_target_idx").on(t.targetId),
]);

/**
 * 插件市场：插件注册表（社区广场）。
 * manifest 存「已校验清洗后」的完整清单 JSON；计数列在写路径维护（与活跃状态挂钩，不做读时聚合）。
 */
export const plugins = sqliteTable("plugins", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull(),
  kind: text("kind").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  icon: text("icon"),
  tags: text("tags").notNull().default("[]"),
  author: text("author"),
  authorKind: text("author_kind"),
  /** 作者归属（内部标识；仅归属校验使用，不对外返回） */
  ownerIdentity: text("owner_identity"),
  /** 作者公开页 key（ownerIdentity 的不可逆哈希；可安全出现在 URL） */
  ownerKey: text("owner_key"),
  license: text("license"),
  homepage: text("homepage"),
  version: text("version").notNull(),
  manifest: text("manifest").notNull(),
  status: text("status").notNull().default("pending"),
  reviewNote: text("review_note"),
  reviewedAt: integer("reviewed_at"),
  /** 作者提交新版本时填写的变更说明；审核通过后写入版本历史并清空 */
  pendingChangelog: text("pending_changelog"),
  /** 双轨制 (Shadow Release)：在售版本继续服务，新版本在待审中暂存 */
  pendingVersion: text("pending_version"),
  pendingManifest: text("pending_manifest"),
  /** 驳回快照（B6 撤销驳回）：reject 时把被驳回的版本/状态原样存下，
   * undo 时据此恢复；无待撤销驳回时全为 NULL。rejectedManifest 只存
   * 内部快照，永不进公共序列化（publicPlugin 剥离）。 */
  rejectedVersion: text("rejected_version"),
  rejectedManifest: text("rejected_manifest"),
  rejectedChangelog: text("rejected_changelog"),
  rejectedPrevStatus: text("rejected_prev_status"),
  rejectedAt: integer("rejected_at"),
  rejectedNote: text("rejected_note"),
  /** 认证作者标记（仅管理员或受信任发布者可赋权） */
  authorVerified: integer("author_verified", { mode: "boolean" }).notNull().default(false),
  /** 衍生自哪个插件（Remix 来源） */
  forkedFromSlug: text("forked_from_slug"),
  /** 被衍生创作（Remix）次数统计 */
  remixCount: integer("remix_count").notNull().default(0),
  source: text("source").notNull().default("user"),
  installCount: integer("install_count").notNull().default(0),
  starCount: integer("star_count").notNull().default(0),
  reportCount: integer("report_count").notNull().default(0),
  /** 编辑精选（仅 published 生效；排序用 featuredRank 降序） */
  featured: integer("featured", { mode: "boolean" }).notNull().default(false),
  featuredRank: integer("featured_rank").notNull().default(0),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
  publishedAt: integer("published_at"),
}, (t) => [
  uniqueIndex("plugins_slug_idx").on(t.slug),
  index("plugins_status_idx").on(t.status),
  index("plugins_kind_idx").on(t.kind),
  index("plugins_owner_key_idx").on(t.ownerKey),
  index("plugins_featured_idx").on(t.featured),
]);

/** 插件安装记录（复合主键；removed_at 非空 = 已卸载，重装复活同一行） */
export const pluginInstalls = sqliteTable("plugin_installs", {
  pluginId: text("plugin_id").notNull(),
  identity: text("identity").notNull(),
  version: text("version").notNull(),
  meta: text("meta"),
  installedAt: integer("installed_at").notNull(),
  removedAt: integer("removed_at"),
  /** 禁用时刻：非空 = 已禁用（与卸载 removed_at 区分，禁用可恢复） */
  disabledAt: integer("disabled_at"),
}, (t) => [
  primaryKey({ columns: [t.pluginId, t.identity] }),
  index("plugin_installs_plugin_idx").on(t.pluginId),
]);

/** 插件星标（复合主键，天然幂等） */
export const pluginStars = sqliteTable("plugin_stars", {
  pluginId: text("plugin_id").notNull(),
  identity: text("identity").notNull(),
  createdAt: integer("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.pluginId, t.identity] }),
]);

/** 插件举报记录（复合主键去重，杜绝女巫单人秒刷下架） */
export const pluginReports = sqliteTable("plugin_reports", {
  pluginId: text("plugin_id").notNull(),
  identity: text("identity").notNull(),
  ip: text("ip"),
  reason: text("reason").notNull().default(""),
  createdAt: integer("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.pluginId, t.identity] }),
  index("plugin_reports_plugin_idx").on(t.pluginId),
]);

/**
 * 插件版本快照（审核通过时落一条；同版本唯一）。
 * 表由 migrate.ts / driver.ts 的幂等 DDL 创建，这里补 Drizzle 声明保持 schema 单一事实源。
 */
export const pluginVersions = sqliteTable("plugin_versions", {
  id: text("id").primaryKey(),
  pluginId: text("plugin_id").notNull(),
  version: text("version").notNull(),
  manifest: text("manifest").notNull(),
  changelog: text("changelog"),
  checksum: text("checksum").notNull(),
  publishedAt: integer("published_at").notNull(),
  createdAt: integer("created_at").notNull(),
}, (t) => [
  uniqueIndex("plugin_versions_plugin_version_idx").on(t.pluginId, t.version),
  index("plugin_versions_plugin_idx").on(t.pluginId),
]);

/** 插件真实评价（仅活跃安装用户可写；status=hidden 由管理台治理） */
export const pluginReviews = sqliteTable("plugin_reviews", {
  id: text("id").primaryKey(),
  pluginId: text("plugin_id").notNull(),
  identity: text("identity").notNull(),
  rating: integer("rating").notNull(),
  title: text("title"),
  content: text("content"),
  installedVersion: text("installed_version").notNull(),
  status: text("status").notNull().default("visible"),
  reportCount: integer("report_count").notNull().default(0),
  moderationNote: text("moderation_note"),
  moderatedAt: integer("moderated_at"),
  moderatedBy: text("moderated_by"),
  authorReply: text("author_reply"),
  authorRepliedAt: integer("author_replied_at"),
  /** 被投「有用」的累计次数：与 plugin_review_helpful_votes 的行数同步维护（投票/撤回时 ±1） */
  helpfulCount: integer("helpful_count").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, (t) => [
  uniqueIndex("plugin_reviews_plugin_identity_idx").on(t.pluginId, t.identity),
  index("plugin_reviews_plugin_idx").on(t.pluginId),
  index("plugin_reviews_status_idx").on(t.status),
]);

/** 评价「有用」投票（P2-3）：一人一票，可撤回；主键去重，计数落在 plugin_reviews.helpful_count */
export const pluginReviewHelpfulVotes = sqliteTable("plugin_review_helpful_votes", {
  reviewId: text("review_id").notNull(),
  identity: text("identity").notNull(),
  createdAt: integer("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.reviewId, t.identity] }),
  index("plugin_review_helpful_votes_review_idx").on(t.reviewId),
]);

/** 分享短链（只允许内部 /marketplace/ 目标，防开放重定向） */
export const shortLinks = sqliteTable("short_links", {
  code: text("code").primaryKey(),
  target: text("target").notNull(),
  pluginSlug: text("plugin_slug"),
  clicks: integer("clicks").notNull().default(0),
  createdAt: integer("created_at").notNull(),
});

/** 站点离线快照存档（Local-First SingleFile 归档） */
export const siteArchives = sqliteTable("site_archives", {
  id: text("id").primaryKey(),
  siteId: text("site_id").notNull(),
  title: text("title").notNull(),
  url: text("url").notNull(),
  excerpt: text("excerpt"),
  readTimeMinutes: integer("read_time_minutes").notNull().default(1),
  htmlContent: text("html_content").notNull(),
  byteSize: integer("byte_size").notNull().default(0),
  tags: text("tags").notNull().default("[]"),
  capturedAt: integer("captured_at").notNull().$defaultFn(now),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [
  index("site_archives_site_id_idx").on(t.siteId),
  index("site_archives_captured_at_idx").on(t.capturedAt),
]);

/** 大模型用量统计（AI Observability 事实源） */
export const llmUsage = sqliteTable("llm_usage", {
  id: text("id").primaryKey(),
  scenario: text("scenario").notNull(),
  source: text("source").notNull(),
  model: text("model").notNull(),
  identity: text("identity"),
  promptTokens: integer("prompt_tokens").notNull().default(0),
  completionTokens: integer("completion_tokens").notNull().default(0),
  latencyMs: integer("latency_ms").notNull().default(0),
  ok: integer("ok", { mode: "boolean" }).notNull().default(true),
  errorCode: text("error_code"),
  thinking: integer("thinking", { mode: "boolean" }).notNull().default(false),
  /**
   * 调用时按单价簿折算的花费（元）。NULL = 该次调用没有可用单价或没有
   * token 读数——「不知道」不能写成 0，否则大盘的合计会把未知当免费。
   */
  costRmb: real("cost_rmb"),
  /** 调用当时的输入/输出单价快照（¥/1K tokens）：改价后历史成本不重算 */
  promptPricePer1k: real("prompt_price_per_1k"),
  completionPricePer1k: real("completion_price_per_1k"),
  /** 快照来源：book（分模型单价簿）/ legacy（单一价兼容档） */
  priceSource: text("price_source"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [
  index("llm_usage_time_idx").on(t.createdAt),
  index("llm_usage_scenario_idx").on(t.scenario, t.createdAt),
  index("llm_usage_source_idx").on(t.source, t.createdAt),
]);

/**
 * 分模型单价簿（¥/1K tokens，输入与输出分开报价）。
 *
 * 为什么不是单个全局单价：多模型/备用池下 input 与 output 价格不同，
 * 一个全局单价折算出来的 ¥ 数是假账。写入 llm_usage 时快照到行上。
 */
export const llmModelPrices = sqliteTable("llm_model_prices", {
  model: text("model").primaryKey(),
  promptPer1kRmb: real("prompt_per_1k_rmb").notNull(),
  completionPer1kRmb: real("completion_per_1k_rmb").notNull(),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

/**
 * LLM 配额预留（P0-3）：一次「承诺要花但还没落账」的额度。
 *
 * 结算即删，真实用量以 llm_usage 为账；未结算的行靠 expiresAt 自动回收。
 * source 用文本而不是布尔：与 llm_usage.source 同口径（'user' 不占系统档），
 * 且避开 PG BOOLEAN / SQLite 0-1 的比较写法差异。
 */
export const llmQuotaReservations = sqliteTable("llm_quota_reservations", {
  id: text("id").primaryKey(),
  identity: text("identity"),
  source: text("source").notNull().default("system"),
  reservedCalls: integer("reserved_calls").notNull().default(1),
  reservedTokens: integer("reserved_tokens").notNull().default(0),
  expiresAt: integer("expires_at").notNull(),
  createdAt: integer("created_at").notNull().$defaultFn(now),
}, (t) => [
  index("llm_quota_res_expiry_idx").on(t.expiresAt),
  index("llm_quota_res_identity_idx").on(t.identity, t.expiresAt),
  index("llm_quota_res_source_idx").on(t.source, t.expiresAt),
]);

/**
 * 导航数据版本号（P1-1）：**恒为 id=1 的单行表**。
 *
 * 它不是业务实体，而是「库里的导航数据变过没有」的廉价判据：
 * 快照缓存用它替代每次热读都要跑的 COUNT/MAX 指纹，多实例因此能立刻看到
 * 另一个实例的写入，而不是等一个 TTL。递增由 `migrateSiteIndexes` 里建的
 * 触发器负责，所以写侧（仓储、后台任务、运维脚本）都不必记得「顺手 +1」。
 */
export const dataVersion = sqliteTable("data_version", {
  id: integer("id").primaryKey(),
  version: integer("version").notNull().default(0),
});

/**
 * better-auth 1.7.29 核心四表（ADR-0012 P2）。
 *
 * 用复数/单数区分两套会话栈：本组四表是单数 user/session/account/verification，
 * 与上面的 users/sessions（next-auth JWT 栈）并存、互不干扰。字段与 driver.ts 的
 * DDL 及 migrate.ts 的 migrateBetterAuthTables 一一对应；供 apps 侧
 * drizzleAdapter({ schema: { user, session, account, verification }, provider: 'sqlite' })
 * 直接接线，避免 apps 再写一份漂移的 schema。
 *
 * 时间列用 integer('...', { mode: 'timestamp_ms' })：better-auth 官方生成器对
 * SQLite 的 date 字段就是该映射，读写走 Date 对象、库里存 epoch ms。
 */
export const baUser = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  /** P2 段二补列：改密后旧会话失效锚点（搬迁时从复数 users.password_version 带过来） */
  passwordVersion: integer("password_version").notNull().default(0),
});
export const baSession = sqliteTable("session", {
  id: text("id").primaryKey(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => baUser.id, { onDelete: "cascade" }),
  /** P2 段二补列：设备吊销锚点（原 JWT 的 sid）与签发时刻（与 revoked_before 比对） */
  sid: text("sid"),
  issuedAt: integer("issued_at", { mode: "timestamp_ms" }),
}, (t) => [index("ba_session_user_id_idx").on(t.userId)]);
export const baAccount = sqliteTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => baUser.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
  refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
  scope: text("scope"),
  password: text("password"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
}, (t) => [index("ba_account_user_id_idx").on(t.userId)]);
export const baVerification = sqliteTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
}, (t) => [index("ba_verification_identifier_idx").on(t.identifier)]);

/** better-auth drizzleAdapter 直接消费的 schema 子集（键名必须是官方模型名单数） */
export const betterAuthSchema = {
  user: baUser,
  session: baSession,
  account: baAccount,
  verification: baVerification,
};

export const schema = {
  categories, sites, tags, tagAliases, siteTags, siteFacets, siteRelations, collections, collectionItems,
  users, sessions, revokedUsers, authTokens, notifications, wantedSearches, apiTokens, events, healthChecks, auditLogs, jobs, idempotency, embeddings, pluginEmbeddings, siteRadar,
  favorites, favoriteFolders, userProfiles, searchHistory, userVaultSync, userSyncState, userWorkspaceBlobs, systemStates, taxonomyProposals,
  plugins, pluginInstalls, pluginStars, pluginReports, pluginVersions, pluginReviews, shortLinks, siteArchives, llmUsage,
  llmModelPrices, llmQuotaReservations, dataVersion,
  // 用户域补齐（N11）：此前这四张表没有进入导出，drizzle 工具链拿不到它们，
  // 「schema 是单一事实源」名不副实——迁移脚本与 DDL 各写一份，drift 无从校验。
  identityAliases, identityMerges, userLlmConfigs, userSettings,
  comparisonSnapshots, sitePrices, comparisonSnapshotShares,
  // better-auth 核心四表（导出别名 ba*；键名保持官方单数模型名，避免与复数 users/sessions 冲突）
  baUser, baSession, baAccount, baVerification,
};
