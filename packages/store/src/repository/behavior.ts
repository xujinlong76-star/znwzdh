import type { Repository } from "../repository.ts";
import { chunkList, inPredicate } from "../sql-in.ts";

/** 取某身份自 since 起的 click / favorite 事件（附站点类目与标签），供画像与个性化用；默认上限 500。 */
export async function behaviorEvents(repo: Repository, identity: string, since: number, limit = 500): Promise<Array<{ kind: string; siteId: string; categoryId: string | null; tags: string[]; createdAt: number }>> {
  const tagExpr = repo.db.dialect === "sqlite"
    ? "(SELECT group_concat(t.slug, ',') FROM site_tags st JOIN tags t ON t.id = st.tag_id WHERE st.site_id = e.site_id)"
    : "(SELECT string_agg(t.slug, ',') FROM site_tags st JOIN tags t ON t.id = st.tag_id WHERE st.site_id = e.site_id)";
  const rows = await repo.raw(
    `SELECT e.kind AS kind, e.site_id AS siteid, s.category_id AS categoryid,
            ${tagExpr} AS tagslugs, e.created_at AS createdat
       FROM events e LEFT JOIN sites s ON s.id = e.site_id
      WHERE e.kind IN ('click', 'favorite') AND e.created_at >= ?
        AND e.identity = ?
      ORDER BY e.created_at DESC LIMIT ?`,
    [since, identity, limit],
  );
  return rows
    .filter((r) => r.siteid)
    .map((r) => ({
      kind: String(r.kind),
      siteId: String(r.siteid),
      categoryId: r.categoryid == null ? null : String(r.categoryid),
      tags: r.tagslugs ? String(r.tagslugs).split(",").filter(Boolean) : [],
      createdAt: Number(r.createdat ?? 0),
    }));
}

// 某身份的搜索历史总条数
export async function countSearches(repo: Repository, userId: string): Promise<number> {
  const rows = await repo.raw("SELECT COUNT(*) AS c FROM search_history WHERE user_id = ?", [userId]);
  return Number(rows[0]?.c ?? 0);
}

/** 画像解释：窗口内各信号的真实条数（一次分组 + 一次计数，不逐类往返） */
export async function signalCounts(
  repo: Repository,
  identity: string,
  since: number,
): Promise<{ click: number; favorite: number; searches: number }> {
  const events = await repo.raw(
    "SELECT kind, COUNT(*) AS c FROM events WHERE identity = ? AND kind IN ('click','favorite') AND created_at >= ? GROUP BY kind",
    [identity, since],
  );
  const byKind = new Map(events.map((r) => [String(r.kind), Number(r.c ?? 0)]));
  const search = await repo.raw(
    "SELECT COUNT(*) AS c FROM search_history WHERE user_id = ? AND created_at >= ?",
    [identity, since],
  );
  return {
    click: byKind.get("click") ?? 0,
    favorite: byKind.get("favorite") ?? 0,
    searches: Number(search[0]?.c ?? 0),
  };
}

// 自 since 起各站点的点击次数（siteId → 次数）
export async function clickCountsSince(repo: Repository, since: number): Promise<Map<string, number>> {
  const rows = await repo.raw(
    "SELECT site_id AS siteid, COUNT(*) AS c FROM events WHERE kind = 'click' AND site_id IS NOT NULL AND created_at >= ? GROUP BY site_id",
    [since],
  );
  const out = new Map<string, number>();
  for (const r of rows) out.set(String(r.siteid), Number(r.c ?? 0));
  return out;
}

// 自 since 起各站点的收藏次数（siteId → 次数，未删除的收藏）
export async function favoriteCountsSince(repo: Repository, since: number): Promise<Map<string, number>> {
  const rows = await repo.raw(
    "SELECT site_id AS siteid, COUNT(*) AS c FROM favorites WHERE created_at >= ? AND deleted_at IS NULL GROUP BY site_id",
    [since],
  );
  const out = new Map<string, number>();
  for (const r of rows) out.set(String(r.siteid), Number(r.c ?? 0));
  return out;
}

/** 单站真实收藏量（详情页决策数据）：只数未删除的收藏行，0 就是 0。 */
export async function favoriteCountOf(repo: Repository, siteId: string): Promise<number> {
  const rows = await repo.raw(
    "SELECT COUNT(*) AS c FROM favorites WHERE site_id = ? AND deleted_at IS NULL",
    [siteId],
  );
  const c = Number((rows as Array<{ c: unknown }>)[0]?.c ?? 0);
  return Number.isFinite(c) ? c : 0;
}

/**
 * U-7 对比公开维度：若干站点的全站收藏量（一次批量取数，不逐站查库）。
 * 只回计数聚合，不回任何收藏者信息；无收藏记录的站不在 Map 里（调用方按 0 处理）。
 */
export async function favoriteCountsBySiteIds(repo: Repository, siteIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const uniq = [...new Set(siteIds.filter(Boolean))];
  if (uniq.length === 0) return out;
  for (const part of chunkList(uniq)) {
    const predicate = inPredicate("site_id", part);
    const rows = await repo.raw(
      "SELECT site_id AS siteid, COUNT(*) AS c FROM favorites WHERE deleted_at IS NULL AND " + predicate.sql + " GROUP BY site_id",
      predicate.params,
    );
    for (const r of rows) out.set(String(r.siteid), Number(r.c ?? 0));
  }
  return out;
}
