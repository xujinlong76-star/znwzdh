/**
 * 热榜刷新任务（hotlist_refresh）。
 *
 * 职责：逐源拉取各平台公开热榜 → 解析 → 整表替换 hotlist 缓存。
 * 失败口径在 hotlist/refresh.ts：单源失败只标 failed 并保留旧缓存，
 * 本任务只负责把整轮结果记进事件流，不因单源失败整轮报错。
 */

import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import { refreshHotlist } from "../../hotlist/refresh.ts";

/**
 * 热榜刷新任务：逐源拉取公开热榜替换缓存，整轮结果记进事件流，单源失败不整轮报错。
 * @param ctx 应用上下文
 */
export async function handleHotlistRefresh(ctx: AppContext, run?: JobRunHandle): Promise<void> {
  const summary = await refreshHotlist(ctx, { signal: run?.signal });
  await ctx.repo
    .recordEvent("hotlist_refresh", {
      meta: {
        ok: summary.okCount,
        total: summary.entries.length,
        failed: summary.entries.filter((e) => !e.ok).map((e) => e.source),
      },
    })
    .catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
}
