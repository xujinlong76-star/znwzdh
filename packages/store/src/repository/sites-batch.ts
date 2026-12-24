import type { Repository } from "../repository.ts";
import { chunkList, inPredicate } from "../sql-in.ts";

/**
 * 站点批量操作（P1-4A 自 sites.ts 抽出，巨石文件冻结 ARCH-07）：
 * 批量摘要与批量启停，一条 IN 查询替代逐行往返，消除列表 N+1。
 * 语义与逐行版对齐的细节见各函数注释。
 */

/**
 * P1-4A 批量站点摘要：一条 IN 查询取 id→{title,url}，消除列表逐行 getSite
 * 的 N+1（site-reports 200 行曾 201 查询）。语义与逐行 getSite 对齐：
 * 软删/不存在的 id 缺席（调用方 site=null）；未命中 id 再走别名兜底
 * （site_id_aliases → canonical）补一查。200 个 id 共 ≤3 查询。
 */
export async function getSiteSummariesByIds(
  repo: Repository,
  ids: string[],
): Promise<Map<string, { title: string; url: string }>> {
  const result = new Map<string, { title: string; url: string }>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return result;
  const fetchSummaries = async (wanted: string[]): Promise<Map<string, { title: string; url: string }>> => {
    const found = new Map<string, { title: string; url: string }>();
    for (const part of chunkList(wanted)) {
      const rows = await repo.raw(
        `SELECT id, title, url FROM sites WHERE ${inPredicate("id", part).sql} AND deleted_at IS NULL`,
        inPredicate("id", part).params,
      );
      for (const row of rows) {
        found.set(String(row.id), { title: String(row.title), url: String(row.url) });
      }
    }
    return found;
  };
  const direct = await fetchSummaries(unique);
  for (const [id, summary] of direct) result.set(id, summary);
  const missing = unique.filter((id) => !result.has(id));
  if (missing.length > 0) {
    try {
      const aliasRows: Array<Record<string, unknown>> = [];
      for (const part of chunkList(missing)) {
        const pred = inPredicate("old_site_id", part);
        aliasRows.push(...await repo.raw(
          `SELECT old_site_id, canonical_site_id FROM site_id_aliases WHERE ${pred.sql}`,
          pred.params,
        ));
      }
      const canonicalByOld = new Map<string, string>();
      for (const row of aliasRows) {
        const oldId = String(row.old_site_id ?? "");
        const canonicalId = String(row.canonical_site_id ?? "");
        if (oldId && canonicalId && canonicalId !== oldId) canonicalByOld.set(oldId, canonicalId);
      }
      if (canonicalByOld.size > 0) {
        const canonical = await fetchSummaries([...new Set(canonicalByOld.values())]);
        for (const [oldId, canonicalId] of canonicalByOld) {
          const summary = canonical.get(canonicalId);
          if (summary) result.set(oldId, summary);
        }
      }
    } catch {
      // 尚未执行去重脚本建表时静默跳过（与 getSite 别名兜底同口径）
    }
  }
  return result;
}

/**
 * P1-4A 批量启停站点（link-health 可见性批量写）：存在性 IN 一次查 +
 * 单条 UPDATE ... WHERE id IN，逐行结果由存在性集合推导。
 * 与逐行 updateSite({enabled}) 的等价面：enabled 翻转 + updated_at 刷新；
 * updateSite 附带重写的 title/description/FTS 列在仅改 enabled 时取值不变，
 * 故批量 UPDATE 不重写它们结果等价。别名 id 解析到 canonical 后更新
 * （逐行版对别名 id 实际更新 0 行却报成功，批量版真正更新 canonical）。
 * 返回成功解析（存在且未软删）的输入 id 集合。
 */
export async function batchSetSitesEnabled(
  repo: Repository,
  ids: string[],
  enabled: boolean,
): Promise<Set<string>> {
  const resolved = new Set<string>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return resolved;
  return repo.withTransaction(async () => {
    const existing = new Set<string>();
    for (const part of chunkList(unique)) {
      const pred = inPredicate("id", part);
      const rows = await repo.raw(
        `SELECT id FROM sites WHERE ${pred.sql} AND deleted_at IS NULL`,
        pred.params,
      );
      for (const row of rows) existing.add(String(row.id));
    }
    const canonicalByOld = new Map<string, string>();
    const missing = unique.filter((id) => !existing.has(id));
    if (missing.length > 0) {
      try {
        for (const part of chunkList(missing)) {
          const pred = inPredicate("old_site_id", part);
          const rows = await repo.raw(
            `SELECT old_site_id, canonical_site_id FROM site_id_aliases WHERE ${pred.sql}`,
            pred.params,
          );
          for (const row of rows) {
            const oldId = String(row.old_site_id ?? "");
            const canonicalId = String(row.canonical_site_id ?? "");
            if (oldId && canonicalId && canonicalId !== oldId) canonicalByOld.set(oldId, canonicalId);
          }
        }
      } catch {
        // 别名表不存在时按不存在处理（与 getSite 同口径）
      }
    }
    const targets = new Set<string>(existing);
    if (canonicalByOld.size > 0) {
      const canonicalIds = [...new Set(canonicalByOld.values())];
      const canonicalExisting = new Set<string>();
      for (const part of chunkList(canonicalIds)) {
        const pred = inPredicate("id", part);
        const rows = await repo.raw(
          `SELECT id FROM sites WHERE ${pred.sql} AND deleted_at IS NULL`,
          pred.params,
        );
        for (const row of rows) canonicalExisting.add(String(row.id));
      }
      for (const [oldId, canonicalId] of canonicalByOld) {
        if (canonicalExisting.has(canonicalId)) {
          targets.add(canonicalId);
          resolved.add(oldId);
        }
      }
    }
    for (const id of existing) resolved.add(id);
    if (targets.size > 0) {
      const now = Date.now();
      for (const part of chunkList([...targets])) {
        const pred = inPredicate("id", part);
        await repo.run(
          `UPDATE sites SET enabled = ?, updated_at = ? WHERE ${pred.sql} AND deleted_at IS NULL`,
          [enabled ? 1 : 0, now, ...pred.params],
        );
      }
    }
    return resolved;
  });
}

