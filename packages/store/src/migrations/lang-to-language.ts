/**
 * 归一 site_facets 的 lang 键；往返范围由本次实际迁移的主键逐行记录。
 *
 * SQLite 的迁移事务持有写锁；PG 另外短锁 site_facets，避免普通写入穿过预检与归一。
 * 目标行被删除或改键时，外键将来源记录标为失效；即使事后同键重建也不猜归属。
 */
import type { DbRow } from "../driver.ts";
import { type MigrationDb, withMigrationTransaction } from "../migrate.ts";
import { toPgSql } from "../repository/dialect.ts";

export const LEGACY_LANG_TO_LANGUAGE_VERSION = "20261218_lang_to_language";
export const LANG_TO_LANGUAGE_VERSION = "20261218_lang_to_language_v2";

const JOURNAL = "_site_facets_lang_v2_provenance";
const LEDGER = "_schema_migrations";

const SOURCE_CONFLICT_SQL = `SELECT 1 FROM site_facets a JOIN site_facets b
  ON b.site_id = a.site_id AND b.facet_value = a.facet_value AND b.facet_key = 'language'
  WHERE a.facet_key = 'lang' LIMIT 1`;

function access(db: MigrationDb) {
  const sqlite = db.dialect === "sqlite" ? db.sqlite : undefined;
  const pg = db.dialect === "pg" ? db.pg : undefined;
  if (!pg && !sqlite) throw new Error("[lang→language] 需要 SQLite 或 PostgreSQL 迁移连接");

  return {
    async read(sql: string, params: unknown[] = []): Promise<DbRow[]> {
      if (sqlite) return (await sqlite.prepare(sql).all(...params)) as DbRow[];
      return (await pg!.query(toPgSql(sql), params)).rows as DbRow[];
    },
    async write(sql: string): Promise<number> {
      if (sqlite) return Number((await sqlite.prepare(sql).run() as { changes: number }).changes);
      return (await pg!.query(sql)).rowCount ?? 0;
    },
    async exec(sql: string): Promise<void> {
      if (sqlite) await sqlite.exec(sql);
      else await pg!.query(sql);
    },
  };
}

async function tableExists(db: MigrationDb, name: string): Promise<boolean> {
  const sql = db.dialect === "pg"
    ? "SELECT 1 WHERE to_regclass(?) IS NOT NULL"
    : "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?";
  return (await access(db).read(sql, [name])).length > 0;
}

async function guardFacetWrites(db: MigrationDb): Promise<void> {
  const sql = access(db);
  if (db.dialect === "pg") {
    // advisory lock 只约束其他迁移；不排队等业务写入结束，留待运维窗口复跑。
    await sql.exec("LOCK TABLE site_facets IN SHARE ROW EXCLUSIVE MODE NOWAIT");
  } else if (Number((await sql.read("PRAGMA foreign_keys"))[0]?.foreign_keys) !== 1) {
    throw new Error("[lang→language] SQLite 外键关闭，无法保证来源记录，拒绝迁移或回滚");
  }
}

export async function migrateLangToLanguage(db: MigrationDb): Promise<{ changed: number; deferred?: true }> {
  return withMigrationTransaction(db, async (tx) => {
    const sql = access(tx);
    if (await tableExists(tx, LEDGER) &&
        (await sql.read(`SELECT 1 FROM ${LEDGER} WHERE version = ?`, [LEGACY_LANG_TO_LANGUAGE_VERSION])).length > 0) {
      // 旧版没有来源记录；既不补造历史，也不改旧台账。启动可继续，新的迁移仍未登记。
      return { changed: 0, deferred: true };
    }
    if (await tableExists(tx, JOURNAL)) return { changed: 0 };
    await guardFacetWrites(tx);

    if ((await sql.read(SOURCE_CONFLICT_SQL)).length > 0) {
      throw new Error("[lang→language] 同站同值同时存在 lang 与 language 分面（主键冲突），拒绝迁移；请先人工消歧");
    }

    await sql.exec(`CREATE TABLE ${JOURNAL} (
      site_id TEXT NOT NULL, facet_value TEXT NOT NULL,
      live_site_id TEXT, live_facet_key TEXT, live_facet_value TEXT,
      PRIMARY KEY (site_id, facet_value),
      FOREIGN KEY (live_site_id, live_facet_key, live_facet_value)
        REFERENCES site_facets(site_id, facet_key, facet_value)
        ON UPDATE SET NULL ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED
    )`);
    await sql.exec(`CREATE INDEX ${JOURNAL}_live_idx
      ON ${JOURNAL}(live_site_id, live_facet_key, live_facet_value)`);
    // 外键在提交时检查；来源记录、实际更新与版本台账要么一起提交，要么一起撤销。
    const captured = await sql.write(`INSERT INTO ${JOURNAL}
      (site_id, facet_value, live_site_id, live_facet_key, live_facet_value)
      SELECT site_id, facet_value, site_id, 'language', facet_value FROM site_facets WHERE facet_key = 'lang'`);
    const changed = await sql.write("UPDATE site_facets SET facet_key = 'language' WHERE facet_key = 'lang'");
    if (changed !== captured) throw new Error("[lang→language] 写入数与来源记录不一致，已拒绝迁移");
    return { changed };
  });
}

export async function rollbackLangToLanguage(db: MigrationDb): Promise<{ changed: number }> {
  return withMigrationTransaction(db, async (tx) => {
    const sql = access(tx);
    if (!await tableExists(tx, JOURNAL)) {
      throw new Error("[lang→language] 缺少可信来源记录，拒绝逆迁历史数据");
    }
    await guardFacetWrites(tx);
    const invalid = await sql.read(`SELECT 1 FROM ${JOURNAL} j LEFT JOIN site_facets f
      ON f.site_id = j.live_site_id AND f.facet_key = j.live_facet_key AND f.facet_value = j.live_facet_value
      WHERE f.site_id IS NULL OR f.site_id <> j.site_id OR f.facet_key <> 'language' OR f.facet_value <> j.facet_value
      LIMIT 1`);
    if (invalid.length > 0) throw new Error("[lang→language] 本批归一行已变动，拒绝回滚整批");

    const conflict = await sql.read(`SELECT 1 FROM ${JOURNAL} j JOIN site_facets f
      ON f.site_id = j.site_id AND f.facet_key = 'lang' AND f.facet_value = j.facet_value LIMIT 1`);
    if (conflict.length > 0) throw new Error("[lang→language] 已存在新的同键 lang 分面，拒绝回滚整批");

    const expected = Number((await sql.read(`SELECT COUNT(*) AS n FROM ${JOURNAL}`))[0]?.n);
    const changed = await sql.write(`UPDATE site_facets SET facet_key = 'lang' WHERE facet_key = 'language'
      AND EXISTS (SELECT 1 FROM ${JOURNAL} j
        WHERE j.site_id = site_facets.site_id AND j.facet_value = site_facets.facet_value)`);
    if (changed !== expected) throw new Error("[lang→language] 回滚数与来源记录不一致，已拒绝回滚");
    await sql.exec(`DROP TABLE ${JOURNAL}`);
    return { changed };
  });
}
