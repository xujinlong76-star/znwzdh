/**
 * 内联插件同步任务的 deadline/取消口（DS-08）。
 *
 * runPluginSyncJobInline 曾是 deadlineAt: 0、shouldStop: () => false：
 * 慢同步会拖住 HTTP 请求直到完成或失败，且没有任何取消口。
 * 本文件只测句柄本身（fake repo，不建库、不起服务）。
 */
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { runPluginSyncJobInline } from "../src/routes/plugins/plugin-job-status.ts";
import type { AppContext } from "../src/context.ts";

function fakeCtx() {
  const completeJob = vi.fn(async () => undefined);
  const raw = vi.fn(async () => [{ id: "job-1" }]);
  const ctx = { repo: { raw, completeJob } } as unknown as AppContext;
  return { ctx, raw, completeJob };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

afterEach(() => {
  delete process.env.NAVHUB_PLUGIN_SYNC_INLINE_TIMEOUT_MS;
});

afterAll(() => {
  // mock-hygiene 门禁要求环境变量改写文件声明最终清理钩子。
  delete process.env.NAVHUB_PLUGIN_SYNC_INLINE_TIMEOUT_MS;
});

describe("runPluginSyncJobInline deadline（DS-08）", () => {
  it("句柄带正 deadlineAt；快同步按 done 结算", async () => {
    const { ctx, completeJob } = fakeCtx();
    let seenDeadline = 0;
    const ok = await runPluginSyncJobInline(ctx, "plugin_seed_sync", "job-1", async (run) => {
      seenDeadline = run.deadlineAt;
      expect(run.shouldStop()).toBe(false);
    });
    expect(ok).toBe(true);
    expect(seenDeadline).toBeGreaterThan(Date.now());
    expect(completeJob).toHaveBeenCalledTimes(1);
    expect(completeJob.mock.calls[0]![1]).toBeNull();
  });

  it("超时后 handler 在边界收手，且不记成 done（按失败 exhausted 结算）", async () => {
    process.env.NAVHUB_PLUGIN_SYNC_INLINE_TIMEOUT_MS = "1000";
    const { ctx, completeJob } = fakeCtx();
    let stopped = false;
    const ok = await runPluginSyncJobInline(ctx, "plugin_tap_sync", "job-1", async (run) => {
      await sleep(1_100);
      stopped = run.shouldStop();
    });
    expect(ok).toBe(true);
    expect(stopped).toBe(true);
    expect(completeJob).toHaveBeenCalledTimes(1);
    const [jobId, err, opts] = completeJob.mock.calls[0]!;
    expect(jobId).toBe("job-1");
    expect(String(err)).toContain("超时");
    expect(opts.exhausted).toBe(true);
  });

  it("认领不到任务返回 false，不跑 execute", async () => {
    const { ctx, raw, completeJob } = fakeCtx();
    raw.mockResolvedValueOnce([]);
    const execute = vi.fn(async () => undefined);
    expect(await runPluginSyncJobInline(ctx, "plugin_seed_sync", "job-1", execute)).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    expect(completeJob).not.toHaveBeenCalled();
  });
});
