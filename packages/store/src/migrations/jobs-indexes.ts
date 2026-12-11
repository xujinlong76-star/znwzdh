/**
 * jobs 表的列迁移与索引语句（自 migrate.ts 搬移，巨石棘轮 delta 归零）。
 *
 * 为什么单独成模块：migrate.ts 已超行数棘轮基线，P14-B 新增的 dedupe_key
 * 列与活状态部分唯一索引若继续写在 migrate.ts 里会把基线顶穿。执行路径不变：
 * COLUMN_ALTERS 仍由 migrateColumns 消费、索引语句仍在 migrateSiteIndexes 的
 * 语句表原位置展开，顺序与幂等性与搬移前一致。
 */
import type { ColumnAlter } from "../migrate.ts";

/**
 * 业务幂等键列（P14-B 审计队列迁 jobs）：活状态部分唯一索引在
 * migrateSiteIndexes 建；存量行全为 NULL，建索引不会撞存量冲突。
 */
export const JOBS_DEDUPE_COLUMN_ALTER: ColumnAlter = {
  table: "jobs",
  column: "dedupe_key",
  sqlite: "TEXT",
  pg: "TEXT",
};

/** jobs 表索引语句（在 migrateSiteIndexes 语句表的原位置展开）。 */
export const JOBS_INDEX_STATEMENTS: string[] = [
  // 任务历史翻页（P1-7）：GET /api/jobs 的 ORDER BY created_at DESC, id DESC
  // 此前没有匹配索引，全表读 + 临时排序；两个键与排序逐列同向，可顺序扫描到
  // LIMIT/OFFSET 即停。带 status 的查询走复合索引，避免先按时间扫再丢弃非目标状态。
  "CREATE INDEX IF NOT EXISTS jobs_created_idx ON jobs(created_at DESC, id DESC)",
  "CREATE INDEX IF NOT EXISTS jobs_status_created_idx ON jobs(status, created_at DESC, id DESC)",
  // 业务幂等键硬约束（P14-B）：同 (kind, dedupe_key) 至多一条活任务。
  // 部分索引只罩活状态——终态行不互斥，任务跑完后同键可再次入队（重跑是有意的）。
  // dedupe_key 属新列（COLUMN_ALTERS 补齐），只能在此建；存量行全 NULL 不会撞冲突。
  // 双副本并发入队的竞态由这条索引兜底，仓储层捕获唯一冲突后回读胜者行。
  "CREATE UNIQUE INDEX IF NOT EXISTS jobs_dedupe_live_idx ON jobs(kind, dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running', 'cancelling', 'retrying')",
];
