/**
 * 订阅源同步任务（plugin_tap_sync，B3 异步化）。
 *
 * 职责：执行 `syncPluginTap`（apps/api/src/tap-sync-service.ts，P14-C2
 * 拆表后的统一同步路径，与 tap_sync 每日任务共用）——拉一次远端清单、
 * 逐条校验导入/版本增量更新（上限 500 条）、批量入索引、回写订阅源
 * 状态（plugin_taps 行）。任务在 Runner 里跑，不再绑在请求生命周期上；
 * 并发由 plugin_taps 行租约兜底（与每日任务相撞时本任务以 busy 失败，
 * error 原文进状态端点，Runner 退避重试）。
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
import { syncPluginTap } from "../../tap-sync-service.ts";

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

  const result = await syncPluginTap(ctx, tapId, {
    onProgress: async (done, total) => {
      await ctx.repo.updateJobProgress(run.jobId, { done, total }, run.runToken);
    },
    shouldStop: () => run.shouldStop(),
  });
  const { cancelled } = result;

  // 留痕（尽力而为：写失败不阻断主流程，与 plugin_url_health 的 recordEvent 口径一致）。
  // tap 按响应契约序列化（optional 非 nullable：无值省略键，与 p5 serializeTap 同口径）。
  const { tap } = result;
  await ctx.repo
    .recordEvent(PLUGIN_TAP_SYNC_EVENT_KIND, {
      meta: {
        jobId: run.jobId,
        tapId,
        cancelled,
        ...result,
        tap: {
          id: tap.id,
          name: tap.name,
          url: tap.url,
          ...(tap.description ? { description: tap.description } : {}),
          enabled: tap.enabled,
          pluginCount: tap.pluginCount,
          ...(tap.lastSyncedAt !== null ? { lastSyncedAt: tap.lastSyncedAt } : {}),
          createdAt: tap.createdAt,
          updatedAt: tap.updatedAt,
        },
      },
    })
    .catch(() => {
      // 审计/遥测类写库失败即丢弃。
    });
}
