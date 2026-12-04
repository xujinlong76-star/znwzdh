// @core-mirror:parity-ignore-start
// 本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑。
// 事实源：packages/core/src/hyperbolic.ts
// 同步命令：node scripts/sync-core-mirrors.mjs
// 一致性守门：node scripts/sync-core-mirrors.mjs --check（CI 可加）
// @core-mirror:parity-ignore-end
/**
 * Poincaré Ball Hyperbolic Geometry & Alternative Inference Engine
 * (庞加莱双曲空间度量与平替推理引擎)
 *
 * 核心设计目标：
 * 突破欧氏空间在树形分类和深层拓扑中的维度膨胀失真（Distortion）。
 * 利用双曲空间指数级体积增长特性，精确计算技术工具间的测地线距离，
 * 并结合抽象层级模长一致性，推导出高置信度的平替竞品（Alternatives）与上下游依赖。
 */

export const EPSILON = 1e-5;

/**
 * 欧式范数（模长）：||v||
 */
export function euclideanNorm(v: number[]): number {
  const sumSq = v.reduce((sum, val) => sum + val * val, 0);
  return Math.sqrt(sumSq);
}

/**
 * 欧氏内积：<u, v>
 */
export function euclideanDot(u: number[], v: number[]): number {
  return u.reduce((sum, val, idx) => sum + val * (v[idx] ?? 0), 0);
}

/**
 * 将向量约束在开放双曲球内部：||x|| <= 1 - EPSILON
 */
export function clampToBall(v: number[], maxNorm = 1.0 - EPSILON): number[] {
  const norm = euclideanNorm(v);
  if (norm < maxNorm) return [...v];
  const scale = maxNorm / (norm + 1e-12);
  return v.map((val) => val * scale);
}

/**
 * 把检索向量投影到庞加莱球内的**固定半径**。
 *
 * 为什么单独有这个函数：端点早先是取 embedding 的**前 16 维**再乘 0.6。
 * bge 这类模型的语义摊在全部 512 维上，前 16 维只是一个随机子空间——
 * 用它算测地线距离会把真近邻的先后次序打乱。实测（data/navhub.db，993 个有向量的站点）：
 * Obsidian 的「同类产品」按截断投影给出 Geek Uninstaller / Free Download Manager /
 * Motrix，而按全维余弦给出 Logseq、思源笔记、有道云笔记、Joplin、印象笔记、Typora。
 *
 * 固定半径同时解决第二件事：候选全部落在同一球面上，`||u|| ≈ ||v||` 恒成立，
 * 平替得分里的「模长层级一致性」惩罚项不再退化成噪声，排序与余弦同序——
 * 这才是这个端点想表达的语义。零向量/非有限值返回 null，调用方据此跳过（没有向量就没有语义证据）。
 */
export function projectEmbeddingToBall(
  embedding: ArrayLike<number> | null | undefined,
  radius = 0.6,
): number[] | null {
  if (!embedding || embedding.length === 0) return null;
  if (!(radius > 0) || radius >= 1) return null;
  const values: number[] = [];
  for (let i = 0; i < embedding.length; i++) {
    const val = Number(embedding[i]);
    if (!Number.isFinite(val)) return null;
    values.push(val);
  }
  const norm = euclideanNorm(values);
  if (norm <= 1e-12) return null;
  return clampToBall(values.map((val) => (val / norm) * radius));
}

/**
 * 原点处的指数映射：将欧氏切空间向量映射到庞加莱球
 * exp_0(v) = tanh(||v||) * (v / ||v||)
 */
export function expMap0(v: number[]): number[] {
  const norm = euclideanNorm(v);
  if (norm < 1e-12) return v.map(() => 0);
  const factor = Math.tanh(norm) / norm;
  return clampToBall(v.map((val) => val * factor));
}

/**
 * 原点处的对数映射：将庞加莱球内点映射回欧氏切空间
 * log_0(y) = artanh(||y||) * (y / ||y||)
 */
export function logMap0(y: number[]): number[] {
  const clamped = clampToBall(y);
  const norm = euclideanNorm(clamped);
  if (norm < 1e-12) return clamped.map(() => 0);
  // artanh(x) = 0.5 * ln((1 + x) / (1 - x))
  const safeNorm = Math.min(1.0 - 1e-7, norm);
  const artanh = 0.5 * Math.log((1 + safeNorm) / (1 - safeNorm));
  const factor = artanh / safeNorm;
  return clamped.map((val) => val * factor);
}

/**
 * 莫比乌斯加法 (Möbius Addition in Poincaré Ball)
 * u ⊕ v = ((1 + 2<u, v> + ||v||^2) u + (1 - ||u||^2) v) / (1 + 2<u, v> + ||u||^2 ||v||^2)
 */
export function mobiusAdd(u: number[], v: number[]): number[] {
  assertSameDim(u, v, "mobiusAdd");
  const uClamped = clampToBall(u);
  const vClamped = clampToBall(v);

  const uNormSq = uClamped.reduce((sum, val) => sum + val * val, 0);
  const vNormSq = vClamped.reduce((sum, val) => sum + val * val, 0);
  const uDotV = euclideanDot(uClamped, vClamped);

  const denom = 1 + 2 * uDotV + uNormSq * vNormSq;
  if (Math.abs(denom) < 1e-12) return clampToBall(uClamped);

  const coeffU = 1 + 2 * uDotV + vNormSq;
  const coeffV = 1 - uNormSq;

  const result = uClamped.map((ui, idx) => (coeffU * ui + coeffV * (vClamped[idx] ?? 0)) / denom);
  return clampToBall(result);
}

/**
 * 庞加莱测地线距离 (Poincaré Geodesic Distance)
 * d_B(u, v) = arcosh(1 + 2 * ||u - v||^2 / ((1 - ||u||^2) * (1 - ||v||^2)))
 */
function assertSameDim(u: number[], v: number[], fn: string): void {
  if (u.length !== v.length) throw new Error(`${fn} 维度不一致: ${u.length} vs ${v.length}（检查 embedding 模型是否混用）`);
}

// 庞加莱双曲空间两点间测地线距离（维度须一致）
export function poincareDistance(u: number[], v: number[]): number {
  assertSameDim(u, v, "poincareDistance");
  const uClamped = clampToBall(u);
  const vClamped = clampToBall(v);

  let diffSq = 0;
  for (let i = 0; i < uClamped.length; i++) {
    const diff = (uClamped[i] ?? 0) - (vClamped[i] ?? 0);
    diffSq += diff * diff;
  }


  const uNormSq = uClamped.reduce((sum, val) => sum + val * val, 0);
  const vNormSq = vClamped.reduce((sum, val) => sum + val * val, 0);

  const denom = (1 - uNormSq) * (1 - vNormSq);
  if (denom <= 0) return 30.0; // 上界截断保护

  const delta = 1 + (2 * diffSq) / denom;
  const safeDelta = Math.max(1.0, delta);

  // arcosh(x) = ln(x + sqrt(x^2 - 1))
  return Math.log(safeDelta + Math.sqrt(Math.max(0, safeDelta * safeDelta - 1)));
}

/**
 * 双曲空间中的平替相关度计算
 * 平替判定原则：
 * 1. 测地线距离相近 (Geodesic proximity)
 * 2. 模长层级一致性 (Norm Equivalence: ||u|| ≈ ||v||，说明处于同级抽象深度)
 */
export function computeHyperbolicAlternativeScore(
  u: number[],
  v: number[],
  options?: { sigma?: number; beta?: number }
): number {
  const sigma = options?.sigma ?? 2.5;
  const beta = options?.beta ?? 1.5;

  const dist = poincareDistance(u, v);
  const uNorm = euclideanNorm(clampToBall(u));
  const vNorm = euclideanNorm(clampToBall(v));

  // 深度一致性惩罚因子 [0, 1]
  const depthDiff = Math.abs(uNorm - vNorm);
  const depthParity = Math.pow(Math.max(0, 1 - depthDiff), beta);

  // 测地线距离衰减
  const distAffinity = Math.exp(-dist / sigma);

  return Number((distAffinity * depthParity).toFixed(4));
}

export interface HyperbolicNode {
  id: string;
  name: string;
  category?: string;
  embedding: number[];
}

export interface HyperbolicAlternativeMatch {
  targetId: string;
  name: string;
  geodesicDistance: number;
  alternativeScore: number;
}

/**
 * 在节点集合中推导 Top-K 最佳平替
 */
export function findTopAlternativesInHyperbolicSpace(
  queryNode: HyperbolicNode,
  candidates: HyperbolicNode[],
  limit = 5
): HyperbolicAlternativeMatch[] {
  const results: HyperbolicAlternativeMatch[] = [];
  const qNorm = euclideanNorm(clampToBall(queryNode.embedding));

  for (const cand of candidates) {
    if (cand.id === queryNode.id) continue;
    const dist = poincareDistance(queryNode.embedding, cand.embedding);
    // 复用 dist，避免 computeHyperbolicAlternativeScore 内部重复计算一次距离
    const cNorm = euclideanNorm(clampToBall(cand.embedding));
    const sigma = 2.5, beta = 1.5;
    const depthParity = Math.pow(Math.max(0, 1 - Math.abs(qNorm - cNorm)), beta);
    const score = Number((Math.exp(-dist / sigma) * depthParity).toFixed(4));

    results.push({
      targetId: cand.id,
      name: cand.name,
      geodesicDistance: Number(dist.toFixed(4)),
      alternativeScore: score,
    });
  }

  results.sort((a, b) => b.alternativeScore - a.alternativeScore);
  return results.slice(0, limit);
}


/**
 * -------------------------------------------------------------
 * 洛伦兹双曲超曲面模型 (Lorentz / Minkowski Hyperboloid Model)
 * -------------------------------------------------------------
 * 洛伦兹模型在整个双曲空间无边界奇点，无需频繁裁剪，具有更优异的数值稳定性。
 */

/**
 * 洛伦兹内积 (Minkowski Bilinear Form)
 * <u, v>_L = -u_0 * v_0 + sum_{i=1}^{d-1} (u_i * v_i)
 */
export function lorentzInnerProduct(u: number[], v: number[]): number {
  assertSameDim(u, v, "lorentzInnerProduct");
  if (u.length === 0) throw new Error("lorentzInnerProduct 空向量");
  let spatialDot = 0;
  const n = u.length;
  for (let i = 1; i < n; i++) {
    spatialDot += (u[i] ?? 0) * (v[i] ?? 0);
  }
  const timeComponent = (u[0] ?? 0) * (v[0] ?? 0);
  return -timeComponent + spatialDot;
}

/**
 * 洛伦兹测地线距离
 * d_L(u, v) = arcosh(max(1.0, -<u, v>_L))
 */
export function lorentzDistance(u: number[], v: number[]): number {
  const prod = lorentzInnerProduct(u, v);
  const coshVal = Math.max(1.0, -prod);
  // arcosh(x) = ln(x + sqrt(x^2 - 1))
  return Math.acosh(coshVal);
}

/**
 * 庞加莱球坐标映射至洛伦兹超曲面 (Poincaré Ball -> Lorentz Hyperboloid)
 * u_0 = (1 + ||x||^2) / (1 - ||x||^2)
 * u_i = 2 * x_i / (1 - ||x||^2)
 */
export function poincareToLorentz(p: number[]): number[] {
  const clamped = clampToBall(p);
  const normSq = euclideanNorm(clamped) ** 2;
  const denom = Math.max(EPSILON, 1.0 - normSq);
  
  const time0 = (1.0 + normSq) / denom;
  const spatial = clamped.map((val) => (2.0 * val) / denom);
  return [time0, ...spatial];
}

/**
 * 洛伦兹超曲面映射至庞加莱球坐标 (Lorentz Hyperboloid -> Poincaré Ball)
 * x_i = u_i / (1 + u_0)
 */
export function lorentzToPoincare(l: number[]): number[] {
  if (l.length <= 1) throw new Error("lorentzToPoincare 输入维度非法（至少需要 time+1 维）");
  const time0 = l[0] ?? 1.0;
  const denom = Math.max(EPSILON, 1.0 + time0);
  const spatial = l.slice(1);
  return clampToBall(spatial.map((val) => val / denom));
}
