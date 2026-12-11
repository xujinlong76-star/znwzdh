export * from "./schema.ts";
export * from "./plugin-taps-table.ts";
export * from "./driver.ts";
export * from "./migrate.ts";
export * from "./migrations/schema-migrations.ts";
export * from "./fts.ts";
export * from "./sql-in.ts";
export * from "./keyset.ts";
export * from "./sync-protocol.ts";
export * from "./fts-pg.ts";
export * from "./search.ts";
export * from "./plugin-ops.ts";
export * from "./vector/index.ts";
export * from "./repository.ts";
// ADR-0012 P2 段二：读单数 user 表的 additive 仓储类型（接线时才消费）
export type { BetterAuthUser } from "./repository/users.ts";
export { pluginOwnerKey, normalizePluginReviewSort, type PluginReviewSort } from "./repository/plugins.ts";
export { normalizeTapUrl, type PluginTapRecord, type PluginTapMigrationResult } from "./repository/plugin-taps.ts";
export * from "./repository/videos.ts";
export * from "./repository/vault.ts";
export { computeTagLongTailStats, type TagLongTailStats } from "./repository/taxonomy-governance.ts";
export type { HealingProposal, HealingProposalKind, HealingProposalStatus } from "./repository/healing-proposals.ts";
// 采集审核运营面：候选队列与双人金标标注的仓储函数（历史实现回归后重新导出）
export * from "./repository/discovery-candidates.ts";
export * from "./repository/crawl-ai-moderation.ts";
// 采集执行器（P1-2 线A）：URL 级任务队列与采集源到期扫描/回写
export * from "./repository/crawl-tasks.ts";
export * from "./repository/crawl-sources.ts";

// 数据治理（events / audit_logs 的保留与聚合）：被 apps/api 的 data_retention
// 任务复用，与 scripts/data-retention.mjs 共用同一份实现（方言无关）
export * from "./retention.ts";

// W342 匿名生成清单清理：apps/api 的 data_retention 任务接线需要（仅导出，实现不动）
export { cleanExpiredAnonymousGeneratedScenes } from "./migrations/scene-generated.ts";
// W355 派生快讯保留期清理：apps/api 的 data_retention 任务接线需要
export { cleanExpiredDerivedNewsItems } from "./migrations/news-items.ts";
// W359 派生快讯数量上限清理 + C 管道批次幂等写入（SPEC §9③ 数量上限半边）
export {
  cleanOverflowDerivedNewsItems,
  DEFAULT_DERIVED_NEWS_MAX_ROWS,
  type NewsOverflowResult,
} from "./migrations/news-items.ts";
export * from "./rollup.ts";
export * from "./data-inventory.ts";
export * from "./backup-inventory.ts";
// W355 快讯管道接线：W353 的仓储函数（A pending / C derived approved）导出给 apps/api
export {
  insertNewsItem, insertDerivedNewsItem, insertDerivedNewsBatch, listNewsItems, getNewsItem, reviewNewsItem,
  type NewsItem, type NewsStatus, type InsertNewsInput, type InsertDerivedNewsBatchResult,
} from "./repository/news.ts";
// copilot 事件的读取侧（取消数 / 放弃前等待时长）：写在 repository/events.ts，
// 但 Repository 类上没有对应方法，管理端路由需要这个函数，故在此显式具名导出
export { copilotEventSummary, COPILOT_EVENT_READ_CAP, canvasQualitySummary } from "./repository/events.ts";
export type { LlmUsagePrice } from "./repository/llm-usage.ts";
// 额度预留的对外形状：apps/api 的闸门要把一张预留带过整个流式响应，
// 需要一个具名 handle 类型，而不是让调用方去 `Awaited<ReturnType<...>>` 里捞。
export type { LlmQuotaReservationRecord, LlmQuotaTier, LlmQuotaBlock } from "./repository/llm-quota.ts";
export type { NavVersionProbe } from "./repository/nav-version.ts";
// 收藏写路径的归属越界信号（BOLA）：apps/api 的 POST /api/favorites 需要 instanceof 它
// 才能把「别人的文件夹」映射成 400，而不是笼统的 500。
export { setSlowSqlObserver, type SlowSqlEvent, type SlowSqlObserver } from "./repository/io.ts";
export type { CrawlSourceKind, CrawlSourceRecord } from "./repository/crawl-sources.ts";
export type { SiteReportRow } from "./repository/site-reports.ts";
export { FavoriteFolderNotOwnedError } from "./repository/favorites.ts";
