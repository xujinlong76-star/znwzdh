#!/usr/bin/env node
/**
 * NavHub 数据保留：清理 / 归档 events 与 audit_logs 两张只增不删的表。
 *
 * 为什么需要它：scripts/backup-pg.mjs 解决"能恢复"，这个脚本解决"别长胖"。
 * 行为事件与管理审计日志随时间线性增长，是磁盘增长的主要来源
 * （运维手册 wiki/11 §6）。此前只能备份 + 人工归档。
 *
 * 用法：
 *   node scripts/data-retention.mjs [--apply] [--archive <dir>] [options]
 *   node scripts/data-retention.mjs --rollup [--apply]       # 聚合模式：过期明细压成日统计再删明细
 *
 * 两种模式的区别：
 *   - 默认（清理）：过期行逐条 gzip 归档后删除 —— 单行可回溯，代价是归档体积随时间线性增长。
 *   - --rollup（聚合）：先把到期的整天压成 events_daily / audit_daily 的日统计行，再删明细
 *     （packages/store/src/rollup.ts）。热度/趋势只需要"某天某类多少次"，不需要逐条原文，
 *     这个模式就把明细换成统计，不再产生归档文件。两者共用同一套方言适配。
 *
 *   --apply                真正删除（默认 dry-run，只统计）
 *   --archive <dir>        删除前把行写成 gzip NDJSON 冷归档，默认 data/archive
 *   --rollup               聚合模式（见上）；--archive 对它无意义
 *   --vacuum               删除后整理空间（SQLite 跑 `VACUUM`；PG 只打印提示——
 *                          在线 `VACUUM` 不归还磁盘、`VACUUM FULL` 会锁表，属于运维决策）
 *   --max-days <n>         聚合模式单表单轮最多处理多少天，默认 30
 *   --max-groups <n>       聚合模式单天分组数上限，默认 5000（超限的整天跳过，明细保留）
 *   --events-days <n>      events 保留天数，默认 180
 *   --audit-days <n>       audit_logs 保留天数，默认 365
 *   --batch <n>            每批取多少行，默认 1000
 *   --max-scan <n>         单表最多扫描多少行后收尾（dry-run 探测用），默认不限
 *   --url <postgres://>    显式指定 PG（默认读 NAVHUB_DATABASE_URL）
 *   --db <path>            显式指定 SQLite 文件（默认读 NAVHUB_SQLITE_PATH，兜底 data/navhub.db）
 *
 * 归档产物：<dir>/<table>-<时间戳>.ndjson.gz，一行一条 JSON（还没删就先落盘，
 * 归档写失败会直接中断，不会出现"删了没归档"）。
 *
 * 退出码：0 成功；1 失败。
 */
import { createRequire } from "node:module";
import { mkdirSync, existsSync, statSync, unlinkSync } from "node:fs";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { Readable } from "node:stream";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runRetention, DEFAULT_RETENTION_TARGETS } from "../packages/store/src/retention.ts";
import { runRollup, DEFAULT_ROLLUP_TARGETS } from "../packages/store/src/rollup.ts";
import { cleanExpiredAnonymousGeneratedScenes } from "../packages/store/src/migrations/scene-generated.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

/**
 * 依赖解析：pnpm 的严格布局下脚本层看不到 packages/store 的依赖，
 * 所以先按包名找，找不到再回到 packages/store/node_modules 下找。
 */
function loadDep(name) {
  for (const candidate of [name, path.join(ROOT, "packages", "store", "node_modules", name)]) {
    try {
      return require(candidate);
    } catch {
      /* 继续试下一个位置 */
    }
  }
  return null;
}

// 打印用法（各保留天数、归档、聚合、VACUUM 等选项说明）
function usage() {
  console.log(`用法: node scripts/data-retention.mjs [--apply] [--archive <dir>] [options]
  --apply                真正删除（默认 dry-run，只统计）
  --archive <dir>        删除前 gzip NDJSON 冷归档（默认 data/archive）
  --rollup               聚合模式：把到期的整天压成日统计再删明细（events_daily / audit_daily）
  --vacuum               删除后整理空间（SQLite 跑 VACUUM；PG 只提示，因为它要锁表）
  --events-days <n>      events 保留天数（默认 180）
  --audit-days <n>       audit_logs 保留天数（默认 365）
  --search-days <n>      search_history 保留天数（默认 180）
  --archive-days <n>     site_archives 保留天数（默认 365）
  --batch <n>            每批行数（默认 1000，仅清理模式）
  --max-scan <n>         单表最多扫描行数（默认不限，仅清理模式）
  --max-days <n>         聚合模式单表单轮最多处理天数（默认 30）
  --max-groups <n>       聚合模式单天分组数上限（默认 5000）
  --url <postgres://>    显式指定 PG（默认 NAVHUB_DATABASE_URL）
  --db <path>            显式指定 SQLite 文件（默认 NAVHUB_SQLITE_PATH）`);
}

// 数值参数校验：脏值 fail-closed，在开库之前退出 1 并点名参数。
// 此前 --events-days abc/-5 会静默回退默认保留天数（运维以为自定义已生效，
// 实际按默认删），--max-scan NaN/0.5 则直达 retention 的 LIMIT 拼 SQL 崩溃。
function numericArg(flag, raw, integer) {
  const n = raw === undefined || raw.trim() === "" ? NaN : Number(raw);
  if (!Number.isFinite(n) || n <= 0 || (integer && !Number.isInteger(n))) {
    console.error(
      `参数 ${flag} 需要${integer ? "正整数" : "正数"}，收到 ${raw === undefined ? "（缺失）" : JSON.stringify(raw)}（--help 查看用法）`,
    );
    process.exit(1);
  }
  return n;
}

// 解析命令行参数：--apply/--archive/--rollup/--vacuum/各保留天数/--batch/上限类/--url/--db；未知参数退出 1
function parseArgs(argv) {
  const args = {
    apply: false,
    archive: null,
    rollup: false,
    vacuum: false,
    eventsDays: null,
    auditDays: null,
    searchDays: null,
    archiveDays: null,
    batch: 1000,
    maxScan: null,
    maxDays: null,
    maxGroups: null,
    url: null,
    db: null,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") args.apply = true;
    else if (a === "--archive") args.archive = argv[++i];
    else if (a === "--rollup") args.rollup = true;
    else if (a === "--vacuum") args.vacuum = true;
    else if (a === "--events-days") args.eventsDays = numericArg("--events-days", argv[++i], false);
    else if (a === "--audit-days") args.auditDays = numericArg("--audit-days", argv[++i], false);
    else if (a === "--search-days") args.searchDays = numericArg("--search-days", argv[++i], false);
    else if (a === "--archive-days") args.archiveDays = numericArg("--archive-days", argv[++i], false);
    else if (a === "--batch") args.batch = numericArg("--batch", argv[++i], true);
    else if (a === "--max-scan") args.maxScan = numericArg("--max-scan", argv[++i], true);
    else if (a === "--max-days") args.maxDays = numericArg("--max-days", argv[++i], true);
    else if (a === "--max-groups") args.maxGroups = numericArg("--max-groups", argv[++i], true);
    else if (a === "--url") args.url = argv[++i];
    else if (a === "--db") args.db = argv[++i];
    else if (a === "--help" || a === "-h") {
      usage();
      process.exit(0);
    } else {
      console.error(`未知参数: ${a}（--help 查看用法）`);
      process.exit(1);
    }
  }
  return args;
}

const args = parseArgs(process.argv);

const url = args.url ?? process.env.NAVHUB_DATABASE_URL;
const sqlitePath = args.db ?? process.env.NAVHUB_SQLITE_PATH ?? path.join(ROOT, "data", "navhub.db");
const isPg = Boolean(url && /^postgres(ql)?:\/\//.test(url));

// 打印错误并退出 1
function fail(msg) {
  console.error(msg);
  process.exit(1);
}

if (isPg && existsSync(sqlitePath) && !args.db && !process.env.NAVHUB_SQLITE_PATH) {
  // 不是硬错误：两边都存在时以 NAVHUB_DATABASE_URL 为准（跑 standard 模式时 data/navhub.db 多为陈旧残留）
  console.warn(`[warn] 检测到 NAVHUB_DATABASE_URL，按 PostgreSQL 处理（忽略 ${sqlitePath}）`);
}

// ---------- 适配器：SQLite ----------
function openSqlite() {
  const Database = loadDep("better-sqlite3");
  if (!Database) fail("缺少 better-sqlite3：请先 pnpm install（它位于 packages/store 的依赖里）");
  if (!existsSync(sqlitePath)) fail(`SQLite 数据库不存在: ${sqlitePath}（用 --db 指定）`);
  const raw = new Database(sqlitePath);
  // 服务可能在跑：给 busy 一个宽限，避免清理一开始就撞锁退出
  raw.pragma("busy_timeout = 5000");
  return {
    kind: "sqlite",
    file: sqlitePath,
    raw,
    // W343：给 store 的清理函数用的原始 db 形状（保留方言，不经过 adapter）
    dbShape: { dialect: "sqlite", sqlite: raw },
    // 关闭 SQLite 连接
    close: () => raw.close(),
    adapter: {
      // SQLite 占位符：恒为 ?
      placeholder: () => "?",
      // 在 SQLite 上跑查询并返回全部行
      select: (sql, params) => raw.prepare(sql).all(...params),
      // 在 SQLite 上执行写操作并返回影响行数
      execute: (sql, params) => raw.prepare(sql).run(...params).changes,
      // 脚本是单连接单进程，BEGIN IMMEDIATE 与后续语句天然同连接。
      transaction: async (fn) => {
        raw.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn();
          raw.exec("COMMIT");
          return result;
        } catch (err) {
          try { raw.exec("ROLLBACK"); } catch { /* 连接已不可用时由进程退出兜底 */ }
          throw err;
        }
      },
    },
  };
}

// ---------- 适配器：PostgreSQL ----------
function openPg() {
  const pg = loadDep("pg");
  if (!pg) fail("缺少 pg：请先 pnpm install（它位于 packages/store 的依赖里）");
  const pool = new pg.Pool({ connectionString: url });
  // 事务必须固定在独占连接上；pool.query 会把语句打散到不同连接，BEGIN 等于没开。
  let txClient = null;
  // 在 PG 上跑查询：事务内走事务连接，否则走连接池
  const query = (sql, params) => (txClient ? txClient.query(sql, params) : pool.query(sql, params));
  return {
    kind: "postgres",
    // W343：PG 原始连接形状（清理函数按方言选 pg.query）
    dbShape: { dialect: "pg", pg: { query } },
    // 关闭 PG 连接池
    close: () => pool.end(),
    adapter: {
      // PG 占位符：第 i 个参数为 $i
      placeholder: (i) => `$${i}`,
      // 在 PG 上跑查询并返回全部行
      select: async (sql, params) => (await query(sql, params)).rows,
      // 在 PG 上执行写操作并返回影响行数
      execute: async (sql, params) => (await query(sql, params)).rowCount ?? 0,
      // 在 PG 上跑可序列化事务：失败回滚并释放连接
      transaction: async (fn) => {
        const client = await pool.connect();
        txClient = client;
        try {
          await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
          const result = await fn();
          await client.query("COMMIT");
          return result;
        } catch (err) {
          try { await client.query("ROLLBACK"); } catch { /* 连接已不可用时由释放兜底 */ }
          throw err;
        } finally {
          txClient = null;
          client.release();
        }
      },
    },
  };
}

/**
 * 删了行不等于腾了空间：SQLite 把空闲页留在文件里等着复用，PG 也一样（堆文件只会变胖不会变瘦）。
 * 两者都要显式整理才会把空间还给文件系统，这一点在压测里差了 4.5 倍（29.2 MB → 6.5 MB），
 * 所以脚本必须主动提醒，而不是让人跑完清理却发现磁盘没降。
 */
function spaceHint(conn, vacuumed) {
  if (vacuumed) return;
  if (conn.kind === "sqlite") {
    console.log(`提示: SQLite 删行后只是把页标记为空闲，文件不会变小 —— 加 --vacuum 整理（会锁库，务必先停服务）`);
  } else {
    console.log(`提示: PG 删行后堆文件不会缩小 —— 常规 ` + "`VACUUM`" + `（在线可用）只回收页内空间，` +
      "想把空间还给磁盘要 `VACUUM FULL`（会锁表，请在维护窗口执行）");
  }
}

/** 整理 SQLite 空间（PG 不代劳：VACUUM FULL 锁表，属于运维决策，不是脚本能替判的）。 */
function maybeVacuum(conn) {
  if (!args.vacuum) return false;
  if (conn.kind !== "postgres") {
    const before = fileSize(conn.file);
    const t = Date.now();
    conn.raw.exec("VACUUM");
    console.log(
      `整理: VACUUM 完成（${((Date.now() - t) / 1000).toFixed(1)}s）｜文件 ` +
        `${(before / 1024 / 1024).toFixed(2)} MB → ${(fileSize(conn.file) / 1024 / 1024).toFixed(2)} MB`,
    );
    return true;
  }
  console.log("[info] PG 不做自动整理：`VACUUM`（在线，回收页内空间）或 `VACUUM FULL`（锁表，归还磁盘）—— 请在维护窗口自行执行");
  return true;
}

/** 文件大小；文件不在（或读不到）时按 0 处理，不打断主线。 */
function fileSize(file) {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

const conn = isPg ? openPg() : openSqlite();

/** 收尾归档 writer：flush 全部行，0 行的文件直接删掉（不留空归档）。 */
async function closeWriters() {
  for (const w of writers.values()) {
    if (!w.dest) continue;
    await w.finish();
    if (w.rows === 0) {
      try {
        unlinkSync(w.dest);
      } catch {
        /* 删不掉不影响主流程 */
      }
    }
  }
}

// ---------- 目标表 ----------
const dayOverride = {
  events: args.eventsDays,
  audit_logs: args.auditDays,
  search_history: args.searchDays,
  site_archives: args.archiveDays,
};
const targets = DEFAULT_RETENTION_TARGETS.map((t) => {
  const override = dayOverride[t.table];
  // W343 接线附带修复：原映射丢掉 timeColumn，health_checks 用 checked_at，
  // 被默认 created_at 覆盖后 CLI 一启动就 "no such column: created_at"，
  // 连带匿名场景清理（本单新增）也永远走不到。保留原字段即可。
  // P1-4 线C1：keyColumn/condition 同理必须透传——notifications 的
  // read/unread 双 target 靠 condition 区分，丢掉会把两条口径并成一条误清。
  return {
    table: t.table,
    keepDays: override && override > 0 ? override : t.keepDays,
    timeColumn: t.timeColumn,
    keyColumn: t.keyColumn,
    condition: t.condition,
  };
});

// ---------- 聚合模式：过期明细 → 日统计 ----------
if (args.rollup) {
  const rollupTargets = DEFAULT_ROLLUP_TARGETS.map((t) => {
    const override = t.spec.table === "events" ? args.eventsDays : args.auditDays;
    return { spec: t.spec, keepDays: override && override > 0 ? override : t.keepDays };
  });
  console.log(`方言:   ${conn.kind}`);
  console.log(`模式:   ${args.apply ? "ROLLUP + APPLY（会写聚合表并删明细）" : "ROLLUP DRY-RUN（只统计，加 --apply 才动）"}`);
  console.log(`目标:   ${rollupTargets.map((t) => `${t.spec.table} → ${t.spec.dest}（保留 ${t.keepDays} 天）`).join(" / ")}`);
  console.log(`上限:   单表单轮 ${args.maxDays ?? 30} 天 / 单天 ${args.maxGroups ?? 5000} 分组`);

  const t1 = Date.now();
  let rollupResult;
  try {
    rollupResult = await runRollup(conn.adapter, {
      targets: rollupTargets,
      maxDaysPerRun: args.maxDays ?? undefined,
      maxGroupsPerDay: args.maxGroups ?? undefined,
      dryRun: !args.apply,
      dialect: conn.kind === "postgres" ? "postgres" : "sqlite",
      // 聚合进度回调：打印被跳过的日期与原因
      onDay: (info) => {
        if (info.skipped) console.log(`  跳过 ${new Date(info.dayStart).toISOString().slice(0, 10)}: ${info.skipped}`);
      },
    });
  } catch (e) {
    await conn.close();
    fail(`聚合失败: ${e?.message ?? e}`);
  }

  console.log("");
  for (const t of rollupResult.tables) {
    const until = new Date(t.effectiveCutoff).toISOString().slice(0, 10);
    console.log(
      `${t.table} → ${t.dest}: 已处理 ${t.days} 天（至 ${until}）｜写入 ${t.groups} 个分组｜汇总 ${t.rows} 行明细｜删除 ${t.deleted} 行` +
        `${t.skippedDays ? `｜跳过 ${t.skippedDays} 天` : ""}${t.truncated ? "｜本轮已达上限，下一轮继续" : ""}`,
    );
  }
  // W343：匿名生成清单过期行（created_by IS NULL，30 天）随任务同款回收；dryRun:!args.apply。
  const sceneCleanup = await cleanExpiredAnonymousGeneratedScenes(conn.dbShape, { dryRun: !args.apply });
  console.log(
    `scene_generated(匿名): 命中 ${sceneCleanup.matched}｜删除 ${sceneCleanup.deleted}｜保留 ${sceneCleanup.keepDays} 天` +
      `${sceneCleanup.dryRun ? "（dry-run，未删）" : ""}`,
  );

  const totalRows = rollupResult.tables.reduce((s, t) => s + t.rows, 0);
  const vacuumed = maybeVacuum(conn);
  await conn.close();

  console.log(
    `\n完成: ${rollupResult.dryRun ? `未改动（dry-run），若执行将汇总 ${totalRows} 行明细` : `已汇总 ${totalRows} 行明细为日统计`}，耗时 ${Date.now() - t1} ms`,
  );
  if (rollupResult.dryRun && totalRows > 0) {
    console.log("下一步: 确认无误后加 --apply（会写 events_daily / audit_daily，并删除已聚合天的明细）");
  } else if (!rollupResult.dryRun) {
    spaceHint(conn, vacuumed);
  }
  process.exit(0);
}

// ---------- 归档：每表一个 gzip NDJSON ----------
const archiveDir = args.archive ? path.resolve(ROOT, args.archive) : path.join(ROOT, "data", "archive");
const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);

const writers = new Map();
/** 每表一个 gzip NDJSON writer，首次归档时惰性创建（0 行的表最后会被清掉，不留空文件）。 */
function getWriter(table) {
  if (writers.has(table)) return writers.get(table);
  mkdirSync(archiveDir, { recursive: true }); // 惰性建目录：没有过期数据时不在仓库里留空文件夹
  const dest = path.join(archiveDir, `${table}-${stamp}.ndjson.gz`);
  const gz = createGzip();
  const fileStream = createWriteStream(dest);
  // 归档失败必须让整个流程停下来：宁可不删，也不能删了没留底
  const done = pipeline(gz, fileStream).catch((e) => fail(`归档写入失败: ${e.message}`));
  const w = {
    dest,
    rows: 0,
    // 往归档 gzip 流写一行 NDJSON 并计数
    write(row) {
      w.rows++;
      gz.write(JSON.stringify(row) + "\n");
    },
    // 结束归档流并等待刷盘完成
    async finish() {
      gz.end();
      await done;
    },
  };
  writers.set(table, w);
  return w;
}

const t0 = Date.now();
console.log(`方言:   ${conn.kind}`);
console.log(`目标:   ${targets.map((t) => `${t.table} 保留 ${t.keepDays} 天`).join(" / ")}`);
console.log(`模式:   ${args.apply ? "APPLY（会真正删除）" : "DRY-RUN（只统计，加 --apply 才删）"}`);
console.log(`归档:   ${archiveDir}`);

let result;
try {
  result = await runRetention(conn.adapter, {
    targets,
    batchSize: args.batch,
    maxScan: args.maxScan ?? undefined,
    dryRun: !args.apply,
    // 把一行归档到对应表的 gzip 写器
    archive: (table, row) => getWriter(table).write(row),
  });
} catch (e) {
    // 注意措辞要准确：每批 DELETE 各自落盘，所以排在前面的表可能已经删掉了数据。
    // 出错表在"当前批次"内不会有部分删除（先整批 SELECT + 归档，再一条 DELETE 语句删该批 id）。
    await closeWriters();
    await conn.close();
    fail(
      `清理失败: ${e?.message ?? e}\n` +
        `  出错发生在当前表这一批上；排在它前面的表可能已经删掉部分数据，可用归档文件核对。`,
    );
  }

  await closeWriters();
  // W343：匿名生成清单过期行（created_by IS NULL，30 天）同款回收；dryRun:!args.apply。
  // 匿名分享链 TTL 30 天后返回 404（总管已裁兼容策略，不做哈希映射）。
  const sceneCleanup = await cleanExpiredAnonymousGeneratedScenes(conn.dbShape, { dryRun: !args.apply });
  console.log(
    `\nscene_generated(匿名): 命中 ${sceneCleanup.matched}｜删除 ${sceneCleanup.deleted}｜保留 ${sceneCleanup.keepDays} 天` +
      `${sceneCleanup.dryRun ? "（dry-run，未删）" : ""}`,
  );
  const vacuumed = maybeVacuum(conn);
  await conn.close();

console.log("");
for (const t of result.tables) {
  const cutoff = new Date(t.cutoff).toISOString();
  console.log(
    `${t.table}: 截止 ${cutoff}｜命中 ${t.scanned}${t.truncated ? "（已达 --max-scan，未扫完）" : ""}｜删除 ${t.deleted}｜归档 ${t.archived}｜${t.batches} 批`,
  );
}
const totalHit = result.tables.reduce((s, t) => s + t.scanned, 0);
const written = [...writers.values()].filter((w) => w.rows > 0);
if (written.length) {
  console.log("");
  for (const w of written) console.log(`归档产物: ${path.relative(ROOT, w.dest)}（${w.rows} 行）`);
}
console.log(`\n完成: 命中 ${totalHit} 行，${result.dryRun ? "未删除（dry-run）" : `已删除 ${result.tables.reduce((s, t) => s + t.deleted, 0)} 行`}，耗时 ${Date.now() - t0} ms`);
if (result.dryRun && totalHit > 0) {
  console.log("下一步: 确认无误后加 --apply 执行清理");
} else if (!result.dryRun) {
  spaceHint(conn, vacuumed);
}
