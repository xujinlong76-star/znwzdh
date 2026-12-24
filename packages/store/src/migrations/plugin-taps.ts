/**
 * plugin_taps 表的存量库建表语句（P14-C2 接线按 jobs-indexes.ts 同款搬移，
 * 巨石棘轮 delta 归零）。
 *
 * migrate.ts 已贴近行数棘轮基线，P14-C2 新增的建表语句若继续写在
 * migrate.ts 里会顶穿基线。执行路径不变：语句仍在 migrateSiteIndexes 的
 * 语句表原位置展开，顺序与幂等性与搬移前一致；存量 Blob 搬迁由仓储层
 * migratePluginTapsBlob 在启动/首访时执行（见 repository/plugin-taps.ts）。
 */
import type { Dialect } from "../driver.ts";

/** plugin_taps 建表语句（双方言，在 migrateSiteIndexes 语句表的原位置展开）。 */
export function pluginTapsCreateStatements(dialect: Dialect): string[] {
  return [
    dialect === "pg"
      ? "CREATE TABLE IF NOT EXISTS plugin_taps (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, url_normalized TEXT NOT NULL UNIQUE, description TEXT, enabled BOOLEAN NOT NULL DEFAULT TRUE, plugin_count INTEGER NOT NULL DEFAULT 0, last_synced_at BIGINT, sync_locked_until BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL)"
      : "CREATE TABLE IF NOT EXISTS plugin_taps (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, url_normalized TEXT NOT NULL UNIQUE, description TEXT, enabled INTEGER NOT NULL DEFAULT 1, plugin_count INTEGER NOT NULL DEFAULT 0, last_synced_at INTEGER, sync_locked_until INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS plugin_taps_enabled_idx ON plugin_taps(enabled)",
  ];
}
