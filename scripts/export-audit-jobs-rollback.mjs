#!/usr/bin/env node
/**
 * P14-B 回滚导出：把 jobs 表中未终态的 plugin_audit 任务导出回旧文件队列形态
 * （data/audit-jobs.json，{version:1, jobs:[...]}），供切回旧代码时续跑。
 *
 * 用法：
 *   node scripts/export-audit-jobs-rollback.mjs [--db <path>] [--out <path>]
 *
 * 默认从仓库根运行；数据库路径解析顺序：--db > NAVHUB_SQLITE_PATH > NAVHUB_DB_PATH > ./data/navhub.db。
 * 输出路径：--out > NAVHUB_AUDIT_QUEUE_PATH > ./data/audit-jobs.json。
 *
 * 导出规则（与启动迁移互逆）：
 *   - 只导出未终态（pending/running/cancelling/retrying）；终态任务旧代码本就不需要；
 *   - running/cancelling 导出为 pending（旧代码启动时 recoverStale 也会这么做，
 *     直接写 pending 免去等 stale 窗口）；cursor/results/attempt 原样保留，
 *     旧 worker 从 cursor 续跑，已测 URL 不重测；
 *   - 导出后不删 jobs 行：回滚是「切旧代码」不是「删新数据」，切回来时
 *     启动迁移会按 dedupe_key/同 id 去重，不会重复导入。
 *
 * PG 部署：本脚本只处理 SQLite 文件库。PG 请用等价查询导出后自行组装 JSON：
 *   SELECT id, payload, status, created_at, updated_at FROM jobs
 *   WHERE kind='plugin_audit' AND status IN ('pending','running','cancelling','retrying');
 *
 * 退出码：0 成功；1 失败。供回滚演练 / 人工使用。
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const storeRequire = createRequire(path.join(ROOT, "packages/store/package.json"));
const Database = storeRequire("better-sqlite3");

// 解析命令行参数：--db/--out；未知参数报错退出
function parseArgs(argv) {
  const args = { db: null, out: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--db") args.db = argv[++i];
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--help" || a === "-h") {
      console.info("用法: node scripts/export-audit-jobs-rollback.mjs [--db <path>] [--out <path>]");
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
const outPath = path.resolve(args.out || process.env.NAVHUB_AUDIT_QUEUE_PATH || path.join(ROOT, "data/audit-jobs.json"));

if (!existsSync(dbPath)) {
  console.error("数据库文件不存在: " + dbPath);
  process.exit(1);
}

const db = new Database(dbPath, { readonly: true });
let rows;
try {
  rows = db.prepare(
    "SELECT id, payload, status, error, created_at, updated_at, next_run_at FROM jobs " +
      "WHERE kind = 'plugin_audit' AND status IN ('pending', 'running', 'cancelling', 'retrying') " +
      "ORDER BY created_at ASC",
  ).all();
} finally {
  db.close();
}

const jobs = [];
for (const row of rows) {
  let payload = null;
  try {
    payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
  } catch {
    payload = null;
  }
  if (!payload || typeof payload.slug !== "string" || !Array.isArray(payload.urls)) {
    console.warn("跳过 payload 不合法的任务: " + row.id);
    continue;
  }
  jobs.push({
    id: String(row.id),
    slug: payload.slug,
    idempotencyKey: typeof payload.idempotencyKey === "string" ? payload.idempotencyKey : "",
    urls: payload.urls,
    // 未终态一律导出为 pending：旧 worker 认领后从 cursor 续跑
    state: "pending",
    progress: payload.progress ?? { cursor: 0, total: payload.urls.length, ok: 0, blocked: 0, suspicious: 0, broken: 0 },
    results: Array.isArray(payload.results) ? payload.results : payload.urls.map(() => null),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    attempt: Number(payload.attempt ?? 0),
    ...(row.next_run_at ? { nextRunAt: Number(row.next_run_at) } : {}),
    ...(row.error ? { error: String(row.error).slice(0, 300) } : {}),
  });
}

mkdirSync(path.dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify({ version: 1, jobs }, null, 2) + "\n", "utf8");
console.info(`已导出 ${jobs.length} 个未终态审计任务 -> ${outPath}`);
