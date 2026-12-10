/**
 * 采集候选 AI shadow 审核任务（crawl_moderate，P1-2 线B）。
 *
 * 每小时一轮（DEFAULT_CRON_SCHEDULES），policy 未启用时 handler 直接
 * 跳过（零模型调用）。shadow 只标注不放行——候选入站仍只由人工
 * review 决定（见 crawl-moderation-run.ts）。本文件只负责把一轮审核
 * 的汇总落审计，审核实现本体在 crawl-moderation-run.ts。
 */
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import { runCrawlModeration } from "../../crawl-moderation-run.ts";

export async function runCrawlModerateTask(ctx: AppContext, run: JobRunHandle): Promise<void> {
  const summary = await runCrawlModeration(ctx, { signal: run.signal });
  if (summary.reviewed > 0) {
    await ctx.repo.audit({
      actor: "job:crawl_moderate", action: "crawl.moderation_run", target: "crawl_moderate",
      diff: { ...summary },
    });
  }
}
