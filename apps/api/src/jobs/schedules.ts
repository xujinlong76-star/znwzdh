/**
 * 任务种类与调度策略表（自 jobs.ts 抽出，ARCH-07 冻结止血）。
 *
 * jobs.ts 已达冻结上限；种类清单、默认调度策略与队尾/并发常量是纯数据声明，
 * 不依赖 Runner 实现，独立成文件后 jobs.ts 只留执行体。外部导入方仍可经
 * jobs.ts 的再导出拿到这些符号，口径不变。
 */

export type JobKind = "health_check" | "refetch_metadata" | "recompute_rank" | "reindex" | "site_self_healing" | "token_audit" | "purge_trash" | "taxonomy_audit" | "data_retention" | "plugin_governance" | "user_data_audit" | "backup_restore" | "scheduled_backup" | "hotlist_refresh" | "daily_brief" | "drama_update_check" | "drama_calendar_refresh" | "drama_rankings_refresh" | "drama_unified_refresh" | "plugin_url_health" | "mcp_audit_reconciliation" | "plugin_seed_sync" | "plugin_tap_sync" | "screenshot_capture" | "favorite_ask_backfill" | "crawl_moderate" | "crawl_sources" | "search_ctr_aggregate" | "plugin_audit" | "tap_sync" | "crawl_fetch";

export const JOB_KINDS: JobKind[] = ["health_check", "refetch_metadata", "recompute_rank", "reindex", "site_self_healing", "token_audit", "purge_trash", "taxonomy_audit", "data_retention", "plugin_governance", "user_data_audit", "backup_restore", "scheduled_backup", "hotlist_refresh", "daily_brief", "drama_update_check", "drama_calendar_refresh", "drama_rankings_refresh", "drama_unified_refresh", "plugin_url_health", "mcp_audit_reconciliation", "plugin_seed_sync", "plugin_tap_sync", "screenshot_capture", "favorite_ask_backfill", "crawl_moderate", "crawl_sources", "search_ctr_aggregate", "plugin_audit", "tap_sync", "crawl_fetch"];

/** 单个任务种类的调度策略：cron 声明、执行预算与 PG 并发上限。 */export interface JobSchedulePolicy {
  /**
   * cron 别名（对应 CRON_EXPRS 的 5 段标准式）。
   *
   * 声明值，必须与 `DEFAULT_CRON_SCHEDULES.intervalMs` 一致：Runner 实际按 intervalMs
   * 到期入队，cronDue/scheduleCronOf 只用于管理端展示与测试。不在排期表里的 kind
   * 必须写 `NOT_SCHEDULED`（绝不自动入队）；手动专属（如 backup_restore）写 `MANUAL`。
   * 一致性由 upgrade-batch1.test.ts 的守卫锁定——别再写「声明 A、实际 B」的两套口径。
   */
  cron?: string;
  /**
   * 单次执行的预算（毫秒）。**自 2026-10-27 起由 Runner 强制执行**：
   * `process()` 在预算到点时把任务标成 `cancelling` 并通知执行体停手，等执行体
   * 在分片边界结算后才落 failed 终态（不自动重试，见 finalizeAbortedRun）。
   * 各 handler 内部的网络/LLM 调用仍各自带超时；这一层是兜底，不是替代。
   */
  timeoutMs?: number;
  /**
   * 按 kind 的最大并发数。**当前只在 PG 生效**（SKIP LOCKED + per-kind lane）；
   * SQLite 单写者，保持串行并把长任务排到队尾（见 DEFERRED_KINDS）。
   */
  maxConcurrency?: number;
}

/**
 * 各任务默认调度策略。
 *
 * `cron` 是**声明值**，必须与 `DEFAULT_CRON_SCHEDULES.intervalMs` 一致——实际到期判定
 * 只走 intervalMs，cronDue/scheduleCronOf 仅用于管理端展示与测试。此前两者长期矛盾
 * （health_check 声明 X5MIN、实际按天；token_audit 声明 HOURLY、实际 7 天；另有 3 个
 * kind 声明得像已排期、实际根本不在排期表），读声明会得到与运行时相反的结论。
 *
 * 一致性规则由 `test/upgrade-batch1.test.ts` 的「排期声明与实际间隔一致」守卫锁定：
 *   1h→HOURLY、4h→X4H、1d→DAILY（或 DAILY3AM / DAILY4AM / DAILY5AM）、7d→WEEKLY；
 *   不在排期表里的 kind 必须写 NOT_SCHEDULED（= 绝不自动入队），手动专属写 MANUAL。
 * 注意：DAILY3AM/4AM/5AM 里的小时是**名义值**——运行时按「距上次入队满 24h」触发，
 * 并不在固定时刻，保留别名只是为了管理端展示的可读性。
 */
export const DEFAULT_SCHEDULES: Record<JobKind, Required<JobSchedulePolicy>> = {
  health_check: { cron: "DAILY", timeoutMs: 240_000, maxConcurrency: 2 },
  refetch_metadata: { cron: "NOT_SCHEDULED", timeoutMs: 300_000, maxConcurrency: 1 },
  recompute_rank: { cron: "HOURLY", timeoutMs: 180_000, maxConcurrency: 1 },
  search_ctr_aggregate: { cron: "HOURLY", timeoutMs: 180_000, maxConcurrency: 1 },
  reindex: { cron: "NOT_SCHEDULED", timeoutMs: 600_000, maxConcurrency: 1 },
  // 每日 sweep 兜底入队（单站生成靠 health_check 转态入队）；声明与排期表 1d 一致
  site_self_healing: { cron: "DAILY", timeoutMs: 300_000, maxConcurrency: 1 },
  token_audit: { cron: "WEEKLY", timeoutMs: 60_000, maxConcurrency: 1 },
  purge_trash: { cron: "DAILY3AM", timeoutMs: 120_000, maxConcurrency: 1 },
  taxonomy_audit: { cron: "DAILY3AM", timeoutMs: 300_000, maxConcurrency: 1 },
  data_retention: { cron: "DAILY4AM", timeoutMs: 600_000, maxConcurrency: 1 },
  plugin_governance: { cron: "X4H", timeoutMs: 120_000, maxConcurrency: 1 },
  plugin_url_health: { cron: "DAILY", timeoutMs: 300_000, maxConcurrency: 1 },
  user_data_audit: { cron: "DAILY5AM", timeoutMs: 300_000, maxConcurrency: 1 },
  /**
   * 备份恢复：**手动触发，绝不自动调度**。
   *
   * cron 只是声明值，真正入队看 DEFAULT_CRON_SCHEDULES 的 intervalMs —— 本 kind
   * 刻意不在那张表里，且由 MANUAL_ONLY_KINDS 与守卫测试双保险。注意「误加进
   * 排期表也不会触发」的说法是错的：入队不查 cronDue，加进去就会真跑。
   * 预算按 5 万条 + 分片写锁给到 30 分钟。
   */
  backup_restore: { cron: "MANUAL", timeoutMs: 1_800_000, maxConcurrency: 1 },
  /**
   * 定时全量备份：每日一份物理快照（VACUUM INTO / pg_dump）+ 校验 + 保留轮换。
   * 预算 10 分钟覆盖大库快照 + integrity_check 全量 + sha256；长任务排队尾。
   * 实际间隔可由 NAVHUB_BACKUP_INTERVAL_MS 覆盖，DAILY 是默认声明口径。
   */
  scheduled_backup: { cron: "DAILY", timeoutMs: 600_000, maxConcurrency: 1 },
  hotlist_refresh: { cron: "HOURLY", timeoutMs: 180_000, maxConcurrency: 1 },
  daily_brief: { cron: "DAILY5AM", timeoutMs: 300_000, maxConcurrency: 1 },
  drama_update_check: { cron: "DAILY", timeoutMs: 300_000, maxConcurrency: 1 },
  drama_calendar_refresh: { cron: "DAILY", timeoutMs: 300_000, maxConcurrency: 1 },
  drama_rankings_refresh: { cron: "DAILY", timeoutMs: 300_000, maxConcurrency: 1 },
  drama_unified_refresh: { cron: "DAILY", timeoutMs: 300_000, maxConcurrency: 1 },
  mcp_audit_reconciliation: { cron: "DAILY5AM", timeoutMs: 300_000, maxConcurrency: 1 },
  /**
   * 官方种子同步 / 订阅源同步：**手动触发，绝不自动调度**。
   * 与 backup_restore 同款 MANUAL 声明（见其上方注释）：两者都会向插件市场
   * 写库，误加进排期表就会真的自动跑。预算按 42 个种子 / 500 条订阅清单
   * 的逐条写库给到 5 分钟（开发栈实测全量种子同步约 34 秒，留足余量）。
   */
  plugin_seed_sync: { cron: "MANUAL", timeoutMs: 300_000, maxConcurrency: 1 },
  plugin_tap_sync: { cron: "MANUAL", timeoutMs: 300_000, maxConcurrency: 1 },
  screenshot_capture: { cron: "DAILY", timeoutMs: 900_000, maxConcurrency: 1 },
  // 收藏问答向量回填：由问答检索在过期条目超内联上限时入队，绝不自动排期
  favorite_ask_backfill: { cron: "NOT_SCHEDULED", timeoutMs: 300_000, maxConcurrency: 1 },
  // 采集候选 AI shadow 审核：每小时标注未审核候选，只写决策与证据、不自动放行
  crawl_moderate: { cron: "HOURLY", timeoutMs: 300_000, maxConcurrency: 1 },
  // 站点发现采集：每小时检查到期的 Sitemap/RSS/网页来源，遵守 robots.txt 与 SSRF，落入候选审核队列
  crawl_sources: { cron: "HOURLY", timeoutMs: 600_000, maxConcurrency: 1 },
  /**
   * 旧采集管线（F2-01 收敛第 3 步）：停排期，单一管线收敛到
   * crawl_fetch。handler 保留供手动触发排空存量 url-queue 任务
   * （source=`crawl:<id>`），新发现全部由 crawl_fetch 生产。
   * 存量排空且连续两轮 overview 无 queued 的 crawl: 任务后，
   * 再删 handler 与 kind（另开 PR，需确认无存量）。
   */
  crawl_sources: { cron: "NOT_SCHEDULED", timeoutMs: 300_000, maxConcurrency: 1 },
  /**
   * 插件包 URL 体检（P14-B 自文件队列迁入）：手动入队、绝不自动调度。
   * 预算按 200 条 × 探活超时上限给到 30 分钟；预算到点收 failed 后
   * 手动重试从 payload 的 cursor 续跑，不重测已测 URL。
   */
  plugin_audit: { cron: "NOT_SCHEDULED", timeoutMs: 1_800_000, maxConcurrency: 1 },
  /**
   * 采集执行器（P1-2 线A）：每小时 tick；单轮软预算 25 分钟（handler 内
   * NAVHUB_CRAWL_RUN_BUDGET_MS），硬超时 30 分钟兜底；预算/任务上限到点
   * 且队列有积压时 handler 自续排接力。maxConcurrency 1：host 串行与
   * 令牌桶都按单执行体设计，多副本靠队列租约与部分唯一索引兜底。
   */
  crawl_fetch: { cron: "HOURLY", timeoutMs: 1_800_000, maxConcurrency: 1 },
  /**
   * 订阅源每日同步（P14-C2）：预算按多源 ×（抓取 8s + 500 条导入）给到 30 分钟；
   * 单源失败只计数不中断整批，租约被手动同步占住的源本轮跳过。
   */
  tap_sync: { cron: "DAILY", timeoutMs: 1_800_000, maxConcurrency: 1 },
};

/**
 * 串行消费时排到队尾的长任务（见 ClaimJobOptions.deferKinds）。
 *
 * 被认领的任务会占满整个执行体：一条 reindex 默认预算 10 分钟，若它排在队首，
 * 后面 5 秒就能跑完的 health_check 要陪跑 10 分钟。反向等待（长任务排在巡检后）
 * 的代价只是一次巡检的时长，所以这个方向的排序永远不会更差。
 */
export const DEFERRED_KINDS = ["reindex", "backup_restore", "scheduled_backup", "data_retention", "refetch_metadata", "site_self_healing", "plugin_seed_sync", "plugin_tap_sync", "favorite_ask_backfill", "crawl_moderate", "crawl_sources", "plugin_audit", "crawl_fetch", "tap_sync"];
/** PG 并发的全局 lane 上限（每 kind 的 maxConcurrency 才是主约束，这是兜底） */
export const CONCURRENT_SLOT_LIMIT = 4;
