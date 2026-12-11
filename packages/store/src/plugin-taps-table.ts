/**
 * plugin_taps 表的 drizzle 表定义（P14-C2 接线按 jobs-schema.ts 同款搬移，
 * 巨石棘轮 delta 归零：schema.ts 已超基线，新增表定义不再写回 schema.ts）。
 *
 * 与 schema.ts 同口径：只使用 SQLite 与 PostgreSQL 都原生支持的列类型
 * （text / integer），方言差异收敛在 driver.ts 的 DDL 与 migrate.ts 的
 * 存量建表语句（见 plugin-taps-schema.ts / migrations/plugin-taps.ts）。
 * 对外导出面不变：index.ts 以 export * 转出本模块，@navhub/store 的
 * pluginTaps 具名导出与搬移前一致。
 */
import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

/** 远程插件订阅源（P14-C2：system_states Blob 拆行级表；url_normalized 唯一判重，sync_locked_until 同步行租约） */
export const pluginTaps = sqliteTable("plugin_taps", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  urlNormalized: text("url_normalized").notNull().unique(),
  description: text("description"),
  enabled: integer("enabled").notNull().default(1),
  pluginCount: integer("plugin_count").notNull().default(0),
  lastSyncedAt: integer("last_synced_at"),
  syncLockedUntil: integer("sync_locked_until"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, (t) => [
  index("plugin_taps_enabled_idx").on(t.enabled),
]);
