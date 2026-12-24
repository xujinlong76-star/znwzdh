/**
 * 平台内容备份清单（Backup Inventory，P1-5 线B）。
 *
 * 解决的问题：冷备此前只导 categories+sites 两张表的残缺字段，平台表
 * （site_relations、collections、plugins…）没有任何「备份覆盖声明」机制——
 * 新增平台表不会被任何守卫提醒进备份，恢复后关系/合集/插件静默缺失，
 * categories 丢 parentId 使分类树恢复成平铺、sites 丢 popularityScore
 * 使知名度资产归零（recon-p15 同型猎取 1/6）。
 *
 * 现在每张表必须显式声明备份处置（守护测试遍历真实库 sqlite_master，
 * 未声明即红）：
 *   - `full`            ：进冷备且恢复重建（必须声明 exportField 与恢复方式）
 *   - `derived-exclude` ：派生数据不进包，恢复后由任务重算/刷新（必须写明来源）
 *   - `whitelist-keys`  ：KV 表只导白名单键（system_states；密钥信封默认排除）
 *   - `never`           ：不进逻辑冷备（用户数据走 P1-3 用户导出、机器/治理/
 *                         凭据数据由物理快照覆盖；必须写明理由）
 *
 * 字段级派生排除（sites.health/liveMetrics/visitCount/trendScore/weight 等）
 * 在 BACKUP_SITE_DERIVED_FIELDS 显式声明——排除可以，静默丢弃不行。
 */

export type BackupMode = "full" | "derived-exclude" | "whitelist-keys" | "never";

export interface BackupInventoryEntry {
  table: string;
  mode: BackupMode;
  /** full 域在冷备包里的字段名 */
  exportField?: string;
  /** full 域的恢复方式（声明即承诺往返） */
  restoreNote?: string;
  note: string;
}

const FULL = (
  table: string,
  exportField: string,
  restoreNote: string,
  note: string,
): BackupInventoryEntry => ({ table, mode: "full", exportField, restoreNote, note });

const DERIVED = (table: string, note: string): BackupInventoryEntry => ({
  table,
  mode: "derived-exclude",
  note,
});

const NEVER = (table: string, note: string): BackupInventoryEntry => ({
  table,
  mode: "never",
  note,
});

const USER_EXPORT = "用户数据，由 P1-3 用户导出/导入覆盖，不进平台冷备";
const MACHINE = "机器运行状态，物理快照覆盖，逻辑恢复后自然重建";
const GOVERNANCE = "治理队列数据，物理快照覆盖，逻辑恢复不重建治理历史";
const CREDENTIAL = "凭据/会话数据，绝不进逻辑备份包";

export const BACKUP_INVENTORY: readonly BackupInventoryEntry[] = [
  // ---- 平台内容：全量进冷备并恢复重建 ----
  FULL("categories", "categories", "按父链拓扑序重建，parentId 经 id 映射改指，anchor 由父链重算", "分类树（含层级与 altLabels/relatedCategories）"),
  FULL("sites", "sites", "批量插入后补写 titleEn/popularity 等资产字段；facets 随站恢复", "站点全量非派生字段（派生字段见 BACKUP_SITE_DERIVED_FIELDS）"),
  FULL("site_tags", "sites[].tags", "随站点标签名恢复（upsertTag 幂等）", "站点-标签关联以标签名承载"),
  FULL("site_facets", "sites[].facets", "随站点分面恢复（setSiteFacets）", "站点分面属性"),
  FULL("tags", "tags", "按 slug upsert 元数据（group/color/description）", "标签元数据"),
  FULL("tag_aliases", "tagAliases", "按别名 upsert，tag 经 slug 映射改指", "标签别名（搜索扩展资产）"),
  FULL("site_relations", "relations", "站点落库后按 id 映射重建，目标站经 URL 兜底解析", "平替/相关关系"),
  FULL("collections", "collections", "按 slug upsert（merge）/ 保 id 重建（replace）", "专题合集"),
  FULL("collection_items", "collections[].items", "合集与站点双映射后重建，(合集,站点) 去重", "合集成员与备注"),
  FULL("plugins", "plugins", "按 slug 恢复定义；owner 降级展示串，published 降 pending 待治理复检", "插件定义（平台内容）；owner_identity/owner_key 不导出"),
  FULL("plugin_versions", "plugins[].versions", "随插件按 (plugin,version) 去重补齐版本历史", "插件版本历史"),
  FULL("plugin_taps", "pluginTaps", "按 url_normalized upsert 订阅源配置；同步租约（sync_locked_until）不导出、恢复清零，plugin_count/last_synced_at 随行恢复", "插件订阅源配置（原 system_states Blob 拆行级表，P14-C2）"),

  // ---- KV：白名单键 ----
  {
    table: "system_states",
    mode: "whitelist-keys",
    exportField: "systemStates",
    restoreNote: "导出与恢复双侧按 BACKUP_SYSTEM_STATE_WHITELIST 过滤",
    note: "可移植系统配置键；ai.llm.config.v1 含密钥信封默认排除，model:linucb:search 为派生学习状态不导",
  },

  // ---- 派生数据：恢复后重算 ----
  DERIVED("embeddings", "向量索引派生数据，恢复后由 reindex 任务重建"),
  DERIVED("plugin_embeddings", "插件向量派生数据，恢复后由 reindex 任务重建"),
  DERIVED("favorite_ask_embeddings", "收藏问答向量派生数据（底数据收藏走 P1-3 用户导出），恢复后由 favorite_ask_backfill 任务按 text_hash 重算"),
  DERIVED("health_checks", "探活历史派生数据，恢复后由健康巡检任务重新探活刷新"),
  DERIVED("screenshot_captures", "截图采集过程遥测派生状态（与 health_checks 同类），恢复后由截图采集任务按到期口径重新采集刷新；展示事实源 sites.screenshot_key 随站点字段恢复"),
  DERIVED("site_archives", "站点快照派生数据，恢复后由自愈/归档任务重新生成"),
  DERIVED("site_radar", "站点雷达派生聚合，恢复后由巡检任务重算"),
  DERIVED("site_id_aliases", "站点合并别名派生记录；replace 保 id 时旧引用天然有效，merge 不重建别名"),
  DERIVED("hotlist_entries", "全网热榜缓存派生数据，恢复后由 hotlist_refresh 任务刷新"),
  DERIVED("hotlist_sources", "热榜源配置随代码/种子派生，恢复后由刷新任务重建"),
  DERIVED("daily_briefs", "每日简报派生组版，恢复后由 daily_brief 任务重新生成"),
  DERIVED("drama_check_states", "追剧检查派生状态，恢复后由 drama 检查任务重算"),
  DERIVED("data_version", "数据版本号机器计数，恢复后由写入路径重新派生递增"),
  DERIVED("query_site_ctr", "query→site CTR 先验聚合派生数据（衰减计数与平滑分），恢复后由 search_ctr_aggregate 任务从 events 增量重算"),

  // ---- 用户数据：走 P1-3 用户导出，不进平台冷备 ----
  NEVER("favorites", USER_EXPORT),
  NEVER("favorite_folders", USER_EXPORT),
  NEVER("user_settings", USER_EXPORT),
  NEVER("user_profiles", USER_EXPORT),
  NEVER("user_custom_sites", USER_EXPORT),
  NEVER("user_llm_configs", "用户 LLM 配置含密钥信封，用户导出走脱敏口径，平台冷备绝不携带"),
  NEVER("user_sync_state", USER_EXPORT),
  NEVER("user_vault_sync", "E2EE 金库密文，用户导出走二选一恢复流程，平台冷备不携带"),
  NEVER("user_import_vault_sync", "导入 E2EE 加密信封密文（含 wrapped DEK），同步通道本身即备份，平台冷备绝不携带"),
  NEVER("user_import_vault_conflict_snapshots", "导入同步冲突快照（密文信封副本），平台冷备绝不携带"),
  NEVER("user_workspace_blobs", USER_EXPORT),
  NEVER("watch_entries", USER_EXPORT),
  NEVER("wanted_searches", USER_EXPORT),
  NEVER("search_history", USER_EXPORT),
  NEVER("notifications", USER_EXPORT),
  NEVER("notification_outbox", "通知投递机器队列，物理快照覆盖"),
  NEVER("plugin_installs", USER_EXPORT),
  NEVER("plugin_stars", USER_EXPORT),
  NEVER("plugin_reviews", USER_EXPORT),
  NEVER("plugin_review_helpful_votes", USER_EXPORT),
  NEVER("plugin_author_profiles", USER_EXPORT),
  NEVER("comparison_snapshots", USER_EXPORT),
  NEVER("comparison_snapshot_shares", USER_EXPORT),
  NEVER("site_prices", USER_EXPORT),
  NEVER("public_pages", USER_EXPORT),
  NEVER("scene_submissions", USER_EXPORT),
  NEVER("scene_favorites", USER_EXPORT),
  NEVER("scene_generated", USER_EXPORT),
  NEVER("submission_reviews", GOVERNANCE),
  NEVER("submission_owners", USER_EXPORT),
  NEVER("short_links", "用户生成的短链，物理快照覆盖，逻辑恢复不重建"),

  // ---- 平台内容但本期逻辑备份未覆盖（显式登记，物理快照覆盖） ----
  NEVER("video_categories", "视频域平台内容，本期逻辑冷备未覆盖（物理快照覆盖），登记后续扩展"),
  NEVER("video_items", "视频域平台内容，本期逻辑冷备未覆盖（物理快照覆盖），登记后续扩展"),
  NEVER("video_replacements", "视频域平台内容，本期逻辑冷备未覆盖（物理快照覆盖），登记后续扩展"),

  // ---- 治理/采集队列 ----
  NEVER("taxonomy_proposals", GOVERNANCE),
  NEVER("category_remaps", "分类迁移回滚台账，物理快照覆盖；逻辑恢复重建分类树与站点归属本身，不重建迁移回滚历史"),
  NEVER("crawl_sources", "采集源配置属运维配置，物理快照覆盖；逻辑恢复不重建采集流水线"),
  NEVER("crawl_tasks", GOVERNANCE),
  NEVER("site_discovery_candidates", GOVERNANCE),
  NEVER("site_reports", GOVERNANCE),
  NEVER("site_healing_proposals", "死链自愈提案治理队列，物理快照覆盖；逻辑恢复不重建治理历史，replace 清空后由巡检按新探活重新生成"),
  NEVER("crawl_ai_moderation_decisions", GOVERNANCE),
  NEVER("crawl_moderation_gold_cases", GOVERNANCE),
  NEVER("crawl_moderation_gold_assignments", GOVERNANCE),
  NEVER("crawl_moderation_gold_annotations", GOVERNANCE),
  NEVER("crawl_moderation_model_evaluations", GOVERNANCE),
  NEVER("plugin_reports", GOVERNANCE),
  NEVER("plugin_review_reports", GOVERNANCE),
  // 注：plugin_events 在现行 schema 无 DDL（data-inventory 豁免表历史残留），
  // 不登记；将来真建表时「未声明即红」守卫会逼补声明。

  // ---- 机器/审计/计量 ----
  NEVER("jobs", MACHINE),
  NEVER("idempotency", MACHINE),
  NEVER("audit_logs", "审计日志只增不改，物理快照覆盖，逻辑恢复不伪造审计历史"),
  NEVER("events", "行为事件明细，物理快照覆盖"),
  NEVER("llm_usage", "LLM 用量计量，物理快照覆盖"),
  NEVER("llm_model_prices", "模型价格表随代码/配置派生，物理快照覆盖"),
  NEVER("llm_quota_reservations", MACHINE),
  NEVER("_schema_migrations", "迁移台账（版本化迁移运行时建表），恢复后由迁移重放重建"),
  NEVER("_schema_migrations", MACHINE),
  NEVER("_better_auth_backfill_log", MACHINE),
  NEVER("migration_failures", MACHINE),
  NEVER("_site_facets_lang_v2_provenance", "语言分面迁移来源记录，随原库物理快照与迁移台账一起保留；逻辑备份只恢复业务分面，不伪造回滚历史"),

  // ---- 身份/凭据 ----
  NEVER("users", CREDENTIAL),
  NEVER("user", CREDENTIAL),
  NEVER("account", CREDENTIAL),
  NEVER("session", CREDENTIAL),
  NEVER("sessions", CREDENTIAL),
  NEVER("verification", CREDENTIAL),
  NEVER("auth_tokens", CREDENTIAL),
  NEVER("api_tokens", CREDENTIAL),
  NEVER("revoked_users", CREDENTIAL),
  NEVER("identity_aliases", "身份别名映射，用户数据主权域（P1-3 合并/注销处理），平台冷备不携带"),
  NEVER("identity_merges", "身份合并记录，用户数据主权域，平台冷备不携带"),
];

const BY_TABLE = new Map(BACKUP_INVENTORY.map((e) => [e.table, e]));

export function backupInventoryEntry(table: string): BackupInventoryEntry | undefined {
  return BY_TABLE.get(table);
}

/**
 * system_states 可移植配置键白名单。
 * 只放「换一台实例也应带走」的配置/内容键；密钥信封（ai.llm.config.v1）、
 * 派生学习状态（model:linucb:search）、快照缓存（drama:*）一律不在内。
 * 导出与恢复双侧都按此过滤：伪造包塞进白名单外键也恢复不进去。
 */
export const BACKUP_SYSTEM_STATE_WHITELIST: readonly string[] = [
  "crawl.moderation.policy.v1",
  "scenes.summaries.v1",
  "plugins:taps",
];

const WHITELIST_SET = new Set(BACKUP_SYSTEM_STATE_WHITELIST);

export function isBackupWhitelistedSystemKey(key: string): boolean {
  return WHITELIST_SET.has(key);
}

/**
 * sites 字段级派生排除声明：这些字段不进冷备，恢复后由对应任务重算。
 * 与 BACKUP_INVENTORY 的表级 derived-exclude 同一纪律——排除必须显式。
 */
export const BACKUP_SITE_DERIVED_FIELDS: readonly { field: string; recompute: string }[] = [
  { field: "health", recompute: "健康巡检任务重新探活" },
  { field: "liveMetrics", recompute: "refetch_metadata 任务重新抓取" },
  { field: "visitCount", recompute: "events 聚合重新计数" },
  { field: "lastVisitedAt", recompute: "events 聚合重新计数" },
  { field: "trendScore", recompute: "recompute_rank 任务重算" },
  { field: "weight", recompute: "检索线索聚合重算" },
  { field: "deletedAt", recompute: "回收站行不进冷备（listAllSites 口径），恢复只重建活跃行" },
];

