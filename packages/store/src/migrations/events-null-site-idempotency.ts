/**
 * W208：幂等缺口 A（选项 3）——site_id IS NULL 事件的部分唯一索引。
 *
 * 现有 events_event_id_uniq(kind, site_id, event_id, event_day) WHERE event_id IS NOT NULL
 * 在 site_id 为 NULL 时各方言都不互斥（NULL 不等于 NULL）：无站点事件（vitals 等）
 * 带 eventId 的出箱重放会重复落库且无硬约束兜底，见 deliverables/idempotency-gap-a-migration-design.md。
 *
 * 本迁移只加一条部分唯一索引，不删除、不改写任何存量数据。
 * 迁移前先探测存量重复：有重复则拒绝建索引并报明细（CREATE UNIQUE INDEX 本身也会失败，
 * 但报错难读），由人工导出快照后判断保留，迁移绝不自动删。
 *
 * 索引键刻意不含 event_day：events.ts:82 中 event_day = eventId && payload.siteId
 * ? ... : null，无 siteId 的行 event_day 恒为 NULL，若进索引键又会遇到 NULL 不互斥，
 * 兜不住重放。幂等语义本就是「同一 event_id 只落一行」，event_day 是站点点击的业务
 * 规则，不该带进 NULL-site 幂等键（W207 修正裁定）。
 *
 * 回滚：DROP INDEX IF EXISTS events_event_id_null_site_uniq（纯索引，无数据改动）。
 *
 * 不放 driver.ts DDL 的理由同 events-replay.ts：event_id/event_day 由 migrateColumns
 * 的 COLUMN_ALTERS 补齐（migrate.ts:99-100），旧库 DDL 先于列迁移会整体失败；
 * 由版本迁移在列迁移之后建，新库/存量库都经版本台账到达。
 */
import type { Db } from "../driver.ts";

const INDEX_NAME = "events_event_id_null_site_uniq";
const CREATE_INDEX_DDL =
  `CREATE UNIQUE INDEX IF NOT EXISTS ${INDEX_NAME} ON events(kind, event_id) ` +
  "WHERE event_id IS NOT NULL AND site_id IS NULL";
const DROP_INDEX_DDL = `DROP INDEX IF EXISTS ${INDEX_NAME}`;

/** 存量重复探测：按新唯一键 (kind, event_id) 分组，只查 NULL-site 且有 eventId 的行。 */
const DUPLICATE_PROBE_SQL =
  "SELECT kind, event_id, COUNT(*) AS n FROM events " +
  "WHERE event_id IS NOT NULL AND site_id IS NULL " +
  "GROUP BY kind, event_id HAVING COUNT(*) > 1 ORDER BY n DESC";

interface DuplicateGroup {
  kind: unknown;
  event_id: unknown;
  n: unknown;
}

// 按方言查行：pg 走连接池，sqlite 走 prepare().all()；缺连接直接抛错
async function queryRows(db: Db, sql: string): Promise<Array<Record<string, unknown>>> {
  if (db.dialect === "pg") {
    if (!db.pg) throw new Error("[events-null-site] PG 方言缺少 pg 连接");
    return (await db.pg.query(sql)).rows as Array<Record<string, unknown>>;
  }
  if (!db.sqlite) throw new Error("[events-null-site] SQLite 方言缺少 sqlite 连接");
  return db.sqlite.prepare(sql).all() as Array<Record<string, unknown>>;
}

// 按方言执行 DDL；缺连接直接抛错
async function execDdl(db: Db, sql: string): Promise<void> {
  if (db.dialect === "pg") {
    if (!db.pg) throw new Error("[events-null-site] PG 方言缺少 pg 连接");
    await db.pg.query(sql);
    return;
  }
  if (!db.sqlite) throw new Error("[events-null-site] SQLite 方言缺少 sqlite 连接");
  db.sqlite.exec(sql);
}

/**
 * 先探测存量重复再建 events_event_id_null_site_uniq 部分唯一索引；有重复拒绝建索引并报明细，绝不自动删数据。
 * @param db 数据库连接
 */
export async function migrateEventsNullSiteIdempotency(db: Db): Promise<void> {
  // 1) 存量重复探测：有重复则拒绝建索引并报明细，绝不自动删数据。
  const duplicates = await queryRows(db, DUPLICATE_PROBE_SQL);
  if (duplicates.length > 0) {
    const preview = duplicates.slice(0, 3)
      .map((r) => {
        const row = r as unknown as DuplicateGroup;
        return `(kind=${String(row.kind)}, event_id=${String(row.event_id)}, n=${String(row.n)})`;
      })
      .join(", ");
    throw new Error(
      `[events-null-site] 检测到 ${duplicates.length} 组存量重复（site_id IS NULL），拒绝建唯一索引；` +
      `请先导出快照并由人工判断保留，迁移不会自动删数据。前 3 组：${preview}`,
    );
  }
  // 2) 无重复才建索引（CREATE UNIQUE INDEX 与探测同事务，见 schema-migrations.ts 的 withMigrationTransaction）。
  await execDdl(db, CREATE_INDEX_DDL);
}

/** 回滚：只删本迁移新建的索引，不触碰任何数据。 */
export async function rollbackEventsNullSiteIdempotency(db: Db): Promise<void> {
  await execDdl(db, DROP_INDEX_DDL);
}
