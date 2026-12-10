/**
 * 回收站定时清除任务（purge_trash）。
 *
 * 从 jobs.ts 的 JobRunner.runPurgeTrash 抽出（ARCH-07 文件冻结：jobs.ts 已达
 * 行数上限，新增实现放任务文件，Runner 只留薄委托）。行为与抽出前逐行一致：
 * 1. 物理清理超过指定天数（默认 30 天）的软删除站点，并按 id 同步删除向量；
 * 2. 收藏墓碑固定 90 天自动物理清理，失败不阻断站点清理收尾；
 * 3. 收尾写 purge_trash 审计事件（尽力而为，失败即丢弃）。
 */

import type { AppContext } from "../../context.ts";

/** 回收站定时清除：彻底物理清理超过指定天数（默认 30 天）的软删除站点及关联索引 */
export async function runPurgeTrash(
  ctx: AppContext,
  payload: { olderThanDays?: number } = {},
): Promise<void> {
  const days = Math.max(1, payload.olderThanDays ?? 30);
  const ms = days * 86_400_000;
  // 仓储返回被物理清掉的站点 id：向量表由 API 层的 vector store 持有，
  // 不在 purgeSite 的事务里，因此这里按 id 同步删除，避免向量继续占 KNN 的 top-N 名额。
  const { purged, ids } = await ctx.repo.purgeExpiredDeletedSites(ms);
  // 收藏墓碑 90 天自动物理清理（D6 门禁经 William 2026-12-06 批准解除，P1-4 线C1）：
  // 墓碑宽限与站点回收站天数解耦，固定 90 天；失败不阻断站点清理收尾。
  const favoritesDays = 90;
  const favoritesPurged = await ctx.repo
    .purgeExpiredDeletedFavorites(favoritesDays * 86_400_000)
    .then((r) => r.purged)
    .catch((err) => {
      console.warn("[navhub-job] 收藏墓碑清理失败", {
        error: err instanceof Error ? err.message : String(err),
      });
      return 0;
    });
  if (ids.length > 0 && ctx.vectors) {
    await ctx.vectors.remove(ids).catch((err) => {
      console.warn("[navhub-job] 回收站清理后同步删除向量失败", {
        count: ids.length,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }
  await ctx.repo.recordEvent("purge_trash", { meta: { days, purged, favoritesDays, favoritesPurged } }).catch(() => {
    // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
  });
}
