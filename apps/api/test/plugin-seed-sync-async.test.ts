/**
 * 官方种子同步异步化（B3）：POST /api/admin/plugins/seed-sync 改为 202 入队。
 *
 * 旧契约是「请求内循环全部种子定义逐个建/改插件、返回 200 + 全量结果」——
 * 种子数持续增长后单次请求越来越长，超时/中断会丢一半进度。
 * 新契约（沿用 backup_restore 与 url-health jobs 的既有模式）：
 *   POST /api/admin/plugins/seed-sync → 202 { jobId, statusUrl, deduplicated }
 *   GET  /api/admin/plugins/seed-sync/status/:jobId → { status, progress, result? }
 *   取消 / 重试复用通用 POST /api/jobs/:id/cancel|retry。
 * 在途二次提交返回同一个 jobId（deduplicated: true），不另起任务。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { JobRunner } from "../src/jobs.ts";
import { seedPluginDefs } from "../src/seed-plugins.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-seed-sync-async-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    auth: { enabled: false },
    embedding: { enabled: false },
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 文件句柄异步释放
  }
});

/** 认领并跑完所有待办任务（与 backup-async-api.test.ts 同款驱动方式） */
async function tick(): Promise<void> {
  await new JobRunner(ctx, { enableCron: false }).tick();
}

async function postSeedSync(): Promise<{ statusCode: number; body: any }> {
  const res = await app.inject({ method: "POST", url: "/api/admin/plugins/seed-sync" });
  return { statusCode: res.statusCode, body: res.json() };
}

async function getSeedSyncStatus(jobId: string): Promise<{ statusCode: number; body: any }> {
  const res = await app.inject({ method: "GET", url: `/api/admin/plugins/seed-sync/status/${jobId}` });
  return { statusCode: res.statusCode, body: res.json() };
}

describe("POST /api/admin/plugins/seed-sync 异步入队", () => {
  it("审计失败时回滚种子同步任务入队", async () => {
    const original = ctx.repo.auditStrict.bind(ctx.repo);
    ctx.repo.auditStrict = async () => { throw new Error("audit unavailable"); };
    let failed;
    try {
      failed = await postSeedSync();
    } finally {
      ctx.repo.auditStrict = original;
    }
    expect(failed!.statusCode).toBe(500);
    const rows = await ctx.repo.raw("SELECT id FROM jobs WHERE kind='plugin_seed_sync'");
    expect(rows).toHaveLength(0);
  });

  it("返回 202 + jobId + statusUrl，请求内不再同步执行", async () => {
    const { statusCode, body } = await postSeedSync();
    expect(statusCode).toBe(202);
    expect(body.ok).toBe(true);
    expect(typeof body.jobId).toBe("string");
    expect(String(body.statusUrl)).toContain(body.jobId);
    expect(body.deduplicated).toBe(false);

    // 异步的证据：请求已返回，但种子尚未同步（seed-status 仍有可更新项）
    const statusRes = await app.inject({ method: "GET", url: "/api/admin/plugins/seed-status" });
    expect(statusRes.json().hasAvailableUpdates).toBe(true);

    // job 行真实落库
    const rows = await ctx.repo.raw("SELECT kind, status FROM jobs WHERE id = ?", [body.jobId]);
    expect(rows).toHaveLength(1);
    expect(String(rows[0]!.kind)).toBe("plugin_seed_sync");
    expect(String(rows[0]!.status)).toBe("pending");
  });

  it("在途二次提交去重：返回同一个 jobId，不另起任务", async () => {
    const first = await postSeedSync();
    expect(first.statusCode).toBe(202);
    const second = await postSeedSync();
    expect(second.statusCode).toBe(202);
    expect(second.body.jobId).toBe(first.body.jobId);
    expect(second.body.deduplicated).toBe(true);

    const rows = await ctx.repo.raw("SELECT COUNT(*) AS c FROM jobs WHERE kind = 'plugin_seed_sync'");
    expect(Number(rows[0]!.c)).toBe(1);
  });

  it("tick 执行后 status 变 done，结果与旧同步口径一致", async () => {
    const { body } = await postSeedSync();
    await tick();

    const { statusCode, body: st } = await getSeedSyncStatus(body.jobId);
    expect(statusCode).toBe(200);
    expect(st.status).toBe("done");
    expect(st.progress.total).toBe(seedPluginDefs().length);
    expect(st.progress.done).toBe(seedPluginDefs().length);
    expect(st.result).toBeTruthy();
    expect(st.result.summary.total).toBe(seedPluginDefs().length);
    expect(
      st.result.summary.added + st.result.summary.updated + st.result.summary.upToDate,
    ).toBe(seedPluginDefs().length);
    expect(st.result.summary.failed).toBe(0);
    expect(Array.isArray(st.result.details)).toBe(true);

    // 落盘的证据：seed-status 已无可更新项
    const statusRes = await app.inject({ method: "GET", url: "/api/admin/plugins/seed-status" });
    expect(statusRes.json().hasAvailableUpdates).toBe(false);
    expect(statusRes.json().upToDateCount).toBe(seedPluginDefs().length);
  });

  it("status 端点只认 plugin_seed_sync：未知 id 与其它 kind 一律 404", async () => {
    const unknown = await getSeedSyncStatus("00000000-0000-0000-0000-000000000000");
    expect(unknown.statusCode).toBe(404);

    // 造一个其它 kind 的任务：status 端点不得把它当成种子同步任务
    const otherId = await ctx.repo.enqueueJob("recompute_rank", {});
    const other = await getSeedSyncStatus(otherId);
    expect(other.statusCode).toBe(404);
    // 顺手清掉，避免污染后续用例的 tick
    await ctx.repo.cancelJob(otherId);
  });

  it("pending 任务取消后不再执行", async () => {
    const { body } = await postSeedSync();
    const cancelRes = await app.inject({ method: "POST", url: `/api/jobs/${body.jobId}/cancel` });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().status).toBe("cancelled");

    await tick();
    const st = await getSeedSyncStatus(body.jobId);
    expect(st.body.status).toBe("cancelled");
    expect(st.body.result).toBeNull();

    // 什么都没同步：本用例跑在前面的同步已完成之后会立刻再入队？不——
    // 取消发生在入队后、执行前，库里种子保持现状；这里只断言「取消后 tick 没有
    // 把它跑成 done」，不依赖全局种子状态。
  });
});

describe("取消边界：执行中途停手", () => {
  it("shouldStop 在首条前即成立：零条写入、结果标 cancelled", async () => {
    const { handlePluginSeedSync } = await import("../src/jobs/tasks/plugin-seed-sync.task.ts");
    const jobId = await ctx.repo.enqueueJob("plugin_seed_sync", {});
    // 手动把任务置为 running，让 updateJobProgress 的 WHERE status='running' 能命中
    // （本用例只验证 handler 的停手边界，不走 Runner 的认领流程）
    await ctx.repo.run("UPDATE jobs SET status = 'running', run_token = 'test-token' WHERE id = ?", [jobId]);
    const run = {
      jobId,
      runToken: "test-token",
      shouldStop: () => true,
    } as any;
    await handlePluginSeedSync(ctx, run);

    const rows = await ctx.repo.raw("SELECT meta FROM events WHERE kind = 'plugin_seed_sync' ORDER BY id DESC LIMIT 1");
    expect(rows).toHaveLength(1);
    const meta = JSON.parse(String(rows[0]!.meta));
    expect(meta.jobId).toBe(jobId);
    expect(meta.cancelled).toBe(true);
    expect(meta.summary.total).toBe(seedPluginDefs().length);
    expect(meta.summary.added).toBe(0);
    expect(meta.summary.updated).toBe(0);
    expect(meta.summary.upToDate).toBe(0);
    expect(meta.details).toEqual([]);
  });
});

describe("Runner 关闭（NAVHUB_JOBS_ENABLED=0）时请求内跑完", () => {
  // 与 tap-sync 同因：Runner 关闭时入队任务无人认领，状态恒 pending；
  // 修复后 POST 返回时任务已落终态（round10 覆盖率门禁实证此分支未覆盖）
  it("POST 返回后状态已是 done，结果与异步口径一致", async () => {
    // 上一用例手动置了 running 的停手任务未落终态：先清掉在途行，
    // 否则 enqueueJobIfAbsent 会去重到它、内联认领不到 pending 行
    await ctx.repo.run(
      "UPDATE jobs SET status = 'cancelled' WHERE kind = 'plugin_seed_sync' AND status IN ('pending', 'running', 'retrying', 'cancelling')",
    );
    process.env.NAVHUB_JOBS_ENABLED = "0";
    try {
      const { statusCode, body } = await postSeedSync();
      expect(statusCode).toBe(202);
      const st = await getSeedSyncStatus(body.jobId);
      expect(st.body.status).toBe("done");
      expect(st.body.result.summary.total).toBe(seedPluginDefs().length);
      expect(st.body.result.summary.failed).toBe(0);
    } finally {
      delete process.env.NAVHUB_JOBS_ENABLED;
    }
  });
});
