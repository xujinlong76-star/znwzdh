/**
 * 配方/对比矩阵模型输出规整纯助手：自 routes/recipes.ts 提取，行为逐字不变
 * （file-line-ratchet 存量拆分 2026-12-26）。
 */
import {
  DYNAMIC_COMPARISON_DIMENSIONS,
  type ArchitectureRecipe,
  type TechComparisonMatrix,
} from "@navhub/core";

/** 动态配方候选（与 /api/ai/find 同一立场：模型只能在站内候选里挑） */
export interface RecipeCandidate {
  id: string;
  title: string;
  url: string;
  description: string;
}

/**
 * 把模型给出的配方层逐条对回站内候选（与 ai-finder 的 validateModelPicks 同款纪律）：
 *  - recommended / alternatives 先按 id 精确命中候选，再按标题精确/互含兜底；
 *  - 命中后 id/title/url 一律换成候选的真实值（模型写错的网址不下发）；
 *  - 对不回任何候选的条目直接丢弃；整层丢空就整层不要，一层不剩则返回 null
 *    （调用方按「无动态配方」处理），不拿候选里的其他站点顶替——顶替出来
 *    的阶段名与工具对不上，是另一种编造。
 */
export function sanitizeRecipeLayers(
  parsed: ArchitectureRecipe,
  candidates: RecipeCandidate[],
): ArchitectureRecipe | null {
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const resolve = (entry: { id?: unknown; title?: unknown } | undefined): RecipeCandidate | null => {
    if (!entry || typeof entry !== "object") return null;
    if (typeof entry.id === "string" && byId.has(entry.id)) return byId.get(entry.id)!;
    if (typeof entry.title === "string" && entry.title.trim()) {
      const t = entry.title.trim().toLowerCase();
      return (
        candidates.find((c) => c.title.toLowerCase() === t) ??
        candidates.find((c) => c.title.toLowerCase().includes(t) || t.includes(c.title.toLowerCase())) ??
        null
      );
    }
    return null;
  };

  const layers: ArchitectureRecipe["layers"] = [];
  for (const layer of parsed.layers ?? []) {
    const rec = resolve(layer?.recommended as { id?: unknown; title?: unknown });
    if (!rec) continue;
    const alternatives: NonNullable<ArchitectureRecipe["layers"][number]["alternatives"]> = [];
    for (const alt of layer.alternatives ?? []) {
      const c = resolve(alt as { id?: unknown; title?: unknown });
      if (c && c.id !== rec.id && !alternatives.some((a) => a.id === c.id)) {
        alternatives.push({ id: c.id, title: c.title, url: c.url });
      }
    }
    layers.push({
      ...layer,
      recommended: {
        id: rec.id,
        title: rec.title,
        url: rec.url,
        description:
          typeof layer.recommended?.description === "string" && layer.recommended.description
            ? layer.recommended.description
            : rec.description,
        highlights: Array.isArray(layer.recommended?.highlights) ? layer.recommended.highlights : [],
      },
      alternatives,
    });
  }
  if (layers.length === 0) return null;
  return { ...parsed, layers };
}

/**
 * 把模型给出的动态对比矩阵规整成可标注的形状（Batch 4 Phase 2 P2-5）：
 *  - 维度白名单：只留 DYNAMIC_COMPARISON_DIMENSIONS 里的三维，模型新增的
 *    维度直接丢弃（“不许新增对照维度”是服务端规则，不只是 prompt 里的希望）；
 *  - winner 只留 A / B / TIE，其他值直接省略（依据不足时取 TIE 是模型的
 *    事，服务端只保证不合法的值不下发）；
 *  - 缺失字段补空值（空值在标注时落 unverified），不拿别的值顶替；
 *  - 模型自带的任何 provenance / aiGenerated 字段一律不复制：标注权在
 *    服务端（assignComparisonProvenance 从头重算），这里只建全新对象。
 * 维度过滤后一条不剩 → null（调用方按无结果处理）。
 */
export function normalizeModelComparisonMatrix(
  parsed: TechComparisonMatrix,
  rawA: string,
  rawB: string,
): TechComparisonMatrix | null {
    // 归一化一项对比规格：缺失字段用 fallback 名与空值兜底
  const spec = (input: TechComparisonMatrix["itemA"] | undefined, fallbackName: string) => ({
    name: typeof input?.name === "string" && input.name.trim() ? input.name : fallbackName,
    category: typeof input?.category === "string" ? input.category : "",
    license: typeof input?.license === "string" ? input.license : "",
    primaryPros: Array.isArray(input?.primaryPros)
      ? input.primaryPros.filter((s): s is string => typeof s === "string")
      : [],
    tradeoffs: Array.isArray(input?.tradeoffs)
      ? input.tradeoffs.filter((s): s is string => typeof s === "string")
      : [],
    bestFor: typeof input?.bestFor === "string" ? input.bestFor : "",
  });
  const allowed = new Set<string>(DYNAMIC_COMPARISON_DIMENSIONS);
  const dimensions: TechComparisonMatrix["dimensions"] = [];
  for (const d of parsed.dimensions ?? []) {
    if (!d || !allowed.has(d.dimName)) continue;
    const dim: TechComparisonMatrix["dimensions"][number] = {
      dimName: d.dimName,
      valueA: typeof d.valueA === "string" ? d.valueA : "",
      valueB: typeof d.valueB === "string" ? d.valueB : "",
    };
    if (d.winner === "A" || d.winner === "B" || d.winner === "TIE") dim.winner = d.winner;
    dimensions.push(dim);
  }
  if (dimensions.length === 0) return null;
  return {
    id: typeof parsed.id === "string" && parsed.id ? parsed.id : `${rawA}__vs__${rawB}`,
    title:
      typeof parsed.title === "string" && parsed.title
        ? parsed.title
        : `${rawA} vs ${rawB} 深度选型对比`,
    itemA: spec(parsed.itemA, rawA),
    itemB: spec(parsed.itemB, rawB),
    dimensions,
    verdict: typeof parsed.verdict === "string" ? parsed.verdict : "",
  };
}

