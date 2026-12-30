/**
 * 80 条搜索金标集周跑评测纯函数库（被 scripts/run-search-golden-weekly.mjs 与单测共用）。
 *
 * 与 scripts/lib/search-recall.mjs 的分工：
 * - search-recall 负责回归护栏（expect / forbid / didYouMean 逐条阻断）；
 * - 本模块负责周期性质量度量：Top1 / Top3 / TopK 命中率、零结果率、MRR@K 与分桶明细。
 */
import { hostOf, matchSite } from "./search-recall.mjs";

export const GOLDEN_CATEGORIES = [
  "brand_en",
  "brand_zh",
  "pinyin",
  "category_task",
  "description_longtail",
  "alias_variant",
];

const CATEGORY_SET = new Set(GOLDEN_CATEGORIES);

function round4(n) {
  return Math.round(n * 10_000) / 10_000;
}

/** 校验金标集文件结构与完整性（重复词、空期望、非法分类一律抛错）。 */
export function validateGoldenSet(raw, options = {}) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.cases)) {
    throw new Error("金标集必须包含 cases 数组");
  }
  const cases = raw.cases;
  if (cases.length === 0) throw new Error("金标集 cases 不能为空");
  if (typeof options.exactCount === "number" && cases.length !== options.exactCount) {
    throw new Error(`金标集条目数不符：期望 ${options.exactCount}，实际 ${cases.length}`);
  }
  const seenIds = new Set();
  const seenQueries = new Set();
  return cases.map((c, i) => {
    const where = `第 ${i + 1} 条`;
    if (!c || typeof c !== "object") throw new Error(`${where} 不是对象`);
    const id = String(c.id ?? "").trim();
    if (!id) throw new Error(`${where} 缺 id`);
    if (seenIds.has(id)) throw new Error(`${where} id 重复：${id}`);
    seenIds.add(id);

    const query = String(c.query ?? "").trim();
    if (!query) throw new Error(`${where}（${id}）query 不能为空`);
    const qKey = query.toLowerCase();
    if (seenQueries.has(qKey)) throw new Error(`${where}（${id}）query 重复：${query}`);
    seenQueries.add(qKey);

    const category = String(c.category ?? "").trim();
    if (!CATEGORY_SET.has(category)) {
      throw new Error(`${where}（${id}）category 非法：${category}`);
    }

    if (!Array.isArray(c.expect) || c.expect.length === 0) {
      throw new Error(`${where}（${id}）必须提供非空 expect 匹配列表`);
    }
    for (const m of c.expect) {
      if (!String(m?.host ?? "").trim() && !String(m?.title ?? "").trim()) {
        throw new Error(`${where}（${id}）expect 项必须至少包含 host 或 title`);
      }
    }
    const note = String(c.note ?? "").trim();
    if (!note) throw new Error(`${where}（${id}）缺 note`);
    return { id, query, category, expect: c.expect, note };
  });
}

/** 评估单条金标查询在返回站点列表（按名次排序）上的命中情况。 */
export function evaluateGoldenCase(testCase, sites, k = 10) {
  const top = (sites ?? []).slice(0, k).filter(Boolean);
  let rank = null;
  let matchedBy = null;
  for (let i = 0; i < top.length; i++) {
    for (const m of testCase.expect) {
      if (matchSite(top[i], m)) {
        rank = i + 1;
        matchedBy = m.host ?? m.title;
        break;
      }
    }
    if (rank !== null) break;
  }
  return {
    id: testCase.id,
    query: testCase.query,
    category: testCase.category,
    totalHits: top.length,
    isZeroResult: top.length === 0,
    rank,
    hitTop1: rank === 1,
    hitTop3: rank !== null && rank <= 3,
    hitTopK: rank !== null && rank <= k,
    matchedBy,
    top3: top.slice(0, 3).map((s) => `${s.title} (${hostOf(s.url)})`),
  };
}

/** 汇总 Top1 / Top3 / TopK 命中率、零结果率、MRR@K 与分桶统计。 */
export function summarizeGoldenResults(rows, k = 10) {
  const total = rows.length;
  const top1Hits = rows.filter((r) => r.hitTop1).length;
  const top3Hits = rows.filter((r) => r.hitTop3).length;
  const topKHits = rows.filter((r) => r.hitTopK).length;
  const zeroResults = rows.filter((r) => r.isZeroResult).length;
  const rrSum = rows.reduce((sum, r) => sum + (r.rank !== null ? 1 / r.rank : 0), 0);

  const byCategory = {};
  for (const cat of GOLDEN_CATEGORIES) {
    const sub = rows.filter((r) => r.category === cat);
    if (sub.length === 0) continue;
    const c1 = sub.filter((r) => r.hitTop1).length;
    const c3 = sub.filter((r) => r.hitTop3).length;
    const cz = sub.filter((r) => r.isZeroResult).length;
    byCategory[cat] = {
      total: sub.length,
      top1Hits: c1,
      top1Rate: round4(c1 / sub.length),
      top3Hits: c3,
      top3Rate: round4(c3 / sub.length),
      zeroResults: cz,
      zeroResultRate: round4(cz / sub.length),
    };
  }

  return {
    k,
    total,
    top1Hits,
    top1Rate: total > 0 ? round4(top1Hits / total) : 0,
    top3Hits,
    top3Rate: total > 0 ? round4(top3Hits / total) : 0,
    topKHits,
    topKRate: total > 0 ? round4(topKHits / total) : 0,
    zeroResults,
    zeroResultRate: total > 0 ? round4(zeroResults / total) : 0,
    mrrAtK: total > 0 ? round4(rrSum / total) : 0,
    byCategory,
  };
}

/** 格式化周报摘要与未进 Top3 明细（最多展示 20 条便于工单定位）。 */
export function formatGoldenReport(summary, rows, sourceLabel = "") {
  const pct = (v) => `${(v * 100).toFixed(2)}%`;
  const lines = [
    `搜索金标集周报${sourceLabel ? ` · 来源=${sourceLabel}` : ""} · k=${summary.k} · 用例=${summary.total}`,
    `Top1 命中率：${summary.top1Hits}/${summary.total} (${pct(summary.top1Rate)})`,
    `Top3 命中率：${summary.top3Hits}/${summary.total} (${pct(summary.top3Rate)})`,
    `Top${summary.k} 命中率：${summary.topKHits}/${summary.total} (${pct(summary.topKRate)})`,
    `零结果率：${summary.zeroResults}/${summary.total} (${pct(summary.zeroResultRate)})`,
    `MRR@${summary.k}：${summary.mrrAtK.toFixed(4)}`,
    "",
    "分类明细：",
  ];
  for (const [cat, stat] of Object.entries(summary.byCategory)) {
    lines.push(
      `  - ${cat.padEnd(20, " ")} n=${String(stat.total).padStart(2)}  Top1=${pct(stat.top1Rate)}  Top3=${pct(stat.top3Rate)}  Zero=${pct(stat.zeroResultRate)}`,
    );
  }
  const misses = rows.filter((r) => !r.hitTop3);
  if (misses.length > 0) {
    lines.push("", `未进 Top3 明细（共 ${misses.length} 条，展示前 ${Math.min(20, misses.length)} 条）：`);
    for (const m of misses.slice(0, 20)) {
      lines.push(
        `  · [${m.id}/${m.category}] "${m.query}" rank=${m.rank ?? "MISS"} hits=${m.totalHits} top3=${m.top3.join("、") || "（空）"}`,
      );
    }
  }
  return lines.join("\n");
}
