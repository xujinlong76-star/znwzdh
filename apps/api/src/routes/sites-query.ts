/** GET /api/sites 查询参数解析辅助（自 routes/sites.ts 拆分，行数棘轮治理）。 */
export const SITE_STATUS_FILTERS = ["active", "pending", "broken", "archived"] as const;

export function parseStatusFilter(v: unknown): (typeof SITE_STATUS_FILTERS)[number] | undefined {
  return typeof v === "string" && (SITE_STATUS_FILTERS as readonly string[]).includes(v)
    ? (v as (typeof SITE_STATUS_FILTERS)[number])
    : undefined;
}

export function parseSitesListIds(raw: unknown): string[] {
  const arr = Array.isArray(raw) ? raw : [raw];
  return [
    ...new Set(
      arr
        .filter((id): id is string => typeof id === "string")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ].slice(0, 100);
}

export function parseSitesListPagination(q: Record<string, unknown>): {
  limit: number;
  offset: number;
  cursor: string | undefined;
} {
  const rawLimit = Number(q.limit);
  const limit = Math.min(
    Math.max(Number.isFinite(rawLimit) && q.limit !== undefined ? Math.trunc(rawLimit) : 100, 1),
    1000,
  );
  const rawOffset = Number(q.offset);
  const offset = Math.min(Math.max(Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : 0, 0), 10000);
  const cursor = typeof q.cursor === "string" && q.cursor ? q.cursor : undefined;
  return { limit, offset, cursor };
}
