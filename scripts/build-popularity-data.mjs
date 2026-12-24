#!/usr/bin/env node
/**
 * 知名度数据文件生成器（方案 A，2026-12-01）。
 *
 * 把分数 CSV（Tranco/Majestic/Umbrella/CrUX/CommonCrawl 合成 composite_score，
 * 口径见证据目录 02-popularity-methodology.md）编译为入仓的版本化数据文件
 * apps/api/src/popularity-data.json，供 seed 回填写入 sites.popularity_* 列。
 *
 * 校验（任一失败即非零退出，不写文件）：
 *   - site_id 唯一、非空；
 *   - composite_score 为空 = 已评估但无公开排名证据 → score 0、
 *     source = no_public_rank_evidence@<evidence_refs>（协调者裁决 2026-12-02：
 *     与「未评估」区分——未评估只发生在数据文件未回填时，source 为 NULL）；
 *     非空必须是 0–100 的有限数；
 *   - 种子覆盖完整：navigation.json 的每个 id 必须在 CSV 中（缺失逐项报错）。
 *     CSV 中多出的 id 是实况库全集条目（live-only，2026-12-02 全集打分）：
 *     允许入表并计入 entryCounts.liveOnly；种子 id 打错时真实 id 会触发
 *     「navigation.json 有、CSV 无」报错，守卫不因放行多出 id 而失效。
 *     全新种子库回填时 live-only 条目无站可匹配，计入 unmatched 报告（非错误）。
 *
 * editorial pin：官方入口叶（如考试备考的官方报名站）须排在培训机构之前，
 * 这是编辑意图而非知名度结果。pin 清单在下方 EDITORIAL_PINS 显式维护，
 * 生成时校验 pin 的 id 必须存在于站集；pin 站在叶内排 popularity 之前
 * （排序键见 packages/core/src/ranking.ts compareSitesByPopularityRank）。
 *
 * 用法：
 *   node scripts/build-popularity-data.mjs --csv <popularity-scores.csv> [--version 2026-12-01.1] [--date 2026-12-01] [--check]
 *   --check 只校验并与现文件比对（不一致退出 1），不写盘。
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const NAV_PATH = join(ROOT, "apps", "web-overlay", "src", "navsphere", "content", "navigation.json");
export const OUT_PATH = join(ROOT, "apps", "api", "src", "popularity-data.json");

/**
 * editorial pin 样例（考试备考官方站，taxonomy 审计 C-31/C-32：官方报名与查询 8 站）。
 * 理由：官方报名入口须保持权威感、不与培训广告混排（01 机制报告 §4.2）。
 * 培训机构（华图/中公/粉笔/新东方在线）不 pin，按知名度排。
 */
export const EDITORIAL_PINS = {
  // 与现 popularity-data.json pins dict 逐字一致（20 条：10 UUID + 10 nav-；
  // 线248 D1 修复：此前 20 条全 nav- id 与 json 分叉，regen 必报 pin 不存在
  // 且 10 站丢 pin。一致性源读守卫见 build-popularity-data.test.mjs）。
  "5265e9ca-861e-4a24-8682-f88e11f952a5": "学习强国",
  "a4c8ef42-6918-4f6c-878e-620fe01a6e88": "生态环境部",
  "210e0613-b2ee-4bde-86ee-8ba3ac61ba7c": "国家林业和草原局",
  "nav-310cb47c7ebb": "考研网上报名",
  "nav-7465492db41a": "2027年国家公务员考试专题",
  "nav-c6c24bd6dc9e": "国家公务员局",
  "nav-aa744c865a4c": "全国大学英语四、六级考试官网",
  "nav-1675e073090f": "四六级成绩查询",
  "nav-0e97e3d46aa7": "中央机关公开遴选和公开选调专题",
  "nav-d50d05676f74": "国家政务服务平台",
  "nav-e37f051563b4": "12333 人社服务",
  "nav-04935b9c3b6a": "全国排污许可证管理信息平台",
  "nav-5cf3891dd34c": "国家信访局",
  "e56eff0f-bb2b-4d82-835a-05862193d543": "中国研究生招生信息网 (研招网)",
  "6c49f21d-01ba-4157-93d7-88c1d8c78eb8": "国家医疗保障局",
  "4a8bc09b-22f0-420c-a916-273c8ef88d40": "中国政府网",
  "7f8cf651-d681-4f2a-ac08-20cd0c5d4435": "国家税务总局",
  "3aa76388-ffb1-43e9-bb28-98bd6dd87344": "国家网信办举报中心",
  "23208230-2176-4a36-b564-cd71a696d224": "中国教育考试网",
  "3bcb35d8-9d48-4c09-874b-491f4fe48353": "中华人民共和国公安部",
};

/** 极简 CSV 解析：支持双引号包裹与 "" 转义（分数 CSV 的 evidence_refs 含分号，标题可能含逗号）。 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field); field = ""; rows.push(row); row = []; }
    else if (ch !== "\r") field += ch;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r[0] ?? "") !== "");
}

/**
 * 收集导航文档里全部站点 id（含根直挂与子分类下）。
 * @param doc 导航文档
 * @returns 站点 id 列表（按文档顺序，含重复）
 */
export function collectNavSiteIds(doc) {
  const ids = [];
  for (const cat of doc?.navigationItems ?? []) {
    for (const it of cat?.items ?? []) ids.push(it?.id);
    for (const sc of cat?.subCategories ?? []) {
      for (const it of sc?.items ?? []) ids.push(it?.id);
    }
  }
  return ids;
}

/**
 * 纯校验+编译（不写盘）。返回 { errors: string[], data }；errors 非空时 data 为 null。
 */
export function buildPopularityData(csvText, navDoc, { version, generatedAt, pins = EDITORIAL_PINS }) {
  const errors = [];
  const rows = parseCsv(csvText);
  if (rows.length < 2) return { errors: ["CSV 无数据行"], data: null };
  const header = rows[0].map((h) => h.trim());
  // 取 CSV 表头里指定列的下标，缺失返回 -1
  const col = (name) => header.indexOf(name);
  for (const required of ["site_id", "href", "composite_score", "score_tier", "evidence_refs"]) {
    if (col(required) === -1) errors.push(`CSV 缺列: ${required}`);
  }
  if (errors.length > 0) return { errors, data: null };

  const entries = [];
  const seen = new Set();
  for (const r of rows.slice(1)) {
    const id = (r[col("site_id")] ?? "").trim();
    const url = (r[col("href")] ?? "").trim();
    const rawScore = (r[col("composite_score")] ?? "").trim();
    const tier = (r[col("score_tier")] ?? "").trim();
    const evidence = (r[col("evidence_refs")] ?? "").trim();
    if (!id) { errors.push("存在空 site_id 行"); continue; }
    if (seen.has(id)) { errors.push(`site_id 重复: ${id}`); continue; }
    seen.add(id);
    if (!url) errors.push(`${id}: href 为空`);
    let score = 0;
    let source = "";
    if (rawScore !== "") {
      score = Number(rawScore);
      if (!Number.isFinite(score) || score < 0 || score > 100) {
        errors.push(`${id}: composite_score 非法（须 0–100）: ${rawScore}`);
        continue;
      }
      source = evidence;
    } else {
      // 已评估、无公开排名证据（裁决 2026-12-02）：source 显式标记，与「未评估」（未回填）区分
      source = evidence ? `no_public_rank_evidence@${evidence}` : "no_public_rank_evidence";
    }
    const entry = { id, url, score, tier, source };
    if (pins[id]) entry.pin = true;
    entries.push(entry);
  }

  const navIds = new Set(collectNavSiteIds(navDoc));
  // 种子覆盖必须完整；CSV 多出的 id 为实况全集条目（live-only），放行并计数。
  for (const id of navIds) if (!seen.has(id)) errors.push(`navigation.json 有、CSV 无: ${id}`);
  const liveOnlyCount = [...seen].filter((id) => !navIds.has(id)).length;
  for (const pinId of Object.keys(pins)) {
    if (!seen.has(pinId)) errors.push(`EDITORIAL_PINS 指向不存在的站: ${pinId}`);
  }
  if (errors.length > 0) return { errors, data: null };

  entries.sort((a, b) => (a.id < b.id ? -1 : 1));
  return {
    errors,
    data: {
      version,
      generatedAt,
      source: "popularity-scores.csv（Tranco/Majestic/Umbrella/CrUX/CommonCrawl 合成 composite_score，口径见 02-popularity-methodology.md；2026-12-02 全集版覆盖种子站 + 实况库全集站，平台目录条目含 +platform_catalog 折扣）",
      scoreScale: "0-100；score=0 且 source=no_public_rank_evidence@… = 已评估、无公开排名证据（叶内排尾）；source 为空仅表示数据文件未回填",
      entryCounts: { seed: navIds.size, liveOnly: liveOnlyCount },
      pins,
      entries,
    },
  };
}

/**
 * 入口：读热度 CSV 与导航文档生成热度数据；--check 只校验不写盘，默认写 popularity-data.json。
 * 缺 --csv 或校验失败退出非 0，不写盘。
 */
function main(argv) {
  const args = { version: "2026-12-01.1", date: "2026-12-01", check: false, csv: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--csv") args.csv = argv[++i];
    else if (argv[i] === "--version") args.version = argv[++i];
    else if (argv[i] === "--date") args.date = argv[++i];
    else if (argv[i] === "--check") args.check = true;
  }
  if (!args.csv) {
    console.error("用法: node scripts/build-popularity-data.mjs --csv <popularity-scores.csv> [--version X] [--date YYYY-MM-DD] [--check]");
    process.exit(2);
  }
  const csvText = readFileSync(args.csv, "utf8");
  const navDoc = JSON.parse(readFileSync(NAV_PATH, "utf8"));
  const { errors, data } = buildPopularityData(csvText, navDoc, { version: args.version, generatedAt: args.date });
  if (errors.length > 0) {
    console.error(`校验失败（${errors.length} 项）：`);
    for (const e of errors) console.error("  - " + e);
    process.exit(1);
  }
  const rendered = JSON.stringify(data, null, 2) + "\n";
  const pinned = data.entries.filter((e) => e.pin).length;
  const noEvidence = data.entries.filter((e) => e.source.startsWith("no_public_rank_evidence")).length;
  if (args.check) {
    const current = existsSync(OUT_PATH) ? readFileSync(OUT_PATH, "utf8") : "";
    if (current !== rendered) {
      console.error("popularity-data.json 与 CSV 生成结果不一致，请重跑生成器");
      process.exit(1);
    }
    console.log(`check 通过：${data.entries.length} 站（种子 ${data.entryCounts.seed} + 实况全集 ${data.entryCounts.liveOnly}，pin ${pinned}，无证据 ${noEvidence}），与现文件一致`);
    return;
  }
  writeFileSync(OUT_PATH, rendered);
  console.log(`已写 ${OUT_PATH}：${data.entries.length} 站（种子 ${data.entryCounts.seed} + 实况全集 ${data.entryCounts.liveOnly}，pin ${pinned}，无证据 ${noEvidence}），version=${data.version}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
