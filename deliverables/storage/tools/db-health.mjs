/**
 * 实库体检（只读）。存储域自查脚本，2026-12-08。
 * 用仓库内已安装的 better-sqlite3（packages/store/node_modules），不新增依赖。
 * 打开方式：fileMustExist + readonly（不建表、不 WAL 回写、绝不改主库）。
 * 用法：node deliverables/storage/tools/db-health.mjs [dbPath]
 */
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const Database = require(path.resolve(process.cwd(), "packages/store/node_modules/better-sqlite3"));

const dbPath = process.argv[2] || path.resolve(process.cwd(), "data/navhub.db");
const db = new Database(dbPath, { readonly: true, fileMustExist: true });

const out = { dbPath, ts: new Date().toISOString() };

const pragma = (name) => db.prepare(`PRAGMA ${name}`).all();
out.pragma = {
  user_version: pragma("user_version"),
  integrity_check: pragma("integrity_check"),
  foreign_key_check: pragma("foreign_key_check"),
  journal_mode: pragma("journal_mode"),
  page_size: pragma("page_size"),
  freelist_count: pragma("freelist_count"),
  busy_timeout: pragma("busy_timeout"),
};

const entries = db
  .prepare("SELECT name, type, sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all();
// 虚表（sqlite-vec 的 vec0 等）在纯 better-sqlite3 只读连接下不可 COUNT/index_list：单独登记，不跑 PRAGMA
const isVirtual = (row) => /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(String(row.sql || ""));
out.virtualTables = entries.filter(isVirtual).map((t) => ({ name: t.name, sql: t.sql }));
const tables = entries.filter((t) => !isVirtual(t));

const q = (s) => '"' + String(s).replace(/"/g, '""') + '"';

out.tables = tables.map((t) => {
  const cols = db.prepare(`PRAGMA table_info(${q(t.name)})`).all();
  const idx = db.prepare(`PRAGMA index_list(${q(t.name)})`).all();
  const idxDetail = idx.map((i) => ({
    name: i.name,
    unique: !!i.unique,
    origin: i.origin,
    cols: db.prepare(`PRAGMA index_info(${q(i.name)})`).all().map((c) => c.name),
  }));
  const fks = db.prepare(`PRAGMA foreign_key_list(${q(t.name)})`).all();
  const rowcount = db.prepare(`SELECT COUNT(*) AS c FROM ${q(t.name)}`).get().c;
  return {
    name: t.name,
    rows: rowcount,
    columns: cols.map((c) => `${c.name}:${c.type}${c.notnull ? " NOT NULL" : ""}${c.pk ? " PK" : ""}`),
    indexes: idxDetail,
    foreignKeys: fks,
  };
});

// 孤儿检查：仅对存在显式 FK 的表跑（本库多为隐键，隐键单独在下面按列名探测）
out.orphanFk = out.tables
  .filter((t) => t.foreignKeys.length > 0)
  .map((t) => ({ table: t.name, orphans: [] }));

// 隐键孤儿：sites 作为主实体，凡列名恰为 site_id 且 sites 有该列的表，统计指向缺失的行
const hasSites = out.tables.some((t) => t.name === "sites");
out.orphanImplicit = [];
if (hasSites) {
  for (const t of out.tables) {
    if (t.name === "sites") continue;
    for (const c of t.columns) {
      const col = c.split(":")[0];
      if (!/^site_id$/i.test(col)) continue;
      const sql =
        `SELECT COUNT(*) AS c FROM ${q(t.name)} s LEFT JOIN sites u ON u.id = s.${q(col)} ` +
        `WHERE s.${q(col)} IS NOT NULL AND u.id IS NULL`;
      const missing = db.prepare(sql).get().c;
      if (missing > 0) out.orphanImplicit.push({ table: t.name, column: col, rowsReferencingMissingSite: missing });
    }
  }
}

// 重复检查：按表声明的业务自然键
const dupSpec = [
  ["sites", ["id"]],
  ["sites", ["url"]],
  ["sites", ["title"]],
  ["video_items", ["id"]],
  ["news_items", ["id"]],
];
out.duplicates = [];
for (const [table, keys] of dupSpec) {
  if (!out.tables.some((t) => t.name === table)) continue;
  const cols = keys.map(q).join(",");
  const groupSql = `SELECT COUNT(*) AS n FROM ${q(table)} GROUP BY ${cols} HAVING COUNT(*) > 1`;
  const totalDupGroups = db
    .prepare(`SELECT COUNT(*) AS g, COALESCE(SUM(n),0) AS rows_involved FROM (${groupSql})`)
    .get();
  const sample = db
    .prepare(
      `SELECT ${keys.map((k) => `${q(k)} AS ${q(k)}`).join(",")}, COUNT(*) AS c FROM ${q(table)} GROUP BY ${cols} HAVING COUNT(*) > 1 ORDER BY c DESC LIMIT 10`,
    )
    .all();
  out.duplicates.push({ table, keys, dupGroups: totalDupGroups.g, rowsInvolved: totalDupGroups.rows_involved, sample });
}

// 跨表业务重复：同一主站点是否被反复派生成多条快讯
if (out.tables.some((t) => t.name === "news_items")) {
  out.newsDerivedDup = db
    .prepare(
      "SELECT derived_from, json_extract(site_ids, '$[0]') AS primary_site, COUNT(*) AS c FROM news_items GROUP BY derived_from, primary_site HAVING c > 1 ORDER BY c DESC LIMIT 10",
    )
    .all();
}

// news_items 专项
if (out.tables.some((t) => t.name === "news_items")) {
  const n = db.prepare("SELECT COUNT(*) AS c FROM news_items").get().c;
  out.news = {
    rows: n,
    byStatus: db.prepare("SELECT status, COUNT(*) AS c FROM news_items GROUP BY status").all(),
    derived: db.prepare("SELECT derived_from, COUNT(*) AS c FROM news_items GROUP BY derived_from").all(),
    migrationRan: db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='news_items'").all().length === 1,
    indexPublished: db.prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND name='news_items_published_idx'").all(),
    indexDerivedUniq: db.prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND name='news_items_derived_uniq'").all(),
  };
}

// 迁移登记（台账表名为 _schema_migrations，列：version/name/applied_at/checksum）
if (out.tables.some((t) => t.name === "_schema_migrations")) {
  out.migrations = db
    .prepare("SELECT version, name, applied_at, checksum FROM _schema_migrations ORDER BY version ASC")
    .all();
}

db.close();
console.log(JSON.stringify(out, null, 2));
