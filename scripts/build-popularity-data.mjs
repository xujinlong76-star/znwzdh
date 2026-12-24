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
 *
 * P2 报告模式校验（154 §3，2026-12-24）：validatePopularityEntries /
 * validatePopularityMeta 为纯函数，测试与 CLI 共用、判据单点定义（P1b/P5
 * 复核共用同一导出，防漂移）。硬门默认关：报告模式只打印红集+计数并显式
 * 标注 REPORT-ONLY（红集非空退出 0，防假绿靠标注）；--hard-gate 时红集
 * 非空退出 1 且不写盘。点选+旧账清零后才开硬门（113 M4），本单不翻转。
 *   node scripts/build-popularity-data.mjs --report-data <popularity-data.json> [--hard-gate] [--banned-source-era legacy|post-p1b]
 *   node scripts/build-popularity-data.mjs --csv <csv> --report [--hard-gate]
 * effectiveDataDate/sources 的生成与落盘归 P3；P2 只验可选元数据入参，
 * 不改输出结构、不改 --check 逐字节语义、不改数据文件。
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

/** tier 阈值（154 §3.1 冻结）：score>=阈值归该档；五阈值与打分器 tierLabel 同源口径。 */
export const POPULARITY_TIER_THRESHOLDS = [
  [71.4, "T1_top100"],
  [57.1, "T2_top1k"],
  [42.9, "T3_top10k"],
  [28.6, "T4_top100k"],
  [14.3, "T5_top1m"],
];
/** tier 枚举全集（只许七值全称，裸 T3 等未知枚举红）。 */
export const POPULARITY_TIERS = [
  "T0_no_evidence", "T6_beyond1m", "T5_top1m", "T4_top100k",
  "T3_top10k", "T2_top1k", "T1_top100",
];
/** score=0 榜单串的已知形态标记；无标记的非空 source 视为未知形态。 */
const RANKED_SOURCE_RE = /(tranco:|majestic:|umbrella:|crux:|cc:|cn-ranking)/;

/** 按阈值推导 tier（score>0 用；score=0 的 T0/T6 语义由 source 形态判，见下）。 */
export function derivedPopularityTier(score) {
  for (const [threshold, tier] of POPULARITY_TIER_THRESHOLDS) {
    if (score >= threshold) return tier;
  }
  return score > 0 ? "T6_beyond1m" : "T0_no_evidence";
}

function todayString(opts) {
  return opts?.today ?? new Date().toISOString().slice(0, 10);
}

/**
 * P2 校验矩阵（154 §3.1/§3.2 修正判据，纯函数）。
 * entries: [{id,url,score,tier,source}]（evidence 字段若有与 source 同查禁用源）。
 * opts: { bannedSourceEra: "legacy"|"post-p1b"（默认 legacy，P1b 合并时翻转）、
 *         tierTolerance: number（默认 0.05，89 B 类点选后改常量）、
 *         exceptions: [{id,score,tier,expiresAt}]（C6 乙案登记，三元组逐字
 *           匹配才免 tier-mismatch，过期即红）、today: "YYYY-MM-DD" }
 * 返回 { red: [{id,url,score,tier,source,code,detail}], counts: {legacyUmbrella} }。
 * 修正判据要点：score=0 且榜单串 T0/T6 皆可（JSON 无字段区分触底/无证据，
 * 89 字面判据多红 13 条）；no_public 必须 T0；空/未知形态红。umbrella
 * legacy 只计数不入红集（现文件 6,646 条历史串），post-p1b 新数据硬红；
 * alexa/radar 任何形态恒红（radar 承 73 CC BY-NC 商用 FAIL）。
 */
export function validatePopularityEntries(entries, opts = {}) {
  const era = opts.bannedSourceEra ?? "legacy";
  const tolerance = opts.tierTolerance ?? 0.05;
  const today = todayString(opts);
  const exceptions = opts.exceptions ?? [];
  const red = [];
  let legacyUmbrella = 0;
  const push = (e, code, detail) => red.push({
    id: e?.id ?? "", url: e?.url ?? "", score: e?.score, tier: e?.tier ?? "",
    source: e?.source ?? "", code, detail,
  });

  for (const e of entries ?? []) {
    const score = e?.score;
    const tier = e?.tier ?? "";
    const source = String(e?.source ?? "");
    const evidenceText = `${source};${e?.evidence ?? ""}`.toLowerCase();

    if (/\balexa\b|alexa:/.test(evidenceText) || /\bradar\b|radar:/.test(evidenceText)) {
      push(e, "banned-source", "alexa/radar 禁用源恒红（154 §3.2）");
    }
    if (evidenceText.includes("umbrella")) {
      if (era === "post-p1b") push(e, "banned-source", "umbrella 已禁用（post-p1b 新数据硬拦）");
      else legacyUmbrella++;
    }
    if (!POPULARITY_TIERS.includes(tier)) {
      push(e, "tier-unknown", `tier 枚举非法（只许 T0–T6 全称）: ${tier || "(空)"}`);
      continue;
    }
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      push(e, "score-invalid", `score 非法（须 0–100 有限数）: ${score}`);
      continue;
    }
    if (score > 0 && !source.trim()) {
      push(e, "evidence-empty", "score>0 且 evidence/source 空");
    }

    let tierOk;
    let want;
    if (score === 0) {
      if (source.includes("no_public_rank_evidence")) {
        want = "T0_no_evidence";
        tierOk = tier === want;
      } else if (RANKED_SOURCE_RE.test(source)) {
        want = "T0_no_evidence|T6_beyond1m";
        tierOk = tier === "T0_no_evidence" || tier === "T6_beyond1m";
      } else {
        push(e, "source-unknown", `score=0 且 source 空或未知形态: ${source || "(空)"}`);
        continue;
      }
    } else if (source.includes("no_public_rank_evidence")) {
      push(e, "source-unknown", "score>0 但 source 标 no_public_rank_evidence，形态矛盾");
      continue;
    } else {
      want = derivedPopularityTier(score);
      // 容差只放行舍入方向的相邻档：score 刚过阈值可标低一档（B 类
      // 28.6/T5），刚低于阈值可标高一档；反方向（如 28.6/T3）舍入解释
      // 不了，仍红。154 原型脚本用 abs 相邻，现文件仅 B3 命中、红集不变。
      const diff = POPULARITY_TIERS.indexOf(tier) - POPULARITY_TIERS.indexOf(want);
      tierOk = tier === want
        || POPULARITY_TIER_THRESHOLDS.some(([t]) => Math.abs(score - t) <= tolerance
          && ((score >= t && diff === -1) || (score < t && diff === 1)));
    }
    if (!tierOk) {
      const exempt = exceptions.some((x) => x.id === e.id && x.score === score
        && x.tier === tier && (!x.expiresAt || x.expiresAt >= today));
      if (!exempt) push(e, "tier-mismatch", `score=${score} 应为 ${want}，实为 ${tier}`);
    }
  }
  return { red, counts: { legacyUmbrella } };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 合法日历日期（YYYY-MM-DD 且真实存在）。 */
function isValidDate(s) {
  if (!DATE_RE.test(s ?? "")) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** sources 入参归一：对象 map 或数组，值可为日期串/含日期的版本串/{snapshotDate|date|version}。 */
function sourceSnapshotDates(sources) {
  const out = [];
  const entries = Array.isArray(sources)
    ? sources.map((s) => [s?.name ?? "", s])
    : Object.entries(sources ?? {});
  for (const [name, v] of entries) {
    const raw = typeof v === "string" ? v : (v?.snapshotDate ?? v?.date ?? v?.version ?? "");
    const m = String(raw).match(/\d{4}-\d{2}-\d{2}/);
    out.push({ name, raw: String(raw), date: m ? m[0] : null });
  }
  return out;
}

/**
 * 日期/版本一致性校验（154 §3.3，纯函数；生成与落盘归 P3）。
 * meta: {version, date?, generatedAt?, effectiveDataDate?, sources?}
 * opts: {today, previous?: {effectiveDataDate, sources}}（续命证伪用）。
 * 判据：version 格式 <YYYY-MM-DD>.N 且前缀=date（date 缺省取 generatedAt
 * 日期部）；date 合法非未来；有 effectiveDataDate 则验其合法非未来、
 * <=各源快照日（写新于源日即续命红）、generatedAt>=effective；
 * 源版本全同而 effective 变新即红。
 */
export function validatePopularityMeta(meta, opts = {}) {
  const today = todayString(opts);
  const red = [];
  const push = (code, detail) => red.push({ id: "", url: "", code, detail });
  const generatedDate = String(meta?.generatedAt ?? "").slice(0, 10);
  const date = meta?.date ?? (generatedDate || null);

  const versionMatch = String(meta?.version ?? "").match(/^(\d{4}-\d{2}-\d{2})\.(\d+)$/);
  if (!versionMatch || !isValidDate(versionMatch[1])) {
    push("version-format", `version 格式非法（须 <YYYY-MM-DD>.N）: ${meta?.version ?? "(空)"}`);
  } else if (date && versionMatch[1] !== date) {
    push("version-date-mismatch", `version 前缀 ${versionMatch[1]} != date ${date}`);
  }
  if (date != null) {
    if (!isValidDate(date)) push("date-invalid", `date 非法: ${date}`);
    else if (date > today) push("date-future", `date 为未来: ${date} > ${today}`);
  }

  const effective = meta?.effectiveDataDate;
  if (effective != null) {
    if (!isValidDate(effective)) {
      push("effective-invalid", `effectiveDataDate 非法: ${effective}`);
    } else {
      if (effective > today) push("effective-future", `effectiveDataDate 为未来: ${effective}`);
      for (const s of sourceSnapshotDates(meta.sources)) {
        if (s.date && effective > s.date) {
          push("effective-after-source",
            `effectiveDataDate ${effective} 新于源 ${s.name} 快照日 ${s.date}（续命）`);
        }
      }
      if (generatedDate && isValidDate(generatedDate) && generatedDate < effective) {
        push("generated-before-effective",
          `generatedAt ${generatedDate} 早于 effectiveDataDate ${effective}`);
      }
      const prev = opts.previous;
      if (prev?.effectiveDataDate && effective > prev.effectiveDataDate
        && JSON.stringify(meta.sources ?? null) === JSON.stringify(prev.sources ?? null)) {
        push("effective-renewed-without-source-change",
          `源版本全同而 effectiveDataDate ${prev.effectiveDataDate} -> ${effective}（续命）`);
      }
    }
  }
  return { red };
}

/**
 * 纯校验+编译（不写盘）。返回 { errors: string[], data, validation }；
 * errors 非空时 data 为 null。validation 为 P2 报告模式红集（恒带，防假绿）；
 * opts.hardGate=true 时红集进 errors 并阻断，默认关（报告模式）。
 * opts 其余校验参数透传 validatePopularityEntries/Meta（bannedSourceEra /
 * tierTolerance / exceptions / today / effectiveDataDate / sources / previous）。
 */
export function buildPopularityData(csvText, navDoc, opts) {
  const { version, generatedAt, pins = EDITORIAL_PINS } = opts;
  const errors = [];
  const emptyValidation = { red: [], counts: { legacyUmbrella: 0 } };
  const rows = parseCsv(csvText);
  if (rows.length < 2) return { errors: ["CSV 无数据行"], data: null, validation: emptyValidation };
  const header = rows[0].map((h) => h.trim());
  // 取 CSV 表头里指定列的下标，缺失返回 -1
  const col = (name) => header.indexOf(name);
  for (const required of ["site_id", "href", "composite_score", "score_tier", "evidence_refs"]) {
    if (col(required) === -1) errors.push(`CSV 缺列: ${required}`);
  }
  if (errors.length > 0) return { errors, data: null, validation: emptyValidation };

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
  const entryValidation = validatePopularityEntries(entries, opts);
  const metaValidation = validatePopularityMeta(
    { version, generatedAt, effectiveDataDate: opts.effectiveDataDate, sources: opts.sources },
    opts,
  );
  const validation = {
    red: [...entryValidation.red, ...metaValidation.red],
    counts: entryValidation.counts,
  };
  if (opts.hardGate) {
    for (const r of validation.red) errors.push(`${r.id || "meta"}: ${r.code}: ${r.detail}`);
  }
  if (errors.length > 0) return { errors, data: null, validation };

  entries.sort((a, b) => (a.id < b.id ? -1 : 1));
  return {
    errors,
    validation,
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
 * 打印 P2 报告模式红集；返回退出码（hardGate 且红集非空为 1，否则 0）。
 * 报告模式红集非空显式标注 REPORT-ONLY，防「退出 0 = 全绿」假绿。
 */
function printValidationReport(validation, { hardGate, label }) {
  const { red, counts } = validation;
  for (const r of red) {
    console.log(`  RED ${r.code} ${r.id} ${r.url} score=${r.score} tier=${r.tier} ${r.detail}`);
  }
  const mode = hardGate ? "HARD-GATE" : "REPORT-ONLY（硬门关，红集不拦）";
  console.log(`[${mode}] ${label}: red=${red.length} legacyUmbrella=${counts.legacyUmbrella}`);
  return hardGate && red.length > 0 ? 1 : 0;
}

/**
 * 入口：读热度 CSV 与导航文档生成热度数据；--check 只校验不写盘，默认写 popularity-data.json。
 * --report 只打印 P2 红集不写盘；--report-data <json> 对现数据文件跑报告模式；
 * --hard-gate 时红集非空退出 1 不写盘。缺 --csv/--report-data 退出 2。
 */
function main(argv) {
  const args = {
    version: "2026-12-01.1", date: "2026-12-01", check: false, csv: null,
    report: false, reportData: null, hardGate: false, bannedSourceEra: "legacy",
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--csv") args.csv = argv[++i];
    else if (argv[i] === "--version") args.version = argv[++i];
    else if (argv[i] === "--date") args.date = argv[++i];
    else if (argv[i] === "--check") args.check = true;
    else if (argv[i] === "--report") args.report = true;
    else if (argv[i] === "--report-data") args.reportData = argv[++i];
    else if (argv[i] === "--hard-gate") args.hardGate = true;
    else if (argv[i] === "--banned-source-era") args.bannedSourceEra = argv[++i];
  }
  if (!["legacy", "post-p1b"].includes(args.bannedSourceEra)) {
    console.error(`--banned-source-era 只许 legacy|post-p1b: ${args.bannedSourceEra}`);
    process.exit(2);
  }
  if (args.reportData) {
    const data = JSON.parse(readFileSync(args.reportData, "utf8"));
    const entryValidation = validatePopularityEntries(data.entries ?? [], args);
    const metaValidation = validatePopularityMeta(data, args);
    const code = printValidationReport(
      { red: [...entryValidation.red, ...metaValidation.red], counts: entryValidation.counts },
      { hardGate: args.hardGate, label: args.reportData },
    );
    process.exit(code);
  }
  if (!args.csv) {
    console.error("用法: node scripts/build-popularity-data.mjs --csv <popularity-scores.csv> [--version X] [--date YYYY-MM-DD] [--check] [--report] [--hard-gate] | --report-data <popularity-data.json> [--hard-gate]");
    process.exit(2);
  }
  const csvText = readFileSync(args.csv, "utf8");
  const navDoc = JSON.parse(readFileSync(NAV_PATH, "utf8"));
  const { errors, data, validation } = buildPopularityData(csvText, navDoc, {
    version: args.version, generatedAt: args.date,
    hardGate: args.hardGate, bannedSourceEra: args.bannedSourceEra,
  });
  if (args.report || validation.red.length > 0) {
    printValidationReport(validation, { hardGate: args.hardGate, label: args.csv });
  }
  if (errors.length > 0) {
    console.error(`校验失败（${errors.length} 项）：`);
    for (const e of errors) console.error("  - " + e);
    process.exit(1);
  }
  if (args.report) return;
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
