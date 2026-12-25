import { chunkList } from "./sql-in.ts";

/** 批量加载站点语言分面（自 search.ts 拆分，行数棘轮治理）。 */
export async function loadLanguageFacetsBySiteIdsHelper(
  rawRows: (sql: string, params: unknown[]) => Promise<unknown[]>,
  ids: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  for (const chunk of chunkList(ids)) {
    const rows = (await rawRows(
      `SELECT site_id AS siteid, facet_value AS val FROM site_facets WHERE LOWER(facet_key) = 'language' AND site_id IN (${chunk.map(() => "?").join(",")})`,
      chunk,
    )) as Array<{ siteid?: unknown; val?: unknown }>;
    for (const r of rows) {
      const sid = String(r.siteid ?? "");
      const val = String(r.val ?? "").trim().toLowerCase();
      if (!sid || !val) continue;
      let list = out.get(sid);
      if (!list) { list = []; out.set(sid, list); }
      if (!list.includes(val)) list.push(val);
    }
  }
  return out;
}

/** 批量加载站点标签名/slug（自 search.ts 拆分，行数棘轮治理）。 */
export async function loadTagsBySiteIdsHelper(
  rawRows: (sql: string, params: unknown[]) => Promise<unknown[]>,
  ids: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  for (const chunk of chunkList(ids)) {
    const rows = (await rawRows(
      `SELECT st.site_id AS siteid, t.name AS name, t.slug AS slug FROM site_tags st JOIN tags t ON t.id = st.tag_id WHERE st.site_id IN (${chunk.map(() => "?").join(",")})`,
      chunk,
    )) as Array<{ siteid?: unknown; name?: unknown; slug?: unknown }>;
    for (const r of rows) {
      const sid = String(r.siteid ?? "");
      if (!sid) continue;
      const arr = out.get(sid) ?? [];
      const name = String(r.name ?? "").trim();
      const slug = String(r.slug ?? "").trim();
      if (name && !arr.includes(name)) arr.push(name);
      if (slug && !arr.includes(slug)) arr.push(slug);
      if (arr.length > 0) out.set(sid, arr);
    }
  }
  return out;
}
