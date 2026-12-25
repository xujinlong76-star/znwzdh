import type { ArchitectureRecipe } from "@navhub/core";

/** 动态配方候选（自 routes/recipes.ts 拆分，行数棘轮治理）。 */
export interface RecipeCandidate {
  id: string;
  title: string;
  url: string;
  description: string;
}

/** 把模型给出的配方层逐条对回站内候选，未命中一律丢弃。 */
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
