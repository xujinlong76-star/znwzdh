/**
 * 本进程已启动的 JobRunner 登记（入队后立即消费用，自 jobs.ts 搬移，
 * 巨石棘轮 delta 归零）。
 *
 * 路由入队后不必等下一轮 30s tick：nudgeActiveJobRunner 触发一轮 tick。
 * tick 自带串行防重入与锁检查，多次 nudge 安全。无 Runner（测试/关队列部署）
 * 时静默无-op，任务留在 pending 等 Runner 出现。
 */
import type { JobRunner } from "../jobs.ts";

let activeJobRunner: JobRunner | null = null;

/** JobRunner.start 登记自己为本进程的活跃 Runner。 */
export function registerActiveJobRunner(runner: JobRunner): void {
  activeJobRunner = runner;
}

/** JobRunner.stop 注销登记（只注销自己，不清掉后来者的登记）。 */
export function clearActiveJobRunner(runner: JobRunner): void {
  if (activeJobRunner === runner) activeJobRunner = null;
}

/** 触发本进程 Runner 立即跑一轮（入队路由用）；无 Runner 时无-op。 */
export function nudgeActiveJobRunner(): void {
  if (!activeJobRunner) return;
  void activeJobRunner.tick().catch(() => {
    console.error("[navhub-job] nudge 触发的 tick 失败，将在后续周期恢复");
  });
}
