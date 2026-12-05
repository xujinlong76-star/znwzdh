#!/usr/bin/env node
/**
 * W285：检索索引列覆盖率验收（只读）。
 *
 * 为什么要有它：活跃站点若因迁移遗漏、手工改库、跨进程异常等原因导致
 * fts_tokens / pinyin_full / pinyin_initials 为空，搜索会静默漏召回——无报错、无空结果，
 * 只是「本该命中的站点消失」。更正：`insertSitesBulk({hydrate:false})` 在 sites.ts:716
 * 的 INSERT 已写入索引列（hydrate:false 只跳过回读），不是空索引的来源。
 *
 * 判据：活跃站点（deleted_at IS NULL AND enabled）中，三列任一为空者计数必须为 0。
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
  const row = db.prepare(
    "SELECT COUNT(*) AS c FROM sites WHERE deleted_at IS NULL AND enabled = 1 " +
      "AND (fts_tokens IS NULL OR fts_tokens = '' OR pinyin_full IS NULL OR pinyin_full = '' OR pinyin_initials IS NULL OR pinyin_initials = '')",
  ).get();
  const missing = Number(row?.c ?? 0);
  if (args.json) {
    console.log(JSON.stringify({ missingActiveSites: missing }));
  } else {
    console.log("活跃站点缺检索索引列计数：" + missing);
  }
  if (missing > 0) {
    const sample = db.prepare(
      "SELECT id FROM sites WHERE deleted_at IS NULL AND enabled = 1 " +
        "AND (fts_tokens IS NULL OR fts_tokens = '' OR pinyin_full IS NULL OR pinyin_full = '' OR pinyin_initials IS NULL OR pinyin_initials = '') " +
        "LIMIT 10",
    ).all().map((r) => r.id);
    console.error(" FAIL 活跃站点缺索引（前 10）：" + sample.join(", "));
    console.error(" 修复：批量导入收尾调 Repository.reindexAllSiteSearch()，或 node scripts/check-site-search-index.mjs 定位后重算。");
    process.exit(1);
  }
  console.log(" PASS 活跃站点检索索引列覆盖率 100%");
  process.exit(0);
} finally {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
}
