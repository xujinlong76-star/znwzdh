import type { Site } from "@navhub/core";
import type { Repository } from "../repository.ts";

/**
 * 基于共享标签发现相似站点（详情页推荐增强）。
 *
 * 为什么基于标签而不是单纯同分类：
 * 1. 同一分类（如「开发工具」）可能有几十上百站点，单纯按分类取排序无法体现主题紧密性；
 * 2. 共享标签（如「React」+「状态管理」）具有极强的语义指向，两个站点重合标签越多，相似度越高；
 * 3. 纯 SQL 基于 site_tags 聚合，只计算存活站点（deleted_at IS NULL AND enabled AND status = 'active'），
 *    性能高且不依赖外部服务。若无共现标签或站点无标签，返回空数组由调用方回退至分类树。
 */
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
    if (s && s.status === 'active') out.push(s);
  }
  return out;
}
