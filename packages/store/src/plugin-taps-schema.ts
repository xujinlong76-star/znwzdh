/**
 * plugin_taps 表建表 DDL（双方言，P14-C2 接线按 jobs-schema.ts 同款搬移，
 * 巨石棘轮 delta 归零）。
 *
 * 仍由 driver.ts 的 DDL_SQLITE / DDL_PG 在原位置插值展开，建表顺序与
 * SQL 文本与搬移前逐字一致。存量库的同表创建走 migrateSiteIndexes 的
 * 语句表（见 migrations/plugin-taps.ts），存量 Blob 搬迁由仓储层
 * migratePluginTapsBlob 在启动/首访时执行（见 repository/plugin-taps.ts）。
 */

export const PLUGIN_TAPS_TABLE_DDL_SQLITE = `
-- 远程插件订阅源（P14-C2）：原 system_states['plugins:taps'] 整包 Blob 拆行级表。
-- url_normalized 唯一约束承担判重；sync_locked_until 是同步行租约（CAS 认领/释放）。
CREATE TABLE IF NOT EXISTS plugin_taps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  url_normalized TEXT NOT NULL UNIQUE,
  description TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  plugin_count INTEGER NOT NULL DEFAULT 0,
  last_synced_at INTEGER,
  sync_locked_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS plugin_taps_enabled_idx ON plugin_taps(enabled);
`;

export const PLUGIN_TAPS_TABLE_DDL_PG = `
-- 远程插件订阅源（P14-C2）：原 system_states['plugins:taps'] 整包 Blob 拆行级表。
-- url_normalized 唯一约束承担判重；sync_locked_until 是同步行租约（CAS 认领/释放）。
CREATE TABLE IF NOT EXISTS plugin_taps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  url_normalized TEXT NOT NULL UNIQUE,
  description TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  plugin_count INTEGER NOT NULL DEFAULT 0,
  last_synced_at BIGINT,
  sync_locked_until BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS plugin_taps_enabled_idx ON plugin_taps(enabled);
`;
