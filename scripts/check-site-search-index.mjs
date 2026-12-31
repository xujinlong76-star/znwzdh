#!/usr/bin/env node
/**
 * W285：检索索引列覆盖率验收（只读）。
 *
 * 为什么要有它：活跃站点若因迁移遗漏、手工改库、跨进程异常等原因导致
 * fts_tokens / pinyin_full / pinyin_initials 为空，搜索会静默漏召回——无报错、无空结果，
 * 只是「本该命中的站点消失」。更正：`insertSitesBulk({hydrate:false})` 在 sites.ts:716
 * 的 INSERT 已写入索引列（hydrate:false 只跳过回读），不是空索引的来源。
 *
 * 判据：活跃站点（deleted_at IS NULL AND enabled）中，三列任一为空/纯空白者计数必须为 0；
 * 零活跃站点（空库/错库）不得报 100% PASS，一律 FAIL——没有分母就没有覆盖率。
 * 用法：node scripts/check-site-search-index.mjs [--db <sqlite>] [--json]
 * 退出码：0 全有索引；1 有活跃站点缺索引（打印前 10 个 id）；2 库打不开/参数错。
 *
 * 库复制到临时目录再打开，绝不碰 data/navhub.db 本体（中枢进程持有它）。
 * 本脚本只做检查不修数据；修复走 Repository.reindexAllSiteSearch() 一键入口。
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_DB = path.join(ROOT, "data", "navhub.db");

const ACTIVE_WHERE = "deleted_at IS NULL AND enabled = 1";
// 纯空白（空格/制表/换行）与空串一样等于没索引：搜索分词拿不到任何 token。
const BLANK = (col) => `${col} IS NULL OR TRIM(${col}, ' ' || char(9) || char(10) || char(13)) = ''`;
const MISSING_WHERE =
  ACTIVE_WHERE +
  ` AND (${BLANK("fts_tokens")} OR ${BLANK("pinyin_full")} OR ${BLANK("pinyin_initials")})`;

/** 统计活跃站点总数与缺索引数（db 需有 better-sqlite3/node:sqlite 同形的 prepare）。 */
export function collectSearchIndexCoverage(db) {
  const active = db.prepare(`SELECT COUNT(*) AS c FROM sites WHERE ${ACTIVE_WHERE}`).get();
  const missing = db.prepare(`SELECT COUNT(*) AS c FROM sites WHERE ${MISSING_WHERE}`).get();
  const missingActiveSites = Number(missing?.c ?? 0);
  const sampleIds =
    missingActiveSites > 0
      ? db.prepare(`SELECT id FROM sites WHERE ${MISSING_WHERE} LIMIT 10`).all().map((r) => r.id)
      : [];
  return { activeSites: Number(active?.c ?? 0), missingActiveSites, sampleIds };
}

/** 判定：零活跃 = 空库/错库假绿，必须 FAIL；有缺失 FAIL；其余 PASS。 */
export function searchIndexVerdict(coverage) {
  if (!coverage || coverage.activeSites <= 0) return { ok: false, reason: "empty" };
  if (coverage.missingActiveSites > 0) return { ok: false, reason: "missing" };
  return { ok: true, reason: "pass" };
}

// 解析命令行参数：--db/--json；未知参数退出 2
function parseArgs(argv) {
  const args = { db: DEFAULT_DB, json: false };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--db") args.db = path.resolve(ROOT, argv[++i] ?? "");
    else if (argv[i] === "--json") args.json = true;
    else if (argv[i] === "--help" || argv[i] === "-h") {
      console.log("用法: node scripts/check-site-search-index.mjs [--db <sqlite>] [--json]");
      process.exit(0);
    } else {
      console.error("未知参数：" + argv[i] + "（--help 看用法）");
      process.exit(2);
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv);
  if (!existsSync(args.db)) {
    console.error("数据库不存在：" + args.db);
    process.exit(2);
  }

  const tmp = mkdtempSync(path.join(tmpdir(), "navhub-search-index-"));
  const copy = path.join(tmp, "navhub.db");
  let Database;
  try {
    copyFileSync(args.db, copy);
    // pnpm 严格布局：better-sqlite3 是 packages/store 的依赖，从该处解析（根 node_modules 没有）
    const require = createRequire(path.join(ROOT, "packages/store/package.json"));
    const mod = require("better-sqlite3");
    Database = mod.default ?? mod;
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    console.error("库复制/驱动加载失败：" + (err instanceof Error ? err.message : String(err)));
    process.exit(2);
  }
  const db = new Database(copy, { readonly: true });
  try {
    const coverage = collectSearchIndexCoverage(db);
    const verdict = searchIndexVerdict(coverage);
    if (args.json) {
      console.log(
        JSON.stringify({
          activeSites: coverage.activeSites,
          missingActiveSites: coverage.missingActiveSites,
          ok: verdict.ok,
          reason: verdict.reason,
        }),
      );
    } else {
      console.log(
        "活跃站点 " + coverage.activeSites + " 个，缺检索索引列计数：" + coverage.missingActiveSites,
      );
    }
    if (!verdict.ok && verdict.reason === "empty") {
      console.error(" FAIL 活跃站点为 0（空库或指错库），覆盖率无分母，不判 PASS；先核对 --db 路径与数据是否已导入。");
      process.exitCode = 1;
      return;
    }
    if (!verdict.ok) {
      console.error(" FAIL 活跃站点缺索引（前 10）：" + coverage.sampleIds.join(", "));
      console.error(" 修复：批量导入收尾调 Repository.reindexAllSiteSearch()，或 node scripts/check-site-search-index.mjs 定位后重算。");
      process.exitCode = 1;
      return;
    }
    console.log(" PASS 活跃站点检索索引列覆盖率 100%");

  } finally {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
