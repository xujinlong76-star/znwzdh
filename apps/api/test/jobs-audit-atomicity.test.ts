/**
 * Jobs 路由的审计原子性回归：
 * - enqueue/cancel/retry/prune 的业务写入与 auditStrict 必须同事务回滚；
 * - retry 的 CAS 并发竞争只能有一个赢家；
 * - cancel 的 AbortSignal 与事件只能在事务提交后触发。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { hashToken } from "../src/auth.ts";
import { inFlightRunsSnapshot, JobRunner, jobEventBus, type JobEventPayload } from "../src/jobs.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let writeAuth: { authorization: string };
let adminAuth: { authorization: string };

const auditFailure = new Error("auditStrict injected failure");

async function withAuditFailure<T>(work: () => Promise<T>): Promise<T> {
  const original = ctx.repo.auditStrict.bind(ctx.repo);
  ctx.repo.auditStrict = async (..._args: Parameters<typeof ctx.repo.auditStrict>) => {
    throw auditFailure;
  };
  try {
    return await work();
  } finally {
    ctx.repo.auditStrict = original;
  }
}

async function insertJob(kind: "recompute_rank" = "recompute_rank") {
  return ctx.repo.enqueueJob(kind, {});
}

async function statusOf(id: string): Promise<string | undefined> {
  return (await ctx.repo.getJob(id))?.status;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-jobs-audit-atomicity-"));
  ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "jobs.db"),
    authRequired: true,
    identitySecret: "jobs-audit-atomicity-secret",
    embedding: { enabled: false, cacheDir: join(dir, "models") },
    fetch: { timeoutMs: 1500, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubJobsAuditTest/1.0" },
    corsOrigins: ["*"],
  } as never));
  app = await buildServer(ctx);
  await app.ready();

  const writeRaw = "jobs-audit-write-token";
  const adminRaw = "jobs-audit-admin-token";
  await ctx.repo.createApiToken({ name: "jobs-audit-write", tokenHash: hashToken(writeRaw), scopes: "write" });
  await ctx.repo.createApiToken({ name: "jobs-audit-admin", tokenHash: hashToken(adminRaw), scopes: "admin" });
  writeAuth = { authorization: `Bearer ${writeRaw}` };
  adminAuth = { authorization: `Bearer ${adminRaw}` };
});

beforeEach(async () => {
  await ctx.repo.run("DELETE FROM jobs");
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Jobs auditStrict 失败回滚", () => {
  it("enqueue：审计失败时不留下 pending job", async () => {
    const before = Number((await ctx.repo.raw("SELECT COUNT(*) AS c FROM jobs WHERE kind = 'recompute_rank'"))[0]?.c ?? 0);
    const response = await withAuditFailure(() => app.inject({
      method: "POST",
      url: "/api/jobs",
      headers: writeAuth,
      payload: { kind: "recompute_rank" },
    }));
    expect(response.statusCode).toBe(500);
    const after = Number((await ctx.repo.raw("SELECT COUNT(*) AS c FROM jobs WHERE kind = 'recompute_rank'"))[0]?.c ?? 0);
    expect(after).toBe(before);
  });

  it("cancel：审计失败回滚状态，不触发 AbortSignal 或 SSE", async () => {
    const id = await insertJob();
    // 在当前 runner 的 handler 入口取得真实信号，阻塞到两次取消都返回。
    let entered!: (signal: AbortSignal) => void;
    const enteredPromise = new Promise<AbortSignal>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const runner = new JobRunner(ctx, { maxPerTick: 1, enableCron: false });
    const rank = runner.taskRegistry.get("recompute_rank");
    if (!rank) throw new Error("missing recompute_rank handler");
    runner.taskRegistry.register("recompute_rank", async (args) => {
      entered(args.run.signal);
      await gate;
      return rank(args);
    });
    const db = ctx.db.sqlite!;
    const events: Array<{ status: string; stored: string | undefined; inTransaction: boolean | undefined }> = [];
    const listener = (event: JobEventPayload) => {
      if (event.jobId !== id) return;
      const row = db.prepare("SELECT status FROM jobs WHERE id = ?").get(id) as { status: string } | undefined;
      events.push({ status: event.status, stored: row?.status, inTransaction: db.inTransaction });
    };
    jobEventBus.on("job", listener);
    const tick = runner.tick();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const signal = await Promise.race([
        enteredPromise,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("runner did not enter rank handler")), 4000);
        }),
      ]);
      const aborts: Array<boolean | undefined> = [];
      signal.addEventListener("abort", () => aborts.push(db.inTransaction), { once: true });
      // 认领任务本身会广播 running。保留完整序列，取消期间额外发出任何事件都应报错。
      const started = { status: "running", stored: "running", inTransaction: false };
      expect(events).toEqual([started]);
      expect(inFlightRunsSnapshot().some((run) => run.jobId === id && !run.abortRequested)).toBe(true);
      const beforeCancel = await ctx.repo.getJob(id);

      const failed = await withAuditFailure(() => app.inject({
        method: "POST",
        url: `/api/jobs/${id}/cancel`,
        headers: writeAuth,
      }));
      expect(failed.statusCode).toBe(500);
      expect(await statusOf(id)).toBe("running");
      expect(await ctx.repo.getJob(id)).toEqual(beforeCancel);
      expect(inFlightRunsSnapshot().some((run) => run.jobId === id && run.abortRequested)).toBe(false);
      expect(signal.aborted).toBe(false);
      expect(aborts).toEqual([]);
      expect(events).toEqual([started]);

      const committed = await app.inject({
        method: "POST",
        url: `/api/jobs/${id}/cancel`,
        headers: writeAuth,
      });
      expect(committed.statusCode).toBe(200);
      expect(committed.json().status).toBe("cancelling");
      expect(inFlightRunsSnapshot().some((run) => run.jobId === id && run.abortRequested)).toBe(true);
      expect(signal.aborted).toBe(true);
      expect(aborts).toEqual([false]);
      expect(events).toEqual([started, { status: "cancelling", stored: "cancelling", inTransaction: false }]);
    } finally {
      clearTimeout(timeout);
      release();
      jobEventBus.off("job", listener);
      await tick;
    }
  });

  it("retry：审计失败时 CAS 状态和 attempts 一并回滚", async () => {
    const id = await insertJob();
    await ctx.repo.run("UPDATE jobs SET status = 'failed', attempts = 2 WHERE id = ?", [id]);
    const response = await withAuditFailure(() => app.inject({
      method: "POST",
      url: `/api/jobs/${id}/retry`,
      headers: writeAuth,
    }));
    expect(response.statusCode).toBe(500);
    const row = await ctx.repo.getJob(id);
    expect(row?.status).toBe("failed");
    expect(row?.attempts).toBe(2);
  });

  it("retry：两个并发请求只有一个 CAS 成功、一个审计和一个事件", async () => {
    const id = await insertJob();
    await ctx.repo.run("UPDATE jobs SET status = 'failed', attempts = 2 WHERE id = ?", [id]);
    let audits = 0;
    const original = ctx.repo.auditStrict.bind(ctx.repo);
    ctx.repo.auditStrict = async (...args: Parameters<typeof ctx.repo.auditStrict>) => {
      audits++;
      return original(...args);
    };
    let events = 0;
    const listener = (event: { jobId: string; status: string }) => {
      if (event.jobId === id && event.status === "pending") events++;
    };
    jobEventBus.on("job", listener);
    try {
      const responses = await Promise.all([1, 2].map(() => app.inject({
        method: "POST",
        url: `/api/jobs/${id}/retry`,
        headers: writeAuth,
      })));
      expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
      expect(audits).toBe(1);
      expect(events).toBe(1);
      expect(await statusOf(id)).toBe("pending");
    } finally {
      ctx.repo.auditStrict = original;
      jobEventBus.off("job", listener);
    }
  });

  it("prune：审计失败时删除操作回滚", async () => {
    const id = await insertJob();
    await ctx.repo.run("UPDATE jobs SET status = 'done', updated_at = ? WHERE id = ?", [Date.now() - 3 * 86_400_000, id]);
    const response = await withAuditFailure(() => app.inject({
      method: "POST",
      url: "/api/jobs/prune",
      headers: adminAuth,
      payload: { olderThanDays: 1, statuses: ["done"] },
    }));
    expect(response.statusCode).toBe(500);
    expect(await statusOf(id)).toBe("done");
  });
});
