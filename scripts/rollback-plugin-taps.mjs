#!/usr/bin/env node
/**
 * P14-C2 回滚：把 plugin_taps 表重建回旧 Blob 形态
 * （system_states['plugins:taps'] JSON 数组），供切回旧代码时直接读取。
 *
 * 用法：
 *   node scripts/rollback-plugin-taps.mjs [--db <path>] [--dry-run]
 *
 * 默认从仓库根运行；数据库路径解析顺序：--db > NAVHUB_SQLITE_PATH > NAVHUB_DB_PATH > ./data/navhub.db。
 *
 * 回滚规则（与启动迁移互逆）：
 *   - 按 created_at 升序导出全部行，字段形态与旧 Blob 条目一致
 *     （description/lastSyncedAt 为空时省略键，与旧创建路径同形）；
 *   - 只写 system_states 的 plugins:taps 键，不删表、不动备份键：
 *     回滚是「切旧代码」不是「删新数据」，再切回新代码时启动迁移按 id 去重；
 *   - --dry-run 只打印将写入的 JSON，不落库。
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
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const storeRequire = createRequire(path.join(ROOT, "packages/store/package.json"));
const Database = storeRequire("better-sqlite3");

// 解析命令行参数：--db/--dry-run；未知参数报错退出
function parseArgs(argv) {
  const args = { db: null, dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--db") args.db = argv[++i];
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--help" || a === "-h") {
      console.info("用法: node scripts/rollback-plugin-taps.mjs [--db <path>] [--dry-run]");
      process.exit(0);
    } else {
      console.error("未知参数: " + a);
      process.exit(1);
    }
  }
  return args;
}

const args = parseArgs(process.argv);
const dbPath = path.resolve(args.db || process.env.NAVHUB_SQLITE_PATH || process.env.NAVHUB_DB_PATH || path.join(ROOT, "data/navhub.db"));

if (!existsSync(dbPath)) {
  console.error("数据库文件不存在: " + dbPath);
  process.exit(1);
}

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
  const blob = rows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    url: String(row.url),
    ...(row.description ? { description: String(row.description) } : {}),
    enabled: Number(row.enabled ?? 1) !== 0,
    pluginCount: Number(row.plugin_count ?? 0),
    ...(row.last_synced_at != null ? { lastSyncedAt: Number(row.last_synced_at) } : {}),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  }));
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
} finally {
  db.close();
}
