/**
 * 每日简报生成任务（daily_brief）。
 *
 * 职责：组版当天简报（热榜精选 + 站内新收录 + 小猫猫开场白）并落库。
 *
 * 为什么任务走 generateDailyBrief 强制重组、而不是 getOrGenerate 的
 * 「有缓存直读」：凌晨若已有请求抢先触发生成（那时热榜还是昨夜的缓存、
 * 甚至空缓存），直读会把那份早期版冻结一整天——05:00 的正点版必须以
 * 最新榜单为准重出一版覆盖它。重组前先补一轮热榜刷新保证素材新鲜
 * （刷新失败不阻断组版：用现有缓存如实组版，源状态会在页面上标注）。
 * 请求路径（GET /api/brief/today）仍走 getOrGenerate：有缓存直读、
 * 没缓存才补生成，页面永不开天窗。
 * 测试时可经 opts.fetchImpl 注入假抓取，避免真网刷新冲掉种子数据；
 * 生产不传，默认走真网。
 */

import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import { generateDailyBrief } from "../../brief/brief.ts";
import { refreshHotlist, type HotlistFetch } from "../../hotlist/refresh.ts";

/**
 * 每日简报任务：先补一轮热榜刷新保证素材新鲜，再强制重组当天简报落库并记事件。
 * @param ctx 应用上下文
 * @param opts.fetchImpl 可注入的抓取实现（测试用）
 */
export async function handleDailyBrief(
  ctx: AppContext,
  opts: { fetchImpl?: HotlistFetch | undefined; run?: JobRunHandle } = {},
): Promise<void> {
  await refreshHotlist(ctx, { fetchImpl: opts.fetchImpl, signal: opts.run?.signal }).catch((err) => {
    console.warn("[navhub-job] 每日简报：热榜刷新失败，用现有缓存组版", err);
  });
  // 阶段边界停手：热榜刷新后若已停机，不再发起简报 LLM 组版（省一次模型调用，
  // 也避免停机窗口里落一份半成品简报覆盖当日版）。
  if (opts.run?.shouldStop()) return;
  const brief = await generateDailyBrief(ctx, { signal: opts.run?.signal });
  await ctx.repo
    .recordEvent("daily_brief", {
      meta: { date: brief.date, openingMode: brief.openingMode, hotPicks: brief.payload.hotPicks.length },
    })
    .catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
}
