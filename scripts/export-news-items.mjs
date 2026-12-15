#!/usr/bin/env node
/**
 * news_items / exam_follows 全量导出工具（2026-12-14，部署断层拆雷）。
 *
 * 背景：迁移 20261211_drop_useless_features 随新 main 部署、服务启动即
 * DROP news_items 与 exam_follows。迁移头注要求「部署前先跑
 * export-news-items.mjs 导出存档」，但该工具此前不存在，部署被单点阻塞。
 * 本脚本即该工具；迁移侧守卫（drop-useless-20261211.ts）认本脚本落盘的
 * 导出记录，或显式开关 NAVHUB_ALLOW_DROP_USELESS_20261211=1。
 *
 * 用法：
 *   node scripts/export-news-items.mjs [--db <sqlite 路径>] [--out <目录>]
 *   node scripts/export-news-items.mjs [--url <postgres://...>] [--out <目录>]
 *
 * 方言判定：--url 或 NAVHUB_DATABASE_URL 存在 → PostgreSQL（pg 驱动，
 * 从 packages/store 解析）；否则 SQLite（better-sqlite3 只读打开），
 * 路径顺序 --db > NAVHUB_SQLITE_PATH > NAVHUB_DB_PATH > ./data/navhub.db。
 *
 * 产物（默认目录 data/exports/news-items/）：
 *   news-items-export-<时间戳>.json        全量行数据 + 列名 + 行数 + 载荷校验和
 *   news-items-export-<时间戳>.json.sha256 文件级 sha256（sha256sum 格式）
 *   news-items-export-record.json          稳定路径的导出记录（迁移守卫读它：
 *                                          NAVHUB_NEWS_ITEMS_EXPORT_RECORD 指向此文件）
 *
 * 口径：
 *   - 表不存在不算失败：记录 exists=false / rowCount=0（新库或已删表后重跑
 *     幂等成功）；数据库文件不存在 / 连不上 / 写盘或自检失败 → 非零退出。
 *   - 导出后立即回读自检：行数与载荷校验和对不上即失败，绝不留一份
 *     「看起来导出了」的坏文件冒充回滚凭据。
 *   - 只读打开源库，绝不写源库；连接串不进产物（只记方言与表名行数）。
 *   - 可重跑：每次生成新时间戳文件，导出记录指向最新一份。
 */
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const storeRequire = createRequire(path.join(ROOT, "packages/store/package.json"));

export const EXPORT_TABLES = ["news_items", "exam_follows"];
export const RECORD_KIND = "news-items-export-record";
export const RECORD_FILENAME = "news-items-export-record.json";

export function parseArgs(argv) {
  const args = { db: null, url: null, out: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--db") args.db = argv[++i] ?? null;
    else if (a === "--url") args.url = argv[++i] ?? null;
    else if (a === "--out") args.out = argv[++i] ?? null;
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error(`未知参数: ${a}（--help 查看用法）`);
  }
  return args;
}

/** 行值归一：bigint/Date/Buffer 转 JSON 可表示形态，键序排序保证校验和跨方言稳定。 */
export function normalizeRow(row) {
  const out = {};
  for (const key of Object.keys(row).sort()) {
    const v = row[key];
    if (typeof v === "bigint") out[key] = v.toString();
    else if (v instanceof Date) out[key] = v.toISOString();
    else if (Buffer.isBuffer(v)) out[key] = { __buffer_base64: v.toString("base64") };
    else out[key] = v ?? null;
  }
  return out;
}

/** 载荷校验和：只覆盖 tables 内容（不含导出时间），同数据重跑校验和一致。 */
export function payloadChecksum(tables) {
  return createHash("sha256").update(JSON.stringify(tables)).digest("hex");
}

export function buildPayload({ dialect, exportedAt, tables }) {
  return {
    kind: "news-items-export",
    version: 1,
    exportedAt,
    dialect,
    tables,
    checksum: payloadChecksum(tables),
  };
}

/** 回读自检：行数、载荷校验和、文件级 sha256 三者全对才算导出成功。 */
export function verifyExportFile(filePath, expectedSha256) {
  const raw = readFileSync(filePath);
  const sha256 = createHash("sha256").update(raw).digest("hex");
  if (expectedSha256 && sha256 !== expectedSha256) {
    throw new Error(`导出文件 sha256 不符: 期望 ${expectedSha256}，实测 ${sha256}`);
  }
  const payload = JSON.parse(raw.toString("utf8"));
  if (payload.kind !== "news-items-export") throw new Error("导出文件 kind 不符");
  if (payloadChecksum(payload.tables) !== payload.checksum) {
    throw new Error("导出载荷校验和不符（文件已损坏或被改动）");
  }
  for (const table of EXPORT_TABLES) {
    const entry = payload.tables?.[table];
    if (!entry || entry.rowCount !== entry.rows.length) {
      throw new Error(`导出行数自检失败: ${table}`);
    }
  }
  return { payload, sha256 };
}

function emptyTable() {
  return { exists: false, columns: [], rowCount: 0, rows: [] };
}

function exportSqlite(dbPath) {
  if (!existsSync(dbPath)) {
    throw new Error(`数据库不存在: ${dbPath}（或用 --db 指定路径）`);
  }
  let Database;
  try {
    Database = storeRequire("better-sqlite3");
  } catch (err) {
    throw new Error(`无法加载 better-sqlite3（请先在仓库根执行 pnpm install）: ${err.message}`);
  }
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const tables = {};
    for (const table of EXPORT_TABLES) {
      const found = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table);
      if (!found) {
        tables[table] = emptyTable();
        continue;
      }
      const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      const order = columns.includes("id") ? " ORDER BY id" : "";
      const rows = db.prepare(`SELECT * FROM ${table}${order}`).all().map(normalizeRow);
      tables[table] = { exists: true, columns, rowCount: rows.length, rows };
    }
    return tables;
  } finally {
    db.close();
  }
}

async function exportPg(url) {
  let pg;
  try {
    pg = storeRequire("pg");
  } catch (err) {
    throw new Error(`无法加载 pg（请先在仓库根执行 pnpm install）: ${err.message}`);
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const tables = {};
    for (const table of EXPORT_TABLES) {
      const reg = await client.query("SELECT to_regclass($1) AS t", [`public.${table}`]);
      if (!reg.rows[0]?.t) {
        tables[table] = emptyTable();
        continue;
      }
      const cols = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position",
        [table],
      );
      const columns = cols.rows.map((r) => r.column_name);
      const order = columns.includes("id") ? " ORDER BY id" : "";
      const res = await client.query(`SELECT * FROM ${table}${order}`);
      const rows = res.rows.map(normalizeRow);
      tables[table] = { exists: true, columns, rowCount: rows.length, rows };
    }
    return tables;
  } finally {
    await client.end().catch(() => {});
  }
}

function atomicWrite(filePath, content) {
  const tmp = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tmp, content);
  renameSync(tmp, filePath);
}

/**
 * 执行一次导出并落盘三件套。返回 { file, recordPath, sha256, tables }。
 * 失败抛错（CLI 层转非零退出），不留半成品记录。
 */
export async function runExport({ db = null, url = null, out = null, env = process.env, now = new Date() } = {}) {
  const pgUrl = url ?? (db ? null : env.NAVHUB_DATABASE_URL ?? null);
  const dialect = pgUrl ? "pg" : "sqlite";
  const tables = pgUrl
    ? await exportPg(pgUrl)
    : exportSqlite(path.resolve(ROOT, db ?? env.NAVHUB_SQLITE_PATH ?? env.NAVHUB_DB_PATH ?? "data/navhub.db"));

  const exportedAt = now.toISOString();
  const payload = buildPayload({ dialect, exportedAt, tables });
  const outDir = path.resolve(ROOT, out ?? "data/exports/news-items");
  mkdirSync(outDir, { recursive: true });

  const stamp = exportedAt.replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
  const file = path.join(outDir, `news-items-export-${stamp}.json`);
  const content = `${JSON.stringify(payload, null, 2)}\n`;
  atomicWrite(file, content);
  const sha256 = createHash("sha256").update(content).digest("hex");
  atomicWrite(`${file}.sha256`, `${sha256}  ${path.basename(file)}\n`);

  // 回读自检通过后才写导出记录：记录存在 = 导出真的可用，迁移守卫据此放行。
  verifyExportFile(file, sha256);

  const record = {
    kind: RECORD_KIND,
    version: 1,
    exportedAt,
    dialect,
    file: path.basename(file),
    sha256,
    checksum: payload.checksum,
    tables: Object.fromEntries(
      EXPORT_TABLES.map((t) => [t, { exists: tables[t].exists, rowCount: tables[t].rowCount }]),
    ),
  };
  const recordPath = path.join(outDir, RECORD_FILENAME);
  atomicWrite(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  return { file, recordPath, sha256, checksum: payload.checksum, dialect, tables };
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  if (args.help) {
    console.log("用法: node scripts/export-news-items.mjs [--db <sqlite 路径> | --url <postgres://...>] [--out <目录>]");
    return;
  }
  try {
    const result = await runExport(args);
    for (const table of EXPORT_TABLES) {
      const entry = result.tables[table];
      console.log(`${table}: ${entry.exists ? `${entry.rowCount} 行` : "表不存在（记 0 行）"}`);
    }
    console.log(`导出文件: ${result.file}`);
    console.log(`sha256:   ${result.sha256}`);
    console.log(`导出记录: ${result.recordPath}`);
    console.log("部署时二选一放行删表迁移：");
    console.log(`  NAVHUB_NEWS_ITEMS_EXPORT_RECORD=${result.recordPath}`);
    console.log("  或 NAVHUB_ALLOW_DROP_USELESS_20261211=1（明确接受删表）");
  } catch (err) {
    console.error(`导出失败: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();
