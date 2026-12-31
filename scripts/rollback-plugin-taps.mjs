#!/usr/bin/env node
/**
 * P14-C2 回滚：把 plugin_taps 表重建回旧 Blob 形态
 * （system_states['plugins:taps'] JSON 数组），供切回旧代码时直接读取。
 *
 * 用法：
 *   node scripts/rollback-plugin-taps.mjs [--db <path>] [--dry-run]
 *
 * 默认从仓库根运行；数据库路径解析顺序：--db > NAVHUB_SQLITE_PATH > NAVHUB_DB_PATH > ./data/navhub.db。
 * 显式给了 --db 就只用它：缺值/空串/后跟另一个参数一律报错退出，
 * 绝不静默回落到 env/默认库（变量未展开时写错库且报成功是最坏结果）。
 *
 * 回滚规则（与启动迁移互逆）：
 *   - 按 created_at 升序导出全部行，字段形态与旧 Blob 条目一致
 *     （description/lastSyncedAt 为空时省略键，与旧创建路径同形）；
 *   - 只写 system_states 的 plugins:taps 键，不删表、不动备份键：
 *     回滚是「切旧代码」不是「删新数据」，再切回新代码时启动迁移按 id 去重；
 *   - --dry-run 只打印将写入的 JSON，不落库；
 *   - 脏行（enabled 非 0/1、数值字段非有限数、id/name/url 非非空字符串）
 *     整脚本 fail-closed 报错、不落库：回滚工具宁可失败不可写坏 Blob
 *     （SQLite INTEGER 列可存 TEXT，Number('abc')=NaN 会静默启用已禁用源、
 *     并经 JSON.stringify 把 NaN 落成 null）。
 *
 * PG 部署：本脚本只处理 SQLite 文件库。PG 请用等价查询导出后自行组装 JSON：
 *   SELECT id, name, url, description, enabled, plugin_count, last_synced_at,
 *          created_at, updated_at FROM plugin_taps ORDER BY created_at, id;
 *
 * 退出码：0 成功；1 失败。供回滚演练 / 人工使用。
 */
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 解析命令行参数：--db/--dry-run；未知参数与 --db 缺值都抛错（fail-closed）
export function parseArgs(argv) {
  const args = { db: null, dryRun: false, help: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--db") {
      const value = argv[i + 1];
      if (value === undefined || value.trim() === "" || value.startsWith("--")) {
        throw new Error("--db 缺少路径值：显式指定数据库时必须给非空路径，不回落到 env/默认库");
      }
      args.db = value;
      i++;
    } else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error("未知参数: " + a);
  }
  return args;
}

// 数据库路径解析：显式 --db 优先且只用它；未给才走 env → 默认库
export function resolveDbPath(args, env = process.env) {
  const chosen = args.db || env.NAVHUB_SQLITE_PATH || env.NAVHUB_DB_PATH || path.join(ROOT, "data/navhub.db");
  return path.resolve(chosen);
}

function finiteNumber(value, field, fallback) {
  if (value == null) {
    if (fallback !== undefined) return fallback;
    throw new Error(`plugin_taps 行字段 ${field} 为空，拒绝回滚写坏 Blob`);
  }
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(`plugin_taps 行字段 ${field} 非有限数（${JSON.stringify(value)}），拒绝回滚写坏 Blob`);
  }
  return n;
}

function nonEmptyString(value, field) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`plugin_taps 行字段 ${field} 非非空字符串（${JSON.stringify(value)}），拒绝回滚写坏 Blob`);
  }
  return value;
}

// 单行 → 旧 Blob 条目；脏行抛错，调用方在落库前整批校验
export function mapTapRow(row) {
  const enabledRaw = row.enabled ?? 1;
  const enabledNum = typeof enabledRaw === "boolean" ? (enabledRaw ? 1 : 0) : Number(enabledRaw);
  if (enabledNum !== 0 && enabledNum !== 1) {
    throw new Error(`plugin_taps 行字段 enabled 非 0/1（${JSON.stringify(row.enabled)}），拒绝回滚写坏 Blob`);
  }
  if (row.description != null && row.description !== "" && typeof row.description !== "string") {
    throw new Error(`plugin_taps 行字段 description 非字符串（${JSON.stringify(row.description)}），拒绝回滚写坏 Blob`);
  }
  return {
    id: nonEmptyString(row.id, "id"),
    name: nonEmptyString(row.name, "name"),
    url: nonEmptyString(row.url, "url"),
    ...(row.description ? { description: row.description } : {}),
    enabled: enabledNum !== 0,
    pluginCount: finiteNumber(row.plugin_count, "plugin_count", 0),
    ...(row.last_synced_at != null ? { lastSyncedAt: finiteNumber(row.last_synced_at, "last_synced_at") } : {}),
    createdAt: finiteNumber(row.created_at, "created_at", 0),
    updatedAt: finiteNumber(row.updated_at, "updated_at", 0),
  };
}

export function buildBlob(rows) {
  return rows.map(mapTapRow);
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  if (args.help) {
    console.info("用法: node scripts/rollback-plugin-taps.mjs [--db <path>] [--dry-run]");
    return;
  }
  const dbPath = resolveDbPath(args);
  if (!existsSync(dbPath)) {
    console.error("数据库文件不存在: " + dbPath);
    process.exit(1);
  }
  const storeRequire = createRequire(path.join(ROOT, "packages/store/package.json"));
  const Database = storeRequire("better-sqlite3");
  const db = new Database(dbPath, { readonly: args.dryRun });
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plugin_taps'").get();
    if (!table) {
      console.error("plugin_taps 表不存在：该库尚未跑过 P14-C2 迁移，无需回滚");
      process.exit(1);
    }
    const rows = db
      .prepare(
        "SELECT id, name, url, description, enabled, plugin_count, last_synced_at, created_at, updated_at FROM plugin_taps ORDER BY created_at ASC, id ASC",
      )
      .all();
    // 整批校验在落库前完成：任一脏行抛错则不写任何东西
    const blob = buildBlob(rows);
    const serialized = JSON.stringify(blob);
    if (args.dryRun) {
      console.info(`[dry-run] 将写入 system_states['plugins:taps'] 共 ${blob.length} 条：`);
      console.info(serialized);
    } else {
      db.prepare(
        "INSERT INTO system_states (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      ).run("plugins:taps", serialized, Date.now());
      console.info(`已回滚 ${blob.length} 条订阅源到 system_states['plugins:taps']（表数据未动）`);
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
