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
 * --db/--out 一旦出现就必须带非空路径值：缺值/空串/后跟另一个参数一律报错退出，
 * 绝不静默回落 env/默认路径（回滚演练里写错目标文件比直接失败危险得多）。
 *
 * 导出规则（与启动迁移互逆）：
 *   - 只导出未终态（pending/running/cancelling/retrying）；终态任务旧代码本就不需要；
 *   - running/cancelling 导出为 pending（旧代码启动时 recoverStale 也会这么做，
 *     直接写 pending 免去等 stale 窗口）；cursor/results/attempt 原样保留，
 *     旧 worker 从 cursor 续跑，已测 URL 不重测；
 *   - 导出后不删 jobs 行：回滚是「切旧代码」不是「删新数据」，切回来时
 *     启动迁移会按 dedupe_key/同 id 去重，不会重复导入；
 *   - 任一未终态任务 payload 不合法或数值字段为脏值，整批失败且不写文件：
 *     静默跳过会导出残缺队列并报成功，切回旧代码即丢任务。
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

// 解析命令行参数：--db/--out 必须带非空路径值；未知/重复参数抛错（fail-closed）
export function parseArgs(argv) {
  const args = { db: null, out: null, help: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--db" || a === "--out") {
      const key = a === "--db" ? "db" : "out";
      if (args[key] !== null) throw new Error(`参数重复: ${a}`);
      const value = argv[++i];
      if (typeof value !== "string" || value.trim() === "" || value.startsWith("--")) {
        throw new Error(`${a} 缺少路径值`);
      }
      args[key] = value;
    } else if (a === "--help" || a === "-h") {
      args.help = true;
    } else {
      throw new Error("未知参数: " + a);
    }
  }
  return args;
}

// 路径回落顺序不变；显式 --db/--out 已在 parseArgs 保证非空，不会被 env 覆盖
export function resolvePaths(args, env = process.env, root = ROOT) {
  return {
    dbPath: path.resolve(args.db || env.NAVHUB_SQLITE_PATH || env.NAVHUB_DB_PATH || path.join(root, "data/navhub.db")),
    outPath: path.resolve(args.out || env.NAVHUB_AUDIT_QUEUE_PATH || path.join(root, "data/audit-jobs.json")),
  };
}

function finiteNumber(value, field, id) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) throw new Error(`任务 ${id} 字段 ${field} 非有限数: ${String(value)}`);
  return n;
}

// rows -> 旧队列 jobs；任一行不合法整批抛错，调用方不得写出残缺队列
export function buildJobs(rows) {
  const jobs = [];
  for (const row of rows) {
    let payload = null;
    try {
      payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
    } catch {
      payload = null;
    }
    if (!payload || typeof payload.slug !== "string" || payload.slug === "" || !Array.isArray(payload.urls)) {
      throw new Error("payload 不合法的未终态任务，整批导出中止（不写残缺队列）: " + row.id);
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
      createdAt: finiteNumber(row.created_at, "created_at", row.id),
      updatedAt: finiteNumber(row.updated_at, "updated_at", row.id),
      attempt: finiteNumber(payload.attempt, "attempt", row.id),
      ...(row.next_run_at ? { nextRunAt: finiteNumber(row.next_run_at, "next_run_at", row.id) } : {}),
      ...(row.error ? { error: String(row.error).slice(0, 300) } : {}),
    });
  }
  return jobs;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv);
  } catch (err) {
    console.error(err.message);
    console.error("用法: node scripts/export-audit-jobs-rollback.mjs [--db <path>] [--out <path>]");
    process.exit(1);
  }
  if (args.help) {
    console.info("用法: node scripts/export-audit-jobs-rollback.mjs [--db <path>] [--out <path>]");
    return;
  }
  const { dbPath, outPath } = resolvePaths(args);
  if (!existsSync(dbPath)) {
    console.error("数据库文件不存在: " + dbPath);
    process.exit(1);
  }
  const storeRequire = createRequire(path.join(ROOT, "packages/store/package.json"));
  const Database = storeRequire("better-sqlite3");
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
  let jobs;
  try {
    jobs = buildJobs(rows);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify({ version: 1, jobs }, null, 2) + "\n", "utf8");
  console.info(`已导出 ${jobs.length} 个未终态审计任务 -> ${outPath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
