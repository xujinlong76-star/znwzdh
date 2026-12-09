/**
 * 用户数据清单（Data Inventory）。
 *
 * 解决的问题：导出与注销此前是两份**手写 SQL 清单**，新增一张用户表时
 * 很容易只改其中一处，或者两处都忘。历史事故已经发生过两次：
 *   - CRDT 编辑日志（`crdt:<id>`）既不在导出包里、也不在注销删除清单里；
 *   - 工作区明文迁出后，vault 里的历史残留没有被清。
 *
 * 现在把「哪些表属于某个用户、以哪一列归属、注销时怎么处理」集中到这张表：
 *   - `delete`     ：按 owner 列精确删除（通用路径，由 deleteUserData 循环执行）
 *   - `nullify`    ：保留聚合价值，抹掉身份（llm_usage）
 *   - `key-prefix` ：以 `前缀 + identity` 存储的 KV 行（vault / workspace）
 *   - `custom`     ：有额外副作用（计数器、别名双列、users 行），单独实现
 *
 * 守护测试（packages/store/test/data-inventory.test.ts）会遍历真实库的
 * `sqlite_master`：任何带用户归属列、却既没登记也没豁免的表，测试直接红。
 * 这样「新增用户表」不再依赖人记得改注销逻辑。
 */

export type UserDataDisposition = "delete" | "nullify" | "key-prefix" | "custom" | "retain";

export interface UserDataDomain {
  /** 稳定标识，同时用作 UserDataDeletionCounts 的键（没有对应计数时为空） */
  id: string;
  table: string;
  /** 归属列；custom 域可能有多列（如 identity_aliases 的 alias/canonical） */
  ownerColumns: readonly string[];
  disposition: UserDataDisposition;
  /** 导出包里的字段名；为空表示该域不导出（密文/机器数据） */
  exportField?: string;
  /** 为什么这样处理——留给下一个改这张表的人 */
  note: string;
}

export const USER_DATA_DOMAINS: readonly UserDataDomain[] = [
  {
    id: "favorites",
    table: "favorites",
    ownerColumns: ["user_id"],
    disposition: "delete",
    exportField: "favorites",
    note: "收藏条目；同时被 purgeSite 按 site_id 清理",
  },
  {
    id: "favoriteFolders",
    table: "favorite_folders",
    ownerColumns: ["user_id"],
    disposition: "delete",
    exportField: "favoriteFolders",
    note: "收藏夹",
  },
  {
    id: "publicPages",
    table: "public_pages",
    ownerColumns: ["owner_identity"],
    disposition: "delete",
    note: "公开导航页（Batch 3 第 6 项）：用户把收藏文件夹发布成的公开页；注销必须删净，下线后的公开链接随之失效",
  },
  {
    id: "comparisonSnapshots",
    table: "comparison_snapshots",
    ownerColumns: ["owner_identity"],
    disposition: "delete",
    exportField: "comparisonSnapshots",
    note: "对照快照（Batch 4 Phase 2 P2-3）：冻结的对照表（站点 id + 7 维格子全表）；注销必须删净",
  },
  {
    id: "comparisonSnapshotShares",
    table: "comparison_snapshot_shares",
    ownerColumns: ["owner_identity"],
    disposition: "delete",
    note: "对照分享（P2-4）：快照的公开副本；注销必须删净，下线/删除后 slug 失效",
  },
  {
    id: "sitePrices",
    table: "site_prices",
    ownerColumns: ["owner_identity"],
    disposition: "delete",
    exportField: "sitePrices",
    note: "对照价格数值（P2-2）：用户手工填写或官方页抓取的价格记录；注销必须删净",
  },
  {
    id: "customSites",
    table: "user_custom_sites",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "用户自定义站点（用户在用户中心自加的网址）；本期不进导出包，注销必须删净",
  },
  {
    id: "wantedSearches",
    table: "wanted_searches",
    ownerColumns: ["identity"],
    disposition: "delete",
    note: "待找（零结果存为待找的查询词）；本期不进导出包，注销必须删净",
  },
  {
    id: "userSyncState",
    table: "user_sync_state",
    ownerColumns: ["identity"],
    disposition: "delete",
    note: "同步成功/失败水位（第 15 项）：只记时间戳与有限枚举错误码，不记内容；注销必须删净",
  },
  {
    id: "watchEntries",
    table: "watch_entries",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "追剧清单条目（剧名/进度/节奏标注都是用户自记内容）；本期不进导出包（导出/导入另行排期），注销必须删净",
  },
  {
    id: "examFollows",
    table: "exam_follows",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "考试关注（U-379：关注的考试 + 已勾选的考前节点，与追剧清单同款云同步）；本期不进导出包，注销必须删净",
  },
  {
    id: "dramaCheckStates",
    table: "drama_check_states",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "短剧新集检查状态（服务端按关注剧目记的上次集数与检查时间）；注销必须删除",
  },
  {
    id: "searchHistory",
    table: "search_history",
    ownerColumns: ["user_id"],
    disposition: "delete",
    exportField: "searchHistory",
    note: "搜索历史；保留期任务按用户显式设置清理",
  },
  {
    id: "events",
    table: "events",
    ownerColumns: ["identity"],
    disposition: "delete",
    exportField: "eventsSummary",
    note: "行为事件；导出只给按 kind 的聚合，不给逐条明细",
  },
  {
    id: "profile",
    table: "user_profiles",
    ownerColumns: ["user_id"],
    disposition: "delete",
    exportField: "profile",
    note: "画像",
  },
  {
    id: "llmConfig",
    table: "user_llm_configs",
    ownerColumns: ["identity"],
    disposition: "delete",
    exportField: "llmConfig",
    note: "导出只保留非敏感字段，apiKeyEnc 不导出",
  },
  {
    id: "settings",
    table: "user_settings",
    ownerColumns: ["identity"],
    disposition: "delete",
    exportField: "settings",
    note: "个性化设置与保留期偏好",
  },
  {
    id: "pluginReviews",
    table: "plugin_reviews",
    ownerColumns: ["identity"],
    disposition: "delete",
    exportField: "pluginReviews",
    note: "评价正文属于用户内容，注销后不得继续公开可见",
  },
  {
    id: "pluginReviewHelpfulVotes",
    table: "plugin_review_helpful_votes",
    ownerColumns: ["identity"],
    disposition: "custom",
    note: "评价「有用」投票（P2-3）：票行是去重计数来源，删除前要扣减 plugin_reviews.helpful_count，见 deleteUserData；不导出（非用户内容）",
  },
  {
    id: "sessions",
    table: "sessions",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "会话令牌哈希；不导出",
  },
  {
    // better-auth P2 会话栈：以下四表单数命名，与上面复数 users/sessions（JWT 栈）并存。
    // 全部是可再生的会话/凭据数据，注销必须删净、不进导出包。
    id: "baSessions",
    table: "session",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "better-auth 会话表；注销必须删净，旧会话不能随账号残留",
  },
  {
    id: "baAccounts",
    table: "account",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "better-auth 第三方账号/凭据（含 password 哈希）；注销必须删净",
  },
  {
    id: "baUserRow",
    table: "user",
    ownerColumns: ["id"],
    disposition: "custom",
    note: "better-auth 用户主表；按 id 删除行，级联删其 session/account；邮箱是登录标识但非归属列",
  },
  {
    id: "baVerification",
    table: "verification",
    ownerColumns: ["identifier"],
    disposition: "delete",
    note: "better-auth 验证令牌（identifier 常为邮箱）；按标识删除，避免注销后残留可冒用令牌",
  },
  {
    id: "revokedUsers",
    table: "revoked_users",
    ownerColumns: ["user_id"],
    disposition: "retain",
    note: "整体吊销标记：用户级吊销兜底；注销后保留作墓碑，旧 JWT 凭此拒绝重建会话，不随注销删除。",
  },
  {
    id: "authTokens",
    table: "auth_tokens",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "邮箱验证/密码重置一次性令牌哈希；注销后必须删净，避免残留令牌被冒用",
  },
  {
    id: "notifications",
    table: "notifications",
    ownerColumns: ["identity"],
    disposition: "delete",
    note: "站内通知",
  },
  {
    id: "sceneSubmissions",
    table: "scene_submissions",
    ownerColumns: ["identity"],
    disposition: "delete",
    note: "场景包 UGC 投稿（竞写批）：标题/说明/步骤都是用户原创内容；匿名 anonId 行合并账号时不迁移，注销仅按 identity 精确删除",
  },
  {
    id: "sceneFavorites",
    table: "scene_favorites",
    ownerColumns: ["identity"],
    disposition: "delete",
    note: "场景收藏（竞写批）：(identity, scene_id) 主键；可重建的轻数据，注销随删",
  },
  {
    id: "submissionOwners",
    table: "submission_owners",
    ownerColumns: ["identity"],
    disposition: "delete",
    note: "投稿私有归属；注销只清除映射，不修改公共站点",
  },
  {
    id: "notificationOutbox",
    table: "notification_outbox",
    ownerColumns: ["identity"],
    disposition: "delete",
    // 不导出：这是投递队列（含重试次数、下次重试时间、上次错误），不是用户撰写的内容。
    // 但**必须删**：行里带着收件身份与错误详情，注销后残留等于泄漏。
    note: "外部渠道（邮件/推送）投递队列；不导出，但注销必须删净",
  },
  {
    id: "apiTokens",
    table: "api_tokens",
    ownerColumns: ["owner_identity"],
    disposition: "delete",
    note: "个人令牌；注销后必须立刻失效，不能留到过期",
  },
  {
    id: "llmUsage",
    table: "llm_usage",
    ownerColumns: ["identity"],
    disposition: "nullify",
    note: "保留用量聚合价值，抹掉身份（可逆性为零，等同匿名化）",
  },
  {
    id: "llmQuotaReservations",
    table: "llm_quota_reservations",
    ownerColumns: ["identity"],
    disposition: "delete",
    // 不导出：它不是「用户产生的内容」，而是额度闸门的在途占位（≤TTL 分钟）。
    // 即便不删，TTL 也会自己回收；登记的意义是注销这条路径不许留下带身份的行，
    // 也别让一个已经不存在的人继续占着当天的调用名额。
    note: "并发预留占位，不导出；按身份精确删除（残留本来也会在 TTL 内被回收）",
  },
  {
    id: "pluginInstalls",
    table: "plugin_installs",
    ownerColumns: ["identity"],
    disposition: "custom",
    exportField: "pluginInstalls",
    note: "删除前要扣减 plugins.install_count",
  },
  {
    id: "pluginStars",
    table: "plugin_stars",
    ownerColumns: ["identity"],
    disposition: "custom",
    exportField: "pluginStars",
    note: "删除前要扣减 plugins.star_count",
  },
  {
    id: "pluginAuthorProfile",
    table: "plugin_author_profiles",
    ownerColumns: ["owner_key"],
    // owner_key 是身份的不可逆哈希（pluginOwnerKey），通用循环按 identity
    // 匹配恒 0 行；deleteUserData 显式按哈希删（P0-2 残留盘点）。
    disposition: "custom",
    exportField: "pluginAuthorProfile",
    note: "作者档案（D 批）：作者本人维护的公开资料；注销时随账号删除，作者页随之回到只有作品列表的状态",
  },
  {
    id: "vault",
    table: "user_vault_sync",
    ownerColumns: ["user_id"],
    disposition: "custom",
    exportField: "vault",
    note: "默认金库 + `crdt:<id>` 行 + `workspaces:` 残留，三组分别删",
  },
  {
    id: "importVault",
    table: "user_import_vault_sync",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "导入 E2EE 加密信封同步记录（密文，不导出）；注销时整行删除，云端备份随之消失",
  },
  {
    id: "importVaultConflicts",
    table: "user_import_vault_conflict_snapshots",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "导入同步冲突快照（密文信封副本，不导出）；注销时随主记录一并删除",
  },
  {
    id: "workspaces",
    table: "user_workspace_blobs",
    ownerColumns: ["user_id"],
    disposition: "key-prefix",
    exportField: "workspaces",
    note: "workspaces:<id> 与 ws_members:<id>:* 两类键",
  },
  {
    id: "identityAliases",
    table: "identity_aliases",
    ownerColumns: ["alias", "canonical"],
    disposition: "custom",
    note: "双列归属：任一侧命中都要删",
  },
  {
    id: "identityMerges",
    table: "identity_merges",
    ownerColumns: ["source", "target"],
    disposition: "custom",
    note: "双列归属：合并记录任一侧命中都要删",
  },
  {
    id: "userRow",
    table: "users",
    ownerColumns: ["id"],
    disposition: "custom",
    exportField: "user",
    note: "只删 canonical 形态（含 ':'），内置管理员 id 不含 ':'",
  },
  {
    id: "sceneGenerated",
    table: "scene_generated",
    ownerColumns: ["created_by"],
    disposition: "nullify",
    note: "AI 生成场景是公共内容，注销只抹生成者归属（created_by 置空），不删内容",
  },
  {
    id: "betterAuthBackfillLog",
    table: "_better_auth_backfill_log",
    ownerColumns: ["subject_id"],
    disposition: "custom",
    note: "BA 搬迁幂等日志：subject_id 为 users.id（凭据=裸 UUID），注销显式删，避免身份残留",
  },
];

/**
 * 明确**不属于**单个用户的数据表：全局目录、机器遥测、治理日志等。
 * 放进白名单要写理由——否则「豁免」会变成默认选项。
 */
export const USER_DATA_EXEMPT_TABLES: readonly string[] = [
  "sites",
  "categories",
  "tags",
  "tag_aliases",
  "site_tags",
  "site_facets",
  "site_relations",
  "site_archives",
  // 站点截图采集登记（U-5）：机器采集遥测（采集时间/失败原因），与 health_checks
  // 同类——不含用户归属，注销无需处理；站点物理删除时随 purgeSite 一并删。
  "screenshot_captures",
  "collections",
  "collection_items",
  "health_checks",
  "audit_logs",
  // jobs（含 P14-B 的 plugin_audit 行与 dedupe_key 列）：系统治理/运维数据，
  // 无用户归属列。处置：注销不删（与账号无关）；终态行由 pruneJobs 7 天清理
  // 与 plugin_audit 的 50 条保留上限淘汰；merge/export 不适用（非用户资产）。
  "jobs",
  "idempotency",
  "embeddings",
  "system_states",
  "taxonomy_proposals",
  "plugins",
  "plugin_versions",
  "plugin_reports",
  // 评价举报去重记录（R4-7）：与 plugin_reports 同为治理数据（举报人身份 +
  // 理由是治理审计的一部分），不随账号注销删除，故与之同列豁免。
  "plugin_review_reports",
  "plugin_events",
  "short_links",
  // 远程插件订阅源（P14-C2 自 system_states Blob 拆表）：管理员配置的系统级
  // 订阅清单，无用户归属列；注销不删，merge/export 不适用（非用户资产）。
  "plugin_taps",
  "schema_migrations",
  "sqlite_sequence",
  // 全网热榜缓存与每日简报：全站公共内容（标题+链接+热度 / 按天组版），
  // 不含任何用户归属与个人数据，注销无需处理。
  "hotlist_entries",
  "hotlist_sources",
  "daily_briefs",
  // 站点纠错上报（升级第 10 条）：匿名公共反馈队列。source 是上报来源枚举
  // （site-detail / search），不是用户身份；contact 是可选自由文本，不与账号
  // 挂钩，注销无法按用户映射行；复核队列本身属于公共治理数据，不随注销删除。
  "site_reports",
  // 采集治理队列（2026-11-24 回归）：source 是采集来源枚举（sitemap/rss/page），
  // 不是用户身份；候选与任务属于公共采集流水线，注销账号无法也不应逐行删除。
  "site_discovery_candidates",
  "crawl_tasks",
  // 采集审核治理（P0-2 残留盘点补登记）：AI/人工审核决策、金标标注与分配、
  // 模型评估、采集源配置均属运营治理数据；annotator_id/actor 是运营者标识，
  // 与 plugin_reports 同口径随治理留存，不随普通账号注销删除。
  "crawl_ai_moderation_decisions",
  "crawl_moderation_gold_cases",
  "crawl_moderation_gold_annotations",
  "crawl_moderation_gold_assignments",
  "crawl_moderation_model_evaluations",
  "crawl_sources",
  // 快讯（P0-2 残留盘点补登记）：news_items 冻结 Schema 无归属列，投稿者
  // 落 audit_logs（治理留存）；条目本身是待审公共内容，注销不逐行删除。
  "news_items",
  // 投稿复核结论（治理数据，无复核人身份列）与全局目录/遥测/迁移表。
  "submission_reviews",
  "site_radar",
  "site_id_aliases",
  "plugin_embeddings",
  "video_categories",
  "video_items",
  "video_replacements",
  "llm_model_prices",
  "data_version",
  "_schema_migrations",
  "migration_failures",
];

/** 注销时走通用精确删除的表（custom/key-prefix/nullify 由 deleteUserData 单独处理） */
export function genericDeleteDomains(): readonly UserDataDomain[] {
  return USER_DATA_DOMAINS.filter((d) => d.disposition === "delete" && d.ownerColumns.length === 1);
}

// 该表是否在用户数据清单里登记过（可删域或豁免表）
export function isRegisteredUserTable(table: string): boolean {
  return (
    USER_DATA_DOMAINS.some((d) => d.table === table) ||
    USER_DATA_EXEMPT_TABLES.includes(table)
  );
}
