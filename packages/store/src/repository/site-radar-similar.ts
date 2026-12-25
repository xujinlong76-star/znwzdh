import type { Repository } from "../repository.ts";
import type { Site } from "@navhub/core";

/**
 * 落库大模型雷达产出与基于共享标签的相似站点发现（自 repository/sites.ts 拆分，行数棘轮治理）。
 */
export async function saveSiteRadar(
  repo: Repository,
  siteId: string,
  radar: unknown,
  model: string,
  src: string,
): Promise<void> {
  await repo.run(
    `INSERT INTO site_radar (site_id, payload, model, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (site_id) DO UPDATE SET
       payload = excluded.payload, model = excluded.model, updated_at = excluded.updated_at`,
    [siteId, JSON.stringify({ radar, src }), model, Date.now()],
  );
}

export async function listSimilarSitesByTags(
  repo: Repository,
  siteId: string,
  limit = 6,
): Promise<Site[]> {
  const cap = Math.max(1, Math.min(24, Math.trunc(limit)));
  const rows = await repo.raw(
    `SELECT s.id, COUNT(DISTINCT st2.tag_id) AS shared_tags_count
       FROM site_tags st1
       JOIN site_tags st2 ON st2.tag_id = st1.tag_id AND st2.site_id <> st1.site_id
       JOIN sites s ON s.id = st2.site_id
         AND s.deleted_at IS NULL AND s.enabled = ? AND s.status = 'active'
      WHERE st1.site_id = ?
      GROUP BY s.id
     HAVING COUNT(DISTINCT st2.tag_id) >= 1
      ORDER BY shared_tags_count DESC, s.sort ASC, s.created_at DESC
      LIMIT ?`,
    [true, siteId, cap],
  );
  if (!rows || rows.length === 0) return [];
  const siteIds = rows.map((r) => String(r.id));
  const sitesMap = await repo.getSitesByIds(siteIds);
  const out: Site[] = [];
  for (const id of siteIds) {
    const s = sitesMap.get(id);
    if (s && s.status === "active") out.push(s);
  }
  return out;
}
