/**
 * query→site CTR 先验的纯函数层（P1-1 1e 聚合层）。
 *
 * 背景：点击信号此前只喂 LinUCB 学**通道权重**，query→site 层面的先验
 * 不存在——fuse() 无 CTR 项，impression 前端零发送（无曝光分母）。
 * 本模块只提供聚合与评分的纯计算：归一化键、贝叶斯平滑、点击门槛。
 * 聚合落库在 store（query_site_ctr），融合接入（fuse 的 ctr 通道）
 * 排 P11-B 合入后另线——这里先把口径钉死，接入时不改语义。
 *
 * 口径（recon-p11.md 1e 定版）：
 *  - query_norm = NFKC + trim + lower + 空白折叠，与搜索归一化同口径，
 *    上限 200 字符（与前端 query 上限一致）；
 *  - score = clicks / (denominator + α)，α=20 为全局先验强度——
 *    少量点击不把分数顶满，同 query 内按份额区分，天然弱化位置偏差；
 *  - 分母优先用曝光 impressions（真实曝光），曝光为 0 时回落同 query
 *    的搜索次数 searches（impression 补数前的存量数据只有这个分母）；
 *  - clicks < 3 不产出先验（返回 null）：冷启动 = 无先验 = 现状行为，
 *    一次点击不得置顶；衰减把 clicks 压破门槛时先验同样消失。
 */

/** 产出先验的最小（衰减后）点击数 */
export const CTR_MIN_CLICKS = 3;

/** 贝叶斯平滑先验强度 α：等效于先验地假设 α 次曝光 0 点击 */
export const CTR_PRIOR_ALPHA = 20;

/** query_norm 长度上限（与前端 query 截断同口径） */
export const CTR_QUERY_MAX_LENGTH = 200;

/**
 * 把原始查询词归一成 CTR 聚合键。
 * 空查询返回 null（不产键）：无词点击不属于任何 query 先验。
 */
export function normalizeCtrQuery(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const norm = raw
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .slice(0, CTR_QUERY_MAX_LENGTH)
    .trim();
  return norm ? norm : null;
}

export interface CtrCounts {
  /** 衰减后的点击计数（可为小数） */
  clicks: number;
  /** 衰减后的曝光计数（可为小数） */
  impressions: number;
  /** 同 query 衰减后的搜索次数（曝光缺失时的分母回落） */
  searches: number;
}

/**
 * 贝叶斯平滑 CTR 先验分。
 * 返回 null = 无先验（clicks 未达门槛或分母为 0），调用方按「无此信号」处理，
 * 不得把 null 当 0 分参与排序——0 分会把冷启动站压到已验证站之下，
 * 与「无先验 = 现状行为」的口径冲突。
 */
export function ctrPriorScore(counts: CtrCounts): number | null {
  const { clicks, impressions, searches } = counts;
  if (!Number.isFinite(clicks) || clicks < CTR_MIN_CLICKS) return null;
  const denominator = impressions > 0 ? impressions : searches;
  if (!Number.isFinite(denominator) || denominator <= 0) return null;
  const score = clicks / (denominator + CTR_PRIOR_ALPHA);
  // 曝光漏采时 clicks 可大于分母：钳到 [0,1]，先验只表达份额不表达绝对热度
  return Math.min(1, Math.max(0, score));
}
