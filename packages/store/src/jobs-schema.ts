/**
 * jobs 表建表 DDL（双方言，自 driver.ts 搬移，巨石棘轮 delta 归零）。
 *
 * 仍由 driver.ts 的 DDL_SQLITE / DDL_PG 在原位置插值展开，建表顺序与
 * SQL 文本与搬移前逐字一致。注意 jobs_dedupe_live_idx 不在此建：
 * dedupe_key 是后补列，旧库先跑 CREATE INDEX 会 "no such column" 使整个
 * exec 失败——该索引由 migrateSiteIndexes 在列迁移后创建（见
 * migrations/jobs-indexes.ts）。
 */

export const JOBS_TABLE_DDL_SQLITE = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT, status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  next_run_at INTEGER, progress_done INTEGER NOT NULL DEFAULT 0, progress_total INTEGER NOT NULL DEFAULT 0,
  -- 本次执行的耗时（毫秒）。created_at→updated_at 含排队等待，用它算「跑了多久」会把
  -- 「在队列里等了 3 分钟」也算进执行时间；这一列只记 handler 本身的耗时。
  duration_ms INTEGER NOT NULL DEFAULT 0,
  -- 每次认领生成；心跳、进度与终态回写必须匹配，隔离被回收后重新认领的执行代次。
  run_token TEXT,
  -- 业务幂等键（P14-B）：plugin_audit 用 sha256(slug+排序 URL) 去重；NULL = 不去重。
  -- 活状态部分唯一索引 jobs_dedupe_live_idx 由 migrateSiteIndexes 在列迁移后创建
  -- （旧库还没有这一列，DDL 先行会 "no such column" 使整个 exec 失败）。
  dedupe_key TEXT
);
CREATE INDEX IF NOT EXISTS jobs_status_idx ON jobs(status);
CREATE INDEX IF NOT EXISTS jobs_next_run_idx ON jobs(status, next_run_at);
-- 任务历史翻页（P1-7）：与 GET /api/jobs 的 ORDER BY created_at DESC, id DESC 同向
CREATE INDEX IF NOT EXISTS jobs_created_idx ON jobs(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_status_created_idx ON jobs(status, created_at DESC, id DESC);
`;

export const JOBS_TABLE_DDL_PG = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT, status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0, error TEXT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
  next_run_at BIGINT, progress_done INTEGER NOT NULL DEFAULT 0, progress_total INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  run_token TEXT,
  -- 业务幂等键（P14-B）：同 SQLite 分支；部分唯一索引由 migrateSiteIndexes 创建。
  dedupe_key TEXT
);
CREATE INDEX IF NOT EXISTS jobs_status_idx ON jobs(status);
CREATE INDEX IF NOT EXISTS jobs_next_run_idx ON jobs(status, next_run_at);
-- 任务历史翻页（P1-7）：与 GET /api/jobs 的 ORDER BY created_at DESC, id DESC 同向
CREATE INDEX IF NOT EXISTS jobs_created_idx ON jobs(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_status_created_idx ON jobs(status, created_at DESC, id DESC);
`;
