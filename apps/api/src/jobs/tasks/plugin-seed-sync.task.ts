/**
 * 官方种子同步任务（plugin_seed_sync，B3 异步化）。
 *
 * 职责：执行 `runPluginSeedSync`（apps/api/src/plugin-seed-sync.ts）——把代码库
 * 最新内置插件同步至数据库，新包自动上架，已有包升级版本，非破坏性保护
 * 用户自定义数据。执行体与旧同步路由逐字同义，区别只在执行位置：任务在
 * Runner 里跑，不再绑在请求生命周期上。
 *
 * 手动触发：POST /api/admin/plugins/seed-sync（202 入队，admin scope）或
 * POST /api/jobs { "kind": "plugin_seed_sync", "payload": {}, "confirm": true }
 * （admin kind，走 jobEnqueueScope 的 admin 分支）。
 * 绝不自动排期：MANUAL_ONLY_KINDS + DEFAULT_SCHEDULES cron MANUAL 双保险
 * （见 jobs.ts；种子同步改写插件库，自动跑等于无人值守改数据）。
 *
 * 结果落盘：跑完后把 `{ jobId, cancelled, ...result }` 写进事件流
 * （kind='plugin_seed_sync'，与 plugin_url_health 同口径：最新一行的 meta
 * 即本轮报告），状态端点 GET /api/admin/plugins/seed-sync/status/:jobId
 * 按 jobId 回捞。取消时已提交的分片保留，结果里仍有部分汇总 + cancelled。
 */
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import { runPluginSeedSync } from "../../plugin-seed-sync.ts";

/** 事件流里的 kind：与任务 kind 同名，方便按 kind 查最近一轮报告。 */
export const PLUGIN_SEED_SYNC_EVENT_KIND = "plugin_seed_sync";

export async function handlePluginSeedSync(ctx: AppContext, run: JobRunHandle): Promise<void> {
  const { result, cancelled } = await runPluginSeedSync(ctx, {
    actor: "system",
    actorKind: "system",
    onProgress: async (done, total) => {
      await ctx.repo.updateJobProgress(run.jobId, { done, total }, run.runToken);
    },
    shouldStop: () => run.shouldStop(),
  });

  // 留痕（尽力而为：写失败不阻断主流程，与 plugin_url_health 的 recordEvent 口径一致）。
  await ctx.repo
    .recordEvent(PLUGIN_SEED_SYNC_EVENT_KIND, {
      meta: { jobId: run.jobId, cancelled, ...result },
    })
    .catch(() => {
      // 审计/遥测类写库失败即丢弃。
    });
}
