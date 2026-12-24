/**
 * W106：LinUCB 冷启动回放索引迁移。
 *
 * events 上按 (identity, query, site_id) 三列等值定位某用户在该查询/站点上的历史
 * feedback，用于从历史行为重建个性化通道权重（冷启动不再零起点）。
 *
 * 为什么现有索引不够（DDL 原文见 driver.ts）：
 *  - events_search_idx(kind, created_at, query) 的前缀是 kind，等值过滤 identity/site_id 用不上；
 *  - events_identity_idx(identity) 只有单列，query/site_id 仍要回表逐行过滤；
 * 两者都无法让「WHERE identity=? AND query=? AND site_id=?」走索引 seek。
 *
 * 纯索引、无损、可回滚：DROP INDEX IF EXISTS events_identity_query_site_idx。
 *
 * 为什么不放 driver.ts DDL：旧库可能还没补出 identity 列（driver.ts 中
 * events_identity_idx 的同类说明），DDL 里的 CREATE INDEX 会让整个 exec 失败；
 * 由独立版本迁移在列迁移之后建，新库/存量库都经版本台账到达。
 */
import type { Db } from "../driver.ts";

const REPLAY_INDEX_DDL = "CREATE INDEX IF NOT EXISTS events_identity_query_site_idx ON events(identity, query, site_id)";

/**
 * 建 events_identity_query_site_idx 回放复合索引（identity, query, site_id）；纯索引、无数据改动。
 * @param db 数据库连接
 */
export async function migrateEventsReplayIndex(db: Db): Promise<void> {
  if (db.dialect === "pg") {
    if (!db.pg) throw new Error("[events-replay] PG 方言缺少 pg 连接");
    await db.pg.query(REPLAY_INDEX_DDL);
    return;
  }
  if (!db.sqlite) throw new Error("[events-replay] SQLite 方言缺少 sqlite 连接");
  db.sqlite.exec(REPLAY_INDEX_DDL);
}

/** 回滚：仅删本迁移新建的索引，不触碰任何数据。 */
export async function rollbackEventsReplayIndex(db: Db): Promise<void> {
  const ddl = "DROP INDEX IF EXISTS events_identity_query_site_idx";
  if (db.dialect === "pg") {
    await db.pg?.query(ddl);
    return;
  }
  db.sqlite?.exec(ddl);
}
