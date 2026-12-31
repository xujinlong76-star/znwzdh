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
  // 考试备考官方 8 站（C-31/C-32）
  "nav-9e4479deb10f": "研招网（官方报名入口）",
  "nav-310cb47c7ebb": "考研网上报名（官方报名入口）",
  "nav-7465492db41a": "2027年国家公务员考试专题（国家公务员局官方专题）",
  "nav-e0fd05b63d6d": "中国教育考试网（教育部教育考试院）",
  "nav-c6c24bd6dc9e": "国家公务员局（官方招考发布主体）",
  "nav-aa744c865a4c": "全国大学英语四、六级考试官网（官方）",
  "nav-1675e073090f": "四六级成绩查询（官方查询入口）",
  "nav-0e97e3d46aa7": "中央机关公开遴选和公开选调专题（官方专题）",
  // 政务办事叶官方站（数据线 2026-12-02：官方入口叶的官方站，逐个列明）
  "nav-9091518d1b44": "中国政府网（国务院官方门户）",
  "nav-d798930a89ac": "国家网信办举报中心（官方举报入口）",
  "nav-5cf3891dd34c": "国家信访局（官方信访入口）",
  "nav-84cb66fcdde7": "公安部（官方政务入口）",
  "nav-7260145fc032": "国家税务局（官方办税入口）",
  "nav-afd6d4d87e3a": "国家医保局（官方医保入口）",
  "nav-e75c46240bd4": "国家林业和草原局（官方政务入口）",
  "nav-e37f051563b4": "12333 人社服务（官方社保入口）",
  "nav-f2314bb899c1": "生态环境部（官方政务入口）",
  "nav-04935b9c3b6a": "全国排污许可证管理信息平台（官方申报入口）",
  "nav-fa7d39d1fec0": "学习强国（官方学习平台）",
  // 国家政务服务平台（本轮新增站）：id 由导航构建按规范化 URL 派生，构建后在此补登
  "nav-d50d05676f74": "国家政务服务平台（国务院官方政务服务入口）",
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

export const USAGE =
  "用法: node scripts/build-popularity-data.mjs --csv <popularity-scores.csv> [--version X] [--date YYYY-MM-DD] [--check]";

const VALUE_FLAGS = new Set(["csv", "version", "date"]);

/**
 * 严格参数解析（fail-closed）：未知参数、位置参数、缺值（含等号空值、值位被下一
 * flag 占据）、重复传值、布尔 flag 带值、非法 --date 一律抛错，绝不静默忽略——
 * 否则 `--chek` 拼错会把只校验变成写盘覆盖 popularity-data.json，`--csv --check`
 * 会把 flag 当路径，`--version` 缺值会把 undefined 写进数据文件。
 * 支持 --flag=value 形式（此前被静默忽略）。
 */
export function parseArgs(argv) {
  const args = { version: "2026-12-01.1", date: "2026-12-01", check: false, csv: null, help: false };
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      args.help = true;
      continue;
    }
    if (token === "--check") {
      args.check = true;
      continue;
    }
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(token);
    if (!m || !VALUE_FLAGS.has(m[1])) {
      throw new Error(`未知参数: ${token}`);
    }
    const name = m[1];
    if (seen.has(name)) throw new Error(`参数重复: --${name}`);
    seen.add(name);
    let value = m[2];
    if (value === undefined) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error(`参数 --${name} 缺值`);
      }
      value = next;
      i++;
    }
    if (value === "") throw new Error(`参数 --${name} 缺值（等号后为空）`);
    args[name] = value;
  }
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(args.date);
  const d = dm ? new Date(Date.UTC(+dm[1], +dm[2] - 1, +dm[3])) : null;
  if (!d || d.getUTCFullYear() !== +dm[1] || d.getUTCMonth() !== +dm[2] - 1 || d.getUTCDate() !== +dm[3]) {
    throw new Error(`--date 必须是真实日期 YYYY-MM-DD，收到: ${args.date}`);
  }
  if (!args.help && !args.csv) {
    throw new Error("缺 --csv <popularity-scores.csv>");
  }
  return args;
}

/**
 * 入口：读热度 CSV 与导航文档生成热度数据；--check 只校验不写盘，默认写 popularity-data.json。
 * 参数错误 exit 2、校验失败 exit 1，均不写盘；--help 只打印用法 exit 0。
 */
function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`参数错误: ${err.message}`);
    console.error(USAGE);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    return;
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
