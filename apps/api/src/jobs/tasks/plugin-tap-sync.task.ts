/**
 * 订阅源同步任务（plugin_tap_sync，B3 异步化）。
 *
 * 职责：执行 `runPluginTapSync`（apps/api/src/plugin-tap-sync.ts）——拉一次
 * 远端清单、逐条校验导入（上限 500 条）、批量入索引、回写订阅源状态。
 * 执行体与旧同步路由逐字同义，区别只在执行位置：任务在 Runner 里跑，
 * 不再绑在请求生命周期上。
 *
 * 手动触发：POST /api/plugins/taps/:id/sync（202 入队，admin scope）或
 * POST /api/jobs { "kind": "plugin_tap_sync", "payload": { "tapId": "<id>" }, "confirm": true }
 * （admin kind，走 jobEnqueueScope 的 admin 分支）。
 * 绝不自动排期：MANUAL_ONLY_KINDS + DEFAULT_SCHEDULES cron MANUAL 双保险
 * （见 jobs.ts；订阅源同步会向市场写库，自动跑等于无人值守改数据）。
 * 在途去重按 (kind, tapId)：同一订阅源的二次提交返回同一个 jobId，
 * 不同订阅源可并行——去重键是 tapId，不是整个 kind（见路由的入队查询）。
 *
 * 结果落盘：跑完后把 `{ jobId, tapId, cancelled, ...result }` 写进事件流
 * （kind='plugin_tap_sync'，与 plugin_url_health 同口径：最新一行的 meta
 * 即本轮报告），状态端点 GET /api/plugins/taps/sync/status/:jobId 按
 * jobId 回捞。取消时已导入的保留，结果里仍有部分汇总 + cancelled。
 */
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import { runPluginTapSync } from "../../plugin-tap-sync.ts";

/** 事件流里的 kind：与任务 kind 同名，方便按 kind 查最近一轮报告。 */
export const PLUGIN_TAP_SYNC_EVENT_KIND = "plugin_tap_sync";

export async function handlePluginTapSync(
  ctx: AppContext,
  run: JobRunHandle,
  payload: { tapId?: unknown },
): Promise<void> {
  const tapId = typeof payload?.tapId === "string" ? payload.tapId : "";
  if (!tapId) {
    throw new Error("plugin_tap_sync 缺少 tapId（端点应在入队前校验订阅源存在）");
  }

  const { result, cancelled } = await runPluginTapSync(ctx, {
    tapId,
    onProgress: async (done, total) => {
      await ctx.repo.updateJobProgress(run.jobId, { done, total }, run.runToken);
    },
    shouldStop: () => run.shouldStop(),
  });

  // 留痕（尽力而为：写失败不阻断主流程，与 plugin_url_health 的 recordEvent 口径一致）。
  await ctx.repo
    .recordEvent(PLUGIN_TAP_SYNC_EVENT_KIND, {
      meta: { jobId: run.jobId, tapId, cancelled, ...result },
    })
    .catch(() => {
      // 审计/遥测类写库失败即丢弃。
    });
}
