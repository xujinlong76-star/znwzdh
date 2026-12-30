#!/usr/bin/env node
/**
 * 80 条搜索金标集周跑脚本（只读 / 不污染热词与量测）。
 *
 * 支持两种模式：
 *   1. 离线确定性模式（推荐周跑基线）：
 *      - `--db <sqlite>`：复制库副本（含 -wal/-shm）到临时目录打开真实 Repository + SearchEngine；
 *      - `--from-content [navigation.json]`：用仓库真实 navigation.json 在临时目录建 SQLite 跑引擎。
 *      默认关闭语义与个性化，确保每次结果可复现。
 *   2. 线上只读 HTTP 模式：
 *      - `--base-url <url>`：请求 `GET <url>/api/search?q=...&limit=<k>&record=0&nocorrect=1`
 *        （`record=0` 绝不写 search/zero_result 事件，不污染线上热榜与量测）。
 *
 * 用法：
 *   node scripts/run-search-golden-weekly.mjs [--golden <json>] [--from-content [path] | --db <sqlite> | --base-url <url>]
 *        [--k 10] [--json] [--out <report.json>] [--min-top1 0] [--min-top3 0] [--max-zero 1] [--no-fail]
 *
 * 退出码：0 达标（或 --no-fail）；1 跌破阈值；2 参数/语料/数据源非法。
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  evaluateGoldenCase,
  formatGoldenReport,
  summarizeGoldenResults,
  validateGoldenSet,
} from "./lib/search-golden-eval.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_GOLDEN = path.join(ROOT, "scripts", "fixtures", "search-golden-80.json");
const DEFAULT_CONTENT = path.join(ROOT, "apps", "web-overlay", "src", "navsphere", "content", "navigation.json");
const DEFAULT_DB = path.join(ROOT, "data", "navhub.db");

function parseArgs(argv) {
  const args = {
    golden: DEFAULT_GOLDEN,
    mode: "auto",
    db: DEFAULT_DB,
    content: DEFAULT_CONTENT,
    baseUrl: null,
    k: 10,
    json: false,
    out: null,
    noFail: false,
    minTop1: null,
    minTop3: null,
    maxZero: null,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--golden") args.golden = path.resolve(ROOT, argv[++i] ?? "");
    else if (a === "--db") { args.mode = "db"; args.db = path.resolve(ROOT, argv[++i] ?? ""); }
    else if (a === "--from-content") {
      args.mode = "content";
      if (argv[i + 1] && !argv[i + 1].startsWith("--")) args.content = path.resolve(ROOT, argv[++i]);
    }
    else if (a === "--base-url") { args.mode = "http"; args.baseUrl = String(argv[++i] ?? "").replace(/\/+$/, ""); }
    else if (a === "--k") args.k = Number(argv[++i]);
    else if (a === "--json") args.json = true;
    else if (a === "--no-fail") args.noFail = true;
    else if (a === "--out") args.out = path.resolve(process.cwd(), argv[++i] ?? "");
    else if (a === "--min-top1") args.minTop1 = Number(argv[++i]);
    else if (a === "--min-top3") args.minTop3 = Number(argv[++i]);
    else if (a === "--max-zero") args.maxZero = Number(argv[++i]);
    else if (a === "--help" || a === "-h") {
      console.log("用法: node scripts/run-search-golden-weekly.mjs [--golden <json>] [--from-content [path] | --db <sqlite> | --base-url <url>] [--k 10] [--json] [--out <file>] [--min-top1 r] [--min-top3 r] [--max-zero r] [--no-fail]");
      process.exit(0);
    } else {
      console.error(`未知参数：${a}（--help 看用法）`);
      process.exit(2);
    }
  }
  if (!Number.isInteger(args.k) || args.k < 3 || args.k > 50) {
    console.error("--k 必须是 3..50 的整数");
    process.exit(2);
  }
  if (args.mode === "auto") {
    args.mode = existsSync(args.db) ? "db" : "content";
  }
  return args;
}

function copyDb(src, dir) {
  const dest = path.join(dir, "golden-copy.db");
  copyFileSync(src, dest);
  for (const suffix of ["-wal", "-shm"]) {
    if (existsSync(src + suffix)) copyFileSync(src + suffix, dest + suffix);
  }
  return dest;
}

/** 从 navigation.json 抽取真实站点与分类，写入临时 SQLite 供 SearchEngine 离线实跑。 */
async function seedFromNavigationJson(repo, contentFile) {
  const raw = JSON.parse(readFileSync(contentFile, "utf8"));
  const navItems = Array.isArray(raw.navigationItems) ? raw.navigationItems : [];
  let catSeq = 0;
  let siteCount = 0;
  const seenUrls = new Set();
  const existingCats = await repo.listCategories();
  const catById = new Set(existingCats.map((c) => c.id));
  const catIdByParentTitle = new Map(
    existingCats.map((c) => [`${c.parentId ?? ""}\u0000${c.title}`, c.id]),
  );

  async function ensureCategory(id, title, parentId = null) {
    const cleanTitle = String(title ?? id).trim() || String(id);
    const key = `${parentId ?? ""}\u0000${cleanTitle}`;
    if (catIdByParentTitle.has(key)) return catIdByParentTitle.get(key);
    if (catById.has(id)) return id;
    const created = await repo.createCategory({
      id,
      title: cleanTitle,
      ...(parentId ? { parentId } : {}),
    });
    catById.add(created.id);
    catIdByParentTitle.set(key, created.id);
    return created.id;
  }

  async function importItems(items, categoryId) {
    for (const item of items ?? []) {
      if (!item || typeof item !== "object" || item.enabled === false) continue;
      const href = String(item.href ?? "").trim();
      const title = String(item.title ?? "").trim();
      if (!href || !title) continue;
      try {
        const u = new URL(href);
        if (u.protocol !== "http:" && u.protocol !== "https:") continue;
      } catch {
        continue;
      }
      if (seenUrls.has(href)) continue;
      seenUrls.add(href);
      await repo.createSite({
        title,
        url: href,
        description: String(item.description ?? "").trim(),
        categoryId,
        tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
        status: "active",
      });
      siteCount++;
    }
  }

  for (const cat of navItems) {
    if (!cat || typeof cat !== "object" || cat.enabled === false) continue;
    const rawCatId = String(cat.id ?? `cat-${++catSeq}`);
    const catId = await ensureCategory(rawCatId, cat.title ?? rawCatId, null);
    if (Array.isArray(cat.items)) await importItems(cat.items, catId);
    for (const sub of cat.subCategories ?? []) {
      if (!sub || typeof sub !== "object" || sub.enabled === false) continue;
      const rawSubId = String(sub.id ?? `sub-${++catSeq}`);
      const subId = await ensureCategory(rawSubId, sub.title ?? rawSubId, catId);
      if (Array.isArray(sub.items)) await importItems(sub.items, subId);
    }
  }
  return siteCount;
}

async function runHttp(baseUrl, cases, k) {
  const rows = [];
  for (const c of cases) {
    const url = `${baseUrl}/api/search?q=${encodeURIComponent(c.query)}&limit=${k}&offset=0&record=0&nocorrect=1`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} on ${url}`);
    const body = await res.json();
    const sites = (body.hits ?? []).map((h) => h.site).filter(Boolean);
    rows.push(evaluateGoldenCase(c, sites, k));
  }
  return rows;
}

async function runLocalEngine(args, cases) {
  const { openDb } = await import("../packages/store/src/driver.ts");
  const { Repository } = await import("../packages/store/src/repository.ts");
  const { SearchEngine } = await import("../packages/store/src/search.ts");
  const scratch = mkdtempSync(path.join(tmpdir(), "navhub-golden-"));
  let sourceLabel = "";
  let seededSites = null;
  let dbPath;
  if (args.mode === "db") {
    if (!existsSync(args.db)) {
      rmSync(scratch, { recursive: true, force: true });
      throw new Error(`库文件不存在：${args.db}`);
    }
    dbPath = copyDb(args.db, scratch);
    sourceLabel = `sqlite:${path.relative(ROOT, args.db)}`;
  } else {
    if (!existsSync(args.content)) {
      rmSync(scratch, { recursive: true, force: true });
      throw new Error(`navigation.json 不存在：${args.content}`);
    }
    dbPath = path.join(scratch, "content-seed.db");
    sourceLabel = `content:${path.relative(ROOT, args.content)}`;
  }

  const rows = [];
  let db = null;
  try {
    db = await openDb({ dialect: "sqlite", sqlitePath: dbPath });
    const repo = new Repository(db);
    if (args.mode === "content") {
      seededSites = await seedFromNavigationJson(repo, args.content);
    }
    const engine = new SearchEngine({ db, repo, fts: null, vectors: null, embed: null });
    for (const c of cases) {
      const result = await engine.search({
        q: c.query,
        limit: args.k,
        offset: 0,
        disableSemantic: true,
        disablePersonal: true,
        disableCorrection: true,
      });
      const ids = result.hits.map((h) => h.siteId);
      const map = await repo.getSitesByIds(ids);
      const sites = ids.map((id) => map.get(id)).filter(Boolean);
      rows.push(evaluateGoldenCase(c, sites, args.k));
    }
  } finally {
    if (db) {
      try { await db.close(); } catch { /* 清理阶段不覆盖主异常 */ }
    }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows 文件锁兜底，不覆盖主异常 */ }
  }
  return { rows, sourceLabel, seededSites };
}

async function main() {
  const args = parseArgs(process.argv);
  let raw;
  let cases;
  try {
    raw = JSON.parse(readFileSync(args.golden, "utf8"));
    cases = validateGoldenSet(raw, { exactCount: raw.expectedCount });
  } catch (e) {
    console.error(`金标集校验失败：${e.message}`);
    process.exit(2);
  }

  let rows;
  let sourceLabel;
  let seededSites = null;
  try {
    if (args.mode === "http") {
      if (!/^https?:\/\//.test(args.baseUrl ?? "")) throw new Error("--base-url 必须以 http:// 或 https:// 开头");
      rows = await runHttp(args.baseUrl, cases, args.k);
      sourceLabel = `http:${args.baseUrl}`;
    } else {
      const res = await runLocalEngine(args, cases);
      rows = res.rows;
      sourceLabel = res.sourceLabel;
      seededSites = res.seededSites;
    }
  } catch (e) {
    console.error(`评测运行失败：${e.message}`);
    process.exit(2);
  }

  const summary = summarizeGoldenResults(rows, args.k);
  const thresholds = {
    minTop1: args.minTop1 ?? raw.thresholds?.minTop1 ?? null,
    minTop3: args.minTop3 ?? raw.thresholds?.minTop3 ?? null,
    maxZero: args.maxZero ?? raw.thresholds?.maxZero ?? null,
  };
  const violations = [];
  if (thresholds.minTop1 !== null && summary.top1Rate < thresholds.minTop1) {
    violations.push(`Top1 ${summary.top1Rate} < 阈值 ${thresholds.minTop1}`);
  }
  if (thresholds.minTop3 !== null && summary.top3Rate < thresholds.minTop3) {
    violations.push(`Top3 ${summary.top3Rate} < 阈值 ${thresholds.minTop3}`);
  }
  if (thresholds.maxZero !== null && summary.zeroResultRate > thresholds.maxZero) {
    violations.push(`零结果率 ${summary.zeroResultRate} > 阈值 ${thresholds.maxZero}`);
  }

  const report = {
    generatedAt: new Date().toISOString(),
    goldenFile: path.relative(ROOT, args.golden).replaceAll("\\", "/"),
    source: sourceLabel,
    ...(seededSites !== null ? { seededSites } : {}),
    summary,
    thresholds,
    violations,
    rows,
  };

  if (args.out) {
    mkdirSync(path.dirname(args.out), { recursive: true });
    writeFileSync(args.out, JSON.stringify(report, null, 2) + "\n", "utf8");
  }
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatGoldenReport(summary, rows, sourceLabel));
    if (seededSites !== null) console.log(`\n（临时库导入真实站点数：${seededSites}）`);
    if (violations.length > 0) console.log(`\n阈值未达标：${violations.join("；")}`);
  }
  process.exit(violations.length > 0 && !args.noFail ? 1 : 0);
}

const invokedDirectly = process.argv[1] && /run-search-golden-weekly\.mjs$/.test(String(process.argv[1]).replace(/\\/g, "/"));
if (invokedDirectly) {
  await main();
}
