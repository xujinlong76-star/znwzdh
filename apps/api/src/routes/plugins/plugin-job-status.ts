/**
 * 插件同步任务的状态查询（B3 异步化）：seed-sync 与 tap-sync 共用。
 *
 * 只认调用方指定的 kind：其它任务的 id 一律 404，避免这个端点变成
 * 「任意任务状态查询器」（任务 payload 里可能有内部路径）。
 * 状态枚举以 JobRecord.status 为准（`done`，不是 `completed`）；进程被杀时
 * 任务会在 `running` 停留最多 15 分钟才被 reapStaleJobs 回收——这里如实报
 * running，不做「超过 N 分钟就推断失败」的猜测（与 backup 口径一致）。
 *
 * 结果取自任务落盘的事件行（kind 与任务 kind 同名，meta 里带 jobId）：
 *  - done：结果为事件 meta 去掉 jobId/tapId 后的剩余字段，与旧同步响应的
 *    形状一致（种子：{ ok, summary, details, syncedAt }；订阅源：
 *    { ok, fetchedCount, ..., tap }），另带 `cancelled`（中途停手的任务
 *    是部分结果，调用方必须能分辨）；
 *  - failed / cancelled：result 为 null，失败原因见顶层 error；
 *    取消 ≠ 完成，不拿部分结果冒充终态（与 backup 口径一致）。
 */
import type { FastifyReply } from "fastify";
import { randomUUID } from "node:crypto";
import type { AppContext } from "../../context.ts";
import type { JobKind, JobRunHandle } from "../../jobs.ts";

/**
 * 任务 Runner 是否启用（与 main.ts 同口径：NAVHUB_JOBS_ENABLED=0/false 关闭）。
 * 关闭时入队的同步任务永远不会被认领，状态端点会一直报 pending、前端轮询
 * 到 10 分钟上限才报错（round9 E2E 实证：Taps 同步按钮禁用 30 秒无结果）。
 */
export function jobsRunnerEnabled(): boolean {
  return process.env.NAVHUB_JOBS_ENABLED !== "0" && process.env.NAVHUB_JOBS_ENABLED !== "false";
}

/**
 * Runner 关闭时在请求内把刚入队的同步任务跑完：按 id 认领（CAS pending→
 * running + runToken，与 claimNextJob 同语义）→ 执行任务体 → completeJob
 * 落终态。状态端点与事件落盘口径不变，调用方轮询到的仍是 done/failed +
 * result/error。认领失败（已被认领/已终态）返回 false，不重复执行。
 */
export async function runPluginSyncJobInline(
  ctx: AppContext,
  kind: "plugin_seed_sync" | "plugin_tap_sync",
  jobId: string,
  execute: (run: JobRunHandle) => Promise<void>,
): Promise<boolean> {
  const runToken = randomUUID();
  const claimed = await ctx.repo.raw(
    "UPDATE jobs SET status = 'running', attempts = attempts + 1, run_token = ?, next_run_at = NULL, updated_at = ? WHERE id = ? AND kind = ? AND status = 'pending' RETURNING id",
    [runToken, Date.now(), jobId, kind],
  );
  if (claimed.length === 0) return false;
  const startedAt = Date.now();
  const controller = new AbortController();
  // DS-08：内联任务的硬预算，与 Runner 的 DEFAULT_SCHEDULES 同口径
  // （plugin_seed_sync / plugin_tap_sync 各 300s），可用
  // NAVHUB_PLUGIN_SYNC_INLINE_TIMEOUT_MS 覆盖。预算是协作式的（与
  // Runner 的 deadlineAt 同模型）：到点后 AbortController 触发，
  // shouldStop 在分片边界收手，监听 signal 的 fetch 也会直接中断；
  // 但正在跑的同步代码不会被强杀。超时不记成 done：execute 正常返
  // 回但已中断时，按失败结算（exhausted），不要把部分结果冒充终态。
  // 进程被杀时仍由 reapStaleJobs 在 15 分钟后回收（与 backup 口径一致）。
  const configuredTimeout = Number(process.env.NAVHUB_PLUGIN_SYNC_INLINE_TIMEOUT_MS ?? 300_000);
  const timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0
    ? Math.max(1_000, Math.floor(configuredTimeout))
    : 300_000;
  const deadlineAt = startedAt + timeoutMs;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const run: JobRunHandle = {
    jobId,
    runToken,
    kind: kind as JobKind,
    signal: controller.signal,
    deadlineAt,
    // 与 JobRunner 的句柄同口径：取消信号已触发，或协作截止时间已到。
    shouldStop: () => controller.signal.aborted || Date.now() >= deadlineAt,
  };
  try {
    await execute(run);
    if (run.shouldStop()) {
      // 定时器可能因事件循环繁忙而晚触发；deadlineAt 才是最终判据。
      controller.abort();
      // 预算到点：handler 已在边界收手，但不要把部分结果记成 done。
      await ctx.repo.completeJob(
        jobId,
        `plugin sync 超时（>${timeoutMs}ms），已在分片边界停手`,
        { runToken, exhausted: true, durationMs: Date.now() - startedAt },
      );
    } else {
      await ctx.repo.completeJob(jobId, null, { runToken, durationMs: Date.now() - startedAt });
    }
  } catch (err) {
    await ctx.repo.completeJob(jobId, err instanceof Error ? err.message : String(err), {
      runToken,
      exhausted: true,
      durationMs: Date.now() - startedAt,
    });
  } finally {
    clearTimeout(timer);
  }
  return true;
}

/** 在事件流里找某次任务落盘的结果行（最新 50 行内按 jobId 匹配）。 */
async function findSyncResultEvent(
  ctx: AppContext,
  kind: string,
  jobId: string,
): Promise<Record<string, unknown> | null> {
  const rows = await ctx.repo.raw("SELECT meta FROM events WHERE kind = ? ORDER BY id DESC LIMIT 50", [kind]);
  for (const row of rows) {
    try {
      const meta = JSON.parse(String((row as { meta: unknown }).meta ?? "null")) as Record<string, unknown> | null;
      if (meta && typeof meta === "object" && meta.jobId === jobId) return meta;
    } catch {
      // 脏行跳过：结果行缺失只会让 result 为 null，不影响状态本身。
    }
  }
  return null;
}

export async function getPluginSyncJobStatus(
  ctx: AppContext,
  reply: FastifyReply,
  kind: "plugin_seed_sync" | "plugin_tap_sync",
  jobId: string,
): Promise<Record<string, unknown>> {
  const rows = await ctx.repo.raw(
    "SELECT id, kind, status, error, progress_done, progress_total, attempts, next_run_at, created_at, updated_at, duration_ms FROM jobs WHERE id = ? LIMIT 1",
    [jobId],
  );
  const row = rows[0] as
    | {
        id: unknown;
        kind: unknown;
        status: unknown;
        error: unknown;
        progress_done: unknown;
        progress_total: unknown;
        attempts: unknown;
        next_run_at: unknown;
        created_at: unknown;
        updated_at: unknown;
        duration_ms: unknown;
      }
    | undefined;
  if (!row || String(row.kind) !== kind) {
    reply.code(404);
    return { error: "NOT_FOUND", message: "任务不存在（或不是同步任务）" };
  }
  const status = String(row.status ?? "pending");
  const finished = status === "done" || status === "failed" || status === "cancelled";
  if (!finished) reply.header("Retry-After", "2");
  let result: Record<string, unknown> | null = null;
  if (status === "done") {
    const meta = await findSyncResultEvent(ctx, kind, jobId);
    if (meta) {
      const { jobId: _jobId, tapId: _tapId, ...rest } = meta;
      result = rest;
    }
  }
  return {
    jobId: String(row.id),
    status,
    progress: { done: Number(row.progress_done ?? 0), total: Number(row.progress_total ?? 0) },
    /**
     * 已尝试次数与下次自动重试时间。Runner 的重试状态机（见 completeJob）：
     * 未耗尽的失败不写 'retrying'，而是把行写回 'pending' + error + next_run_at
     * （下次退避时间）——所以「pending + error 非空 + attempts>0」就是
     * 「首败、等自动重试」，不是「还没跑」。'retrying' 只出现在事件总线推送里，
     * 库里没有这一态；这里如实报库值，不另造映射（与 /api/jobs、backup 口径一致）。
     */
    attempts: Number(row.attempts ?? 0),
    nextRunAt: row.next_run_at == null ? null : Number(row.next_run_at),
    startedAt: Number(row.created_at ?? 0),
    finishedAt: finished ? Number(row.updated_at ?? 0) : null,
    /**
     * 本次执行耗时（毫秒，不含排队等待）。`finishedAt - startedAt` 含排队，
     * 任务在队列里等过就看不准；这一列才是「跑了多久」（与 backup 口径一致）。
     */
    durationMs: Number(row.duration_ms ?? 0),
    retryAfterMs: finished ? null : 2000,
    error: row.error == null ? null : String(row.error),
    /** 失败/取消后可走通用 POST /api/jobs/:id/retry 重跑 */
    retryable: status === "failed" || status === "retrying" || status === "cancelled",
    result,
  };
}
