import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { hashToken } from "../src/auth.ts";
import { inFlightRunsSnapshot, JobRunner, jobEventBus } from "../src/jobs.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let writeAuth: { authorization: string };
let adminAuth: { authorization: string };
const auditFailure = new Error("auditStrict injected failure");

async function withAuditFailure<T>(work: () => Promise<T>): Promise<T> {
  const original = ctx.repo.auditStrict.bind(ctx.repo);
  ctx.repo.auditStrict = async (..._args: Parameters<typeof ctx.repo.auditStrict>) => { throw auditFailure; };
  try { return await work(); } finally { ctx.repo.auditStrict = original; }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-jobs-audit-atomicity-"));
  ctx = await createContext(loadConfig({
    mode: "lite", sqlitePath: join(dir, "jobs.db"), authRequired: true,
    identitySecret: "jobs-audit-atomicity-secret",
    embedding: { enabled: false, cacheDir: join(dir, "models") },
    fetch: { timeoutMs: 1500, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubJobsAuditTest/1.0" },
    corsOrigins: ["*"],
  } as never));
  app = await buildServer(ctx);
  await app.ready();
  const writeRaw = "jobs-audit-write-token", adminRaw = "jobs-audit-admin-token";
  await ctx.repo.createApiToken({ name: "jobs-audit-write", tokenHash: hashToken(writeRaw), scopes: "write" });
  await ctx.repo.createApiToken({ name: "jobs-audit-admin", tokenHash: hashToken(adminRaw), scopes: "admin" });
  writeAuth = { authorization: `Bearer ${writeRaw}` };
  adminAuth = { authorization: `Bearer ${adminRaw}` };
});

beforeEach(async () => { await ctx.repo.run("DELETE FROM jobs"); });
afterAll(async () => { await app.close(); await ctx.close(); rmSync(dir, { recursive: true, force: true }); });

describe("Jobs auditStrict 失败回滚", () => {
  it("enqueue：审计失败时不留下 pending job", async () => {
    const response = await withAuditFailure(() => app.inject({ method: "POST", url: "/api/jobs", headers: writeAuth, payload: { kind: "recompute_rank" } }));
    expect(response.statusCode).toBe(500);
    const rows = await ctx.repo.raw("SELECT id FROM jobs WHERE kind = 'recompute_rank'");
    expect(rows).toHaveLength(0);
  });

  it("cancel：审计失败不改 running 状态、不 abort、不发事件；提交后才 abort 和 emit", async () => {
    const id = await ctx.repo.enqueueJob("recompute_rank", {});
    let entered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const originalClicks = ctx.repo.clickCountsSince.bind(ctx.repo);
    ctx.repo.clickCountsSince = async (...args: Parameters<typeof ctx.repo.clickCountsSince>) => { entered(); await gate; return originalClicks(...args); };
    const runner = new JobRunner(ctx, { maxPerTick: 1, enableCron: false });
    const tick = runner.tick();
    let eventCount = 0;
    let statusAtEmit: string | undefined;
    const listener = (event: { jobId: string; status: string }) => {
      if (event.jobId !== id) return;
      eventCount++;
      statusAtEmit = (ctx.db.sqlite!.prepare("SELECT status FROM jobs WHERE id = ?").get(id) as { status?: string } | undefined)?.status;
    };
    jobEventBus.on("job", listener);
    try {
      await Promise.race([enteredPromise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("runner did not enter handler")), 4000))]);
      expect(inFlightRunsSnapshot().some((r) => r.jobId === id && !r.abortRequested)).toBe(true);
      const failed = await withAuditFailure(() => app.inject({ method: "POST", url: `/api/jobs/${id}/cancel`, headers: writeAuth }));
      expect(failed.statusCode).toBe(500);
      expect((await ctx.repo.getJob(id))?.status).toBe("running");
      expect(inFlightRunsSnapshot().some((r) => r.jobId === id && r.abortRequested)).toBe(false);
      expect(eventCount).toBe(0);

      const committed = await app.inject({ method: "POST", url: `/api/jobs/${id}/cancel`, headers: writeAuth });
      expect(committed.statusCode).toBe(200);
      expect(committed.json().status).toBe("cancelling");
      expect(inFlightRunsSnapshot().some((r) => r.jobId === id && r.abortRequested)).toBe(true);
      expect(eventCount).toBe(1);
      expect(statusAtEmit).toBe("cancelling");
    } finally {
      release();
      jobEventBus.off("job", listener);
      await tick;
      ctx.repo.clickCountsSince = originalClicks;
    }
  });

  it("retry：审计失败回滚 CAS 状态和 attempts", async () => {
    const id = await ctx.repo.enqueueJob("recompute_rank", {});
    await ctx.repo.run("UPDATE jobs SET status = 'failed', attempts = 2 WHERE id = ?", [id]);
    const response = await withAuditFailure(() => app.inject({ method: "POST", url: `/api/jobs/${id}/retry`, headers: writeAuth }));
    expect(response.statusCode).toBe(500);
    const row = await ctx.repo.getJob(id);
    expect(row?.status).toBe("failed");
    expect(row?.attempts).toBe(2);
  });

  it("retry：并发 CAS 只有一个成功、一个审计和一个 pending 事件", async () => {
    const id = await ctx.repo.enqueueJob("recompute_rank", {});
    await ctx.repo.run("UPDATE jobs SET status = 'failed', attempts = 2 WHERE id = ?", [id]);
    let audits = 0, events = 0;
    const original = ctx.repo.auditStrict.bind(ctx.repo);
    ctx.repo.auditStrict = async (...args: Parameters<typeof ctx.repo.auditStrict>) => { audits++; return original(...args); };
    const listener = (event: { jobId: string; status: string }) => { if (event.jobId === id && event.status === "pending") events++; };
    jobEventBus.on("job", listener);
    try {
      const responses = await Promise.all([1, 2].map(() => app.inject({ method: "POST", url: `/api/jobs/${id}/retry`, headers: writeAuth })));
      expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
      expect(audits).toBe(1);
      expect(events).toBe(1);
      expect((await ctx.repo.getJob(id))?.status).toBe("pending");
    } finally { ctx.repo.auditStrict = original; jobEventBus.off("job", listener); }
  });

  it("prune：审计失败时删除操作回滚", async () => {
    const id = await ctx.repo.enqueueJob("recompute_rank", {});
    await ctx.repo.run("UPDATE jobs SET status = 'done', updated_at = ? WHERE id = ?", [Date.now() - 3 * 86_400_000, id]);
    const response = await withAuditFailure(() => app.inject({ method: "POST", url: "/api/jobs/prune", headers: adminAuth, payload: { olderThanDays: 1, statuses: ["done"] } }));
    expect(response.statusCode).toBe(500);
    expect((await ctx.repo.getJob(id))?.status).toBe("done");
  });
});
