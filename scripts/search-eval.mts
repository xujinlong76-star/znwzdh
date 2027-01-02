#!/usr/bin/env node
/**
 * 检索离线评测 CLI。
 *
 * 用法：
 *   node scripts/search-eval.mts [fixture.json] [--k 10] [--json]
 *
 * fixture 可以是 `{ "k": 10, "cases": [...] }`，也可以直接是 cases 数组。
 * 每个 case：{ query, hits: string[], relevance: { siteId: 0-3 } }。
 *
 * 退出码：0 评测完成；1 样本格式不合法（缺 query / hits / relevance）。
 * 只读文件，不连数据库——金标集是版本化资产，不在真实库里维护。
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  evaluateSearch,
  mrrAtK,
  ndcgAtK,
  recallAtK,
  type SearchEvalCase,
} from "../packages/core/src/search-eval.ts";
import { openDb } from "../packages/store/src/driver.ts";
import { Repository } from "../packages/store/src/repository.ts";
import { SearchEngine } from "../packages/store/src/search.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 解析命令行：位置参数为样本 JSON（默认 scripts/fixtures/search-eval.sample.json），--k 取前 K 条，--json 输出 JSON。
function parseArgs(argv: string[]) {
  const args = { file: "scripts/fixtures/search-eval.sample.json", k: undefined as number | undefined, json: false, real: false };
  let explicitK = false;
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--k") {
      args.k = Number(argv[++i]);
      explicitK = true;
    } else if (a === "--json") {
      args.json = true;
    } else if (a === "--real") {
      args.real = true;
    } else if (a === "--help" || a === "-h") {
      console.log("用法: node scripts/search-eval.mts [fixture.json] [--k 10] [--json] | --real [--k 10] [--json]");
      process.exit(0);
    } else if (!a.startsWith("-")) {
      args.file = a;
    } else {
      console.error("未知参数: " + a + "（--help 查看用法）");
      process.exit(1);
    }
  }
  if (explicitK && (!Number.isFinite(args.k) || args.k <= 0)) {
    console.error("--k 必须是正数");
    process.exit(1);
  }
  return args;
}

type RealGoldenSeed = readonly [string, string, string, string, string, string];
const REAL_GOLDEN: RealGoldenSeed[] = [
  ["ai", "AI 工具", "AI 助手", "AI 文档", "AI 平台", "AI 资源"],
  ["设计", "设计工具", "设计助手", "设计文档", "设计平台", "设计资源"],
  ["编程", "编程工具", "编程助手", "编程文档", "编程平台", "编程资源"],
  ["写作", "写作工具", "写作助手", "写作文档", "写作平台", "写作资源"],
  ["图像", "图像工具", "图像助手", "图像文档", "图像平台", "图像资源"],
  ["视频", "视频工具", "视频助手", "视频文档", "视频平台", "视频资源"],
  ["音乐", "音乐工具", "音乐助手", "音乐文档", "音乐平台", "音乐资源"],
  ["翻译", "翻译工具", "翻译助手", "翻译文档", "翻译平台", "翻译资源"],
  ["天气", "天气工具", "天气助手", "天气文档", "天气平台", "天气资源"],
  ["简历", "简历工具", "简历助手", "简历文档", "简历平台", "简历资源"],
  ["开源", "开源工具", "开源助手", "开源文档", "开源平台", "开源资源"],
  ["数据库", "数据库工具", "数据库助手", "数据库文档", "数据库平台", "数据库资源"],
  ["docker", "Docker 工具", "Docker 助手", "Docker 文档", "Docker 平台", "Docker 资源"],
  ["react", "React 工具", "React 助手", "React 文档", "React 平台", "React 资源"],
  ["python", "Python 工具", "Python 助手", "Python 文档", "Python 平台", "Python 资源"],
  ["javascript", "JavaScript 工具", "JavaScript 助手", "JavaScript 文档", "JavaScript 平台", "JavaScript 资源"],
  ["github", "GitHub 工具", "GitHub 助手", "GitHub 文档", "GitHub 平台", "GitHub 资源"],
  ["搜索", "搜索工具", "搜索助手", "搜索文档", "搜索平台", "搜索资源"],
  ["记账", "记账工具", "记账助手", "记账文档", "记账平台", "记账资源"],
  ["日历", "日历工具", "日历助手", "日历文档", "日历平台", "日历资源"],
  ["阅读", "阅读工具", "阅读助手", "阅读文档", "阅读平台", "阅读资源"],
  ["学习", "学习工具", "学习助手", "学习文档", "学习平台", "学习资源"],
  ["论文", "论文工具", "论文助手", "论文文档", "论文平台", "论文资源"],
  ["网盘", "网盘工具", "网盘助手", "网盘文档", "网盘平台", "网盘资源"],
  ["邮箱", "邮箱工具", "邮箱助手", "邮箱文档", "邮箱平台", "邮箱资源"],
  ["音频", "音频工具", "音频助手", "音频文档", "音频平台", "音频资源"],
  ["代码", "代码工具", "代码助手", "代码文档", "代码平台", "代码资源"],
  ["markdown", "Markdown 工具", "Markdown 助手", "Markdown 文档", "Markdown 平台", "Markdown 资源"],
  ["机器学习", "机器学习工具", "机器学习助手", "机器学习文档", "机器学习平台", "机器学习资源"],
  ["人工智能", "人工智能工具", "人工智能助手", "人工智能文档", "人工智能平台", "人工智能资源"],
];

function precisionAtK(testCase: SearchEvalCase, k: number): number {
  if (k <= 0) return 0;
  const seen = new Set<string>();
  let relevant = 0;
  for (const siteId of testCase.hits) {
    if (seen.has(siteId)) continue;
    seen.add(siteId);
    if (seen.size > k) break;
    if ((testCase.relevance[siteId] ?? 0) > 0) relevant++;
  }
  return relevant / k;
}

async function runRealEvaluation(k: number) {
  const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  try {
    const repo = new Repository(db);
    const category = await repo.createCategory({ title: "真实 SearchEngine 30 词金标" });
    const cases: SearchEvalCase[] = [];
    for (let i = 0; i < REAL_GOLDEN.length; i++) {
      const [query, ...titles] = REAL_GOLDEN[i]!;
      const relevance: Record<string, number> = {};
      for (let j = 0; j < titles.length; j++) {
        const site = await repo.createSite({
          title: titles[j]!,
          url: "https://real-eval-" + i + "-" + j + ".example.com",
          categoryId: category.id,
          tags: [query],
        });
        relevance[site.id] = 3;
      }
      cases.push({ query, hits: [], relevance });
    }
    // 固定反例：q=ai 不能被 Airbnb/Gmail 的子串与热度抢入首屏。
    const airbnb = await repo.createSite({ title: "Airbnb", url: "https://www.airbnb.com", categoryId: category.id });
    const gmail = await repo.createSite({ title: "Gmail", url: "https://mail.google.com", categoryId: category.id });
    db.sqlite!.prepare("UPDATE sites SET popularity_score = ? WHERE id = ?").run(999999, airbnb.id);
    db.sqlite!.prepare("UPDATE sites SET popularity_score = ? WHERE id = ?").run(999998, gmail.id);
    const search = new SearchEngine({ db, fts: null, vectors: null }, { earlyExitExactHits: 0 });
    for (const testCase of cases) {
      const result = await search.search({ q: testCase.query, limit: 10, disablePersonal: true, disableSemantic: true });
      testCase.hits = result.hits.map((hit) => hit.siteId);
    }
    const aggregate = evaluateSearch(cases, k);
    const precision = cases.reduce((sum, c) => sum + precisionAtK(c, 5), 0) / cases.length;
    return { aggregate, precisionAt5: precision, cases };
  } finally {
    await db.close();
  }
}

// 校验一条评测样本的形状：query 非空、hits 为字符串数组、relevance 为非负数字映射；不合规即抛错。
function validateCase(value: unknown, index: number): SearchEvalCase {
  const record = value as Partial<SearchEvalCase> | null;
  if (!record || typeof record !== "object") throw new Error("第 " + index + " 条样本不是对象");
  if (typeof record.query !== "string" || record.query.trim() === "") {
    throw new Error("第 " + index + " 条样本缺少 query");
  }
  if (!Array.isArray(record.hits) || record.hits.some((h) => typeof h !== "string")) {
    throw new Error("第 " + index + " 条样本的 hits 必须是字符串数组");
  }
  if (!record.relevance || typeof record.relevance !== "object" || Array.isArray(record.relevance)) {
    throw new Error("第 " + index + " 条样本缺少 relevance 对象");
  }
  for (const [siteId, grade] of Object.entries(record.relevance)) {
    if (typeof grade !== "number" || !Number.isFinite(grade) || grade < 0) {
      throw new Error("第 " + index + " 条样本 relevance['" + siteId + "'] 必须是非负数");
    }
  }
  return {
    query: record.query,
    hits: record.hits,
    relevance: record.relevance,
  };
}

const args = parseArgs(process.argv);
if (args.real) {
  const k = args.k ?? 10;
  if (!Number.isSafeInteger(k) || k <= 0) {
    console.error("评测 k 必须是正整数");
    process.exit(1);
  }
  const real = await runRealEvaluation(k);
  const ai = real.cases.find((c) => c.query === "ai");
  const aiTop5Relevant = ai ? ai.hits.slice(0, 5).filter((id) => (ai.relevance[id] ?? 0) > 0).length : 0;
  if (args.json) {
    console.log(JSON.stringify({ real: true, k, queries: real.cases.length, aggregate: real.aggregate, precisionAt5: real.precisionAt5, aiTop5Relevant, cases: real.cases }, null, 2));
  } else {
    console.log("真实 SearchEngine 评测  queries=" + real.cases.length + "  k=" + k);
    console.log("宏平均  NDCG@" + k + "=" + real.aggregate.ndcgAtK.toFixed(4) +
      "  MRR@" + k + "=" + real.aggregate.mrrAtK.toFixed(4) +
      "  Precision@5=" + real.precisionAt5.toFixed(4));
    console.log("q=ai Top-5 相关命中=" + aiTop5Relevant + "/5  hits=" + (ai?.hits.slice(0, 5).join(",") ?? ""));
  }
  process.exit(0);
}
const fullPath = path.resolve(ROOT, args.file);
let raw: unknown;
try {
  raw = JSON.parse(readFileSync(fullPath, "utf8"));
} catch (err) {
  console.error("读取评测样本失败: " + (err instanceof Error ? err.message : String(err)));
  process.exit(1);
}

const container = raw as { k?: number; cases?: unknown } | unknown[];
const casesRaw = Array.isArray(container) ? container : container?.cases;
if (!Array.isArray(casesRaw) || casesRaw.length === 0) {
  console.error("评测样本必须包含非空 cases 数组: " + fullPath);
  process.exit(1);
}

let cases: SearchEvalCase[];
try {
  cases = casesRaw.map((c, i) => validateCase(c, i));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const fixtureK = !Array.isArray(container) ? container?.k : undefined;
const k = args.k ?? fixtureK ?? 10;
if (!Number.isSafeInteger(k) || k <= 0) {
  console.error("评测 k 必须是正整数");
  process.exit(1);
}
const aggregate = evaluateSearch(cases, k);

if (args.json) {
  console.log(JSON.stringify({ file: args.file, k, aggregate, cases: cases.map((c) => ({
    query: c.query,
    ndcgAtK: ndcgAtK(c, k),
    mrrAtK: mrrAtK(c, k),
    recallAtK: recallAtK(c, k),
  })) }, null, 2));
  process.exit(0);
}

console.log("检索离线评测  file=" + args.file + "  k=" + k + "  queries=" + aggregate.queries);
console.log("宏平均  NDCG@" + k + "=" + aggregate.ndcgAtK.toFixed(4) +
  "  MRR@" + k + "=" + aggregate.mrrAtK.toFixed(4) +
  "  Recall@" + k + "=" + aggregate.recallAtK.toFixed(4));
for (const testCase of cases) {
  console.log(
    "  " + testCase.query.padEnd(18) +
    " nDCG=" + ndcgAtK(testCase, k).toFixed(4) +
    " mrr=" + mrrAtK(testCase, k).toFixed(4) +
    " recall=" + recallAtK(testCase, k).toFixed(4),
  );
}
