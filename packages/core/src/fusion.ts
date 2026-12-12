/**
 * 多通道召回融合。
 *
 * 采用 RRF（Reciprocal Rank Fusion）——它不把不同尺度的分数硬凑（BM25 分、余弦相似度、
 * LIKE 命中数之间没有可比性），而是只依赖**排名**，因此在异构通道之间天然可比、
 * 无需调参、对单个通道的异常分数不敏感。
 *
 *   score(d) = Σ_ch contribute
 *   contribute(d) = w_ch / (k + rank_ch(d))
 *
 * coverage 乘子：同时被「关键词 + 拼音 + 语义」多路命中的站点，
 * 比只在单路偶然拿到第一名的站点更值得排前面 —— 这是抗「语义答非所问」的主要手段。
 *
 * k=60 取自 RRF 原论文的经验值。
 * 注意：k=60 会把靠前的名次压缩得很近（rrf(1) 与 rrf(10) 仅差约 15%），
 * 因此 personal 偏好作为低权重 rerank 信号进入融合；它不执行独立召回，见 personalCandidates()。
 */
import type {
  PersonalizableSite,
  PersonalizationSignals,
  SearchCandidate,
  SearchChannel,
  SearchHit,
} from "./types.ts";
import { channelWeights, searchChannels } from "./channels.ts";

export interface FusionWeights {
  /** coverage 放大强度：0 = 关闭，1 = 标准 */
  coverageStrength: number;
  /** RRF 的 k（原论文经验值 60） */
  k: number;
  /** 每通道权重（含注册表扩展的通道；未列出的通道按 0 处理） */
  [channel: string]: number;
}

/**
 * 默认权重：由信号注册表生成（四路召回 + personal rerank + 任何已注册的扩展信号）。
 * 注意：这是**构造时快照**——运行期 registerChannel 之后，
 * 调用方应显式传新的 weights 对象（fuse 的第二个参数）。
 */
export const DEFAULT_WEIGHTS: FusionWeights = {
  ...channelWeights(),
  coverageStrength: 0.35,
  k: 60,
};

/**
 * 多通道 RRF 融合：各通道按权重与排名计分（w/(k+rank)），同站多通道分数累加后按总分降序取前 N。
 * @param candidates 各通道召回候选
 * @param weights 通道权重（默认构造时快照）
 * @param limit 返回前 N 名
 * @returns 按融合分降序的命中列表
 */
export function fuse(
  candidates: SearchCandidate[],
  weights: FusionWeights = DEFAULT_WEIGHTS,
  limit = 20,
): SearchHit[] {
  const byId = new Map<string, SearchHit>();
  const channelsPerDoc = new Map<string, Set<SearchChannel>>();
  const exactTitle = new Set<string>();

  for (const c of candidates) {
    const w = weights[c.channel] ?? 0;
    if (w <= 0) continue;
    const rank = Math.max(1, c.rank);
    const value = w / (weights.k + rank);

    let hit = byId.get(c.siteId);
    if (!hit) {
      hit = { siteId: c.siteId, score: 0, contributions: {} };
      byId.set(c.siteId, hit);
    }
    const prev = hit.contributions[c.channel];
    // 同一通道可能返回重复行，只保留该通道内的最优排名
    if (!prev || rank < prev.rank) {
      if (prev) hit.score -= prev.value;
      hit.contributions[c.channel] = { rank, value };
      hit.score += value;
    }

    if (c.channel === "exact" && c.exactTitleMatch) exactTitle.add(c.siteId);
    let set = channelsPerDoc.get(c.siteId);
    if (!set) { set = new Set(); channelsPerDoc.set(c.siteId, set); }
    set.add(c.channel);
  }

  const hits = [...byId.values()];
  // 同分决胜键（CI 基线修复批）：分数 → 最优通道排名（越小越前）→ 相关性通道
  // 覆盖数（越多越前）→ siteId。旧实现同分直接比 siteId 字典序——siteId 是
  // 随机 UUID，同分站点的相对顺序等于掷骰子：生产上同库同序尚可忍，测试
  // 种子每轮新 UUID 使场景包零泄漏断言在 CI 间歇判红（分发站与竞品同分时
  // 席位随 UUID 漂移）。新决胜键先用与相关性同源的量（排名/覆盖），siteId
  // 只兜真重复的最后决胜。
  const tieKey = new Map<string, { bestRank: number; coverage: number }>();
  for (const hit of hits) {
    // coverage 只统计"相关性"通道 —— 偏好/先验通道（personal、ctr）不该抬高共识度
    const coverage =
      [...(channelsPerDoc.get(hit.siteId) ?? [])].filter((c) => c !== "personal" && c !== "ctr").length || 1;
    hit.score *= 1 + weights.coverageStrength * Math.log2(coverage);
    const ranks = Object.values(hit.contributions).flatMap((c) => (c ? [c.rank] : []));
    tieKey.set(hit.siteId, { bestRank: Math.min(...ranks), coverage });
  }

  hits.sort((a, b) => {
    // A-07：标题全等的 exact 第 1 名钉首位。RRF 总分 + coverage 乘子会让
    // 多路语义近邻（如搜 chatgpt 时的 Claude）压过精确名，违背「搜什么得
    // 什么」。只认 exactTitleMatch 标记：exact 第 1 名若只是标题包含/标签
    // 命中，仍按融合分与 CTR/个性化重排竞争。钉位只影响首位。
    const aExactTop = a.contributions.exact?.rank === 1 && exactTitle.has(a.siteId) ? 1 : 0;
    const bExactTop = b.contributions.exact?.rank === 1 && exactTitle.has(b.siteId) ? 1 : 0;
    if (bExactTop !== aExactTop) return bExactTop - aExactTop;
    if (b.score !== a.score) return b.score - a.score;
    const ka = tieKey.get(a.siteId)!;
    const kb = tieKey.get(b.siteId)!;
    if (ka.bestRank !== kb.bestRank) return ka.bestRank - kb.bestRank;
    if (ka.coverage !== kb.coverage) return kb.coverage - ka.coverage;
    return a.siteId.localeCompare(b.siteId);
  });
  return hits.slice(0, limit);
}

/* ------------------------------------------------------------------ *
 * 个性化：对已召回站点做 rerank 信号
 * ------------------------------------------------------------------ */

/**
 * 把偏好信号转成 "personal" rerank 候选（按偏好强度排名）。
 *
 * 输入 sites 必须已经是其它通道召回的结果：本函数不做全库检索，也不能发现新站点。
 * 之所以保留独立的 RRF 信号而不是事后乘系数：
 *   RRF 的 k=60 让靠前名次的分数非常接近（排 1 与排 10 只差 ~15%）。
 *   如果先算相关性、再乘一个最高 20% 的偏好系数，就能轻易把排 8 顶到排 1 前面 ——
 *   这正是"越用越懂你"变成"搜什么都搜不到"的典型翻车方式。
 *   独立信号的翻转能力由权重（默认 0.3 vs 相关性 1.0）明确限界，
 *   并且能通过 contributions 解释"它为什么排这儿"。
 */
export function personalCandidates(
  sites: Map<string, PersonalizableSite>,
  signals: PersonalizationSignals | undefined,
  opts: { limit?: number } = {},
): SearchCandidate[] {
  if (!signals) return [];
  const catSet = new Set(signals.topCategories ?? []);
  const tagSet = new Set(signals.topTags ?? []);
  const visited = new Set(signals.visitedSiteIds ?? []);
  const favorited = new Set(signals.favoriteSiteIds ?? []);
  if (catSet.size === 0 && tagSet.size === 0 && visited.size === 0 && favorited.size === 0) return [];

  const scored: Array<{ siteId: string; affinity: number }> = [];
  for (const site of sites.values()) {
    let affinity = 0;
    if (catSet.has(site.categoryId)) affinity += 0.5;
    const tagHits = site.tags.filter((t) => tagSet.has(t)).length;
    if (tagHits > 0) affinity += Math.min(0.3, 0.15 * tagHits);
    if (visited.has(site.siteId)) affinity += 0.2;
    // 收藏是比「点过」更强的偏好表达：+0.3，与 visited 拉开档位但不超过类目命中
    if (favorited.has(site.siteId)) affinity += 0.3;
    if (affinity > 0) scored.push({ siteId: site.siteId, affinity });
  }
  if (scored.length === 0) return [];

  scored.sort((a, b) => b.affinity - a.affinity || a.siteId.localeCompare(b.siteId));
  const limit = opts.limit ?? scored.length;
  return scored.slice(0, limit).map((s, i) => ({
    siteId: s.siteId,
    channel: "personal" as const,
    rank: i + 1,
    rawScore: s.affinity,
  }));
}

/* ------------------------------------------------------------------ *
 * CTR 先验：query→site 点击份额对已召回站点的有界 rerank 信号
 * ------------------------------------------------------------------ */

/** CTR 先验行（聚合层 query_site_ctr 的读面投影；score 为 null = 无先验） */
export interface CtrPriorRow {
  siteId: string;
  /** 贝叶斯平滑分（0~1）；null = clicks 未达门槛，无先验 */
  score: number | null;
}

/**
 * 把 CTR 先验转成 "ctr" rerank 候选（按先验分排名）。
 *
 * 与 personal 同立场：只给已召回站点加分、不做独立召回——
 * 热门站不能凭点击史绕过相关性召回进结果（防「热门压相关」）。
 * 翻转能力由通道权重（默认 0.5）限界：顶格贡献 0.5/61≈0.0082，
 * 只够在相关性接近的站之间换位，顶不过 exact 强命中（1.4/61≈0.023）。
 *
 * score 为 null（clicks<3 或衰减跌破门槛）的行直接丢弃：
 * 无先验 = 无此信号，不得当 0 分参与——0 分排名会把冷启动站
 * 压到已验证站之下，与「无先验 = 现状行为」冲突（见 ctr-prior.ts）。
 * 同站多行（多 query 键合并）取最高分。
 */
export function ctrCandidates(
  rows: CtrPriorRow[],
  recalledSiteIds: ReadonlySet<string>,
): SearchCandidate[] {
  const best = new Map<string, number>();
  for (const row of rows) {
    if (row.score === null || !Number.isFinite(row.score) || row.score <= 0) continue;
    if (!recalledSiteIds.has(row.siteId)) continue;
    const prev = best.get(row.siteId);
    if (prev === undefined || row.score > prev) best.set(row.siteId, row.score);
  }
  if (best.size === 0) return [];
  const scored = [...best.entries()].map(([siteId, score]) => ({ siteId, score }));
  scored.sort((a, b) => b.score - a.score || a.siteId.localeCompare(b.siteId));
  return scored.map((s, i) => ({
    siteId: s.siteId,
    channel: "ctr" as const,
    rank: i + 1,
    rawScore: s.score,
  }));
}

/** 汇总实际参与融合的通道，供前端做诚实的能力提示 */
export function channelsUsed(candidates: SearchCandidate[]): SearchChannel[] {
  const set = new Set(candidates.map((c) => c.channel));
  return searchChannels().filter((c) => set.has(c));
}
