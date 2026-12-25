import { toPgSql } from "../repository/dialect.ts";
import type { DbRow } from "../driver.ts";
import type { MigrationDb } from "../migrate.ts";

/** 把 sites.created_at 里的非数值存量值归一成 epoch 毫秒（自 migrate.ts 拆分，行数棘轮治理）。 */
export async function normalizeSiteCreatedAt(db: MigrationDb): Promise<number> {
  let fixed = 0;
  const isSqlite = db.dialect !== "pg" && !!db.sqlite;
  const read = async (sql: string): Promise<DbRow[]> => {
    if (isSqlite && db.sqlite) {
      const raw: unknown = db.sqlite.prepare(sql).all();
      return (raw && typeof (raw as Promise<unknown>).then === "function" ? await raw : raw) as DbRow[];
    }
    if (db.pg) return (await db.pg.query(toPgSql(sql), [])).rows as DbRow[];
    throw new Error("数据迁移需要可用的 SQLite 或 PostgreSQL 连接");
  };
  const write = async (sql: string, params: unknown[]): Promise<void> => {
    if (isSqlite && db.sqlite) {
      const raw: unknown = db.sqlite.prepare(sql).run(...params);
      if (raw && typeof (raw as Promise<unknown>).then === "function") await raw;
      return;
    }
    if (!db.pg) throw new Error("数据迁移需要可用的 SQLite 或 PostgreSQL 连接");
    await db.pg.query(toPgSql(sql), params);
  };
  const where = isSqlite
    ? "WHERE created_at IS NULL OR typeof(created_at) <> 'integer'"
    : "WHERE created_at IS NULL";
  const rows = await read(`SELECT id, created_at FROM sites ${where}`);
  if (rows.length === 0) return 0;
  for (const row of rows) {
    const raw = row.created_at;
    const asNumber = Number(raw);
    let epoch: number | null = null;
    if (Number.isFinite(asNumber) && asNumber > 0) {
      epoch = asNumber;
    } else {
      const parsed = Date.parse(String(raw ?? "").replace(" ", "T"));
      if (Number.isFinite(parsed)) epoch = parsed;
    }
    if (epoch === null) epoch = Date.now();
    if (Number(raw) === epoch) continue;
    await write("UPDATE sites SET created_at = ? WHERE id = ?", [epoch, row.id]);
    fixed += 1;
  }
  if (fixed > 0) {
    console.info(`[migrate] normalizeSiteCreatedAt 完成：修正 ${fixed} 行非数值 created_at`);
  }
  return fixed;
}
