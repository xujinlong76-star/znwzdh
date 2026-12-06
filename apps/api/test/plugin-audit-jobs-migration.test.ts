/**
 * P14-B 守卫：审计队列迁 jobs 表（kind=plugin_audit）。
 *
 * 不变量（旧文件队列两条全红，见 p14b 红守卫实测：双副本探活 2 次、
 * 跨副本认领 null）：
 *   1. 同 slug+urls 双副本并发入队 → 单任务、每条 URL 恰探活一次；
 *   2. A 入队的任务 B 能看见并认领续跑（A 消失不丢任务）；
 *   3. SIGTERM 停机后新实例启动清扫续跑，计数桩断言无 URL 被探两次；
 *   4. 存量 audit-jobs.json 未终态任务导入后可完成（cursor 续跑、id 保留）；
 *   5. 回滚导出脚本写出的文件可被旧代码（openAuditQueue）读回；
 *   6. cancel/retry 与旧队列同口径（退避排期、轮次上限、终态后可重跑）。
 *
 * 全部跑真实 SQLite 文件库 + 真实 JobRunner；探活由测试桩计数（不出网）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { openAuditQueue, type AuditJobResult } from "@navhub/core";
import { openDb, Repository, type Db } from "@navhub/store";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { JobRunner } from "../src/jobs.ts";
import {
  getAuditQueue,
  migrateLegacyAuditQueue,
  requeueShutdownCancelledAuditJobs,
  runPluginAuditJob,
  setPluginAuditProbeForTest,
  PLUGIN_AUDIT_KIND,
} from "../src/audit-queue-service.ts";
import "../src/fs-file-store.ts";

const execFileAsync = promisify(execFile);
const dir = mkdtempSync(join(tmpdir(), "navhub-p14b-"));
const dbPath = join(dir, "p14b.db");

let dbA: Db;
let dbB: Db;
let repoA: Repository;
let repoB: Repository;

/** 计数探活桩：记录每条 URL 被探次数 */
function countingProbe(counts: Map<string, number>) {
  return async (url: string): Promise<AuditJobResult> => {
    counts.set(url, (counts.get(url) ?? 0) + 1);
    return { kind: "ok", status: 200 };
  };
}

beforeAll(async () => {
  // 双副本 = 同一 DB 文件的两条连接（两个 Repository 实例）
  dbA = await openDb({ dialect: "sqlite", sqlitePath: dbPath });
  repoA = new Repository(dbA);
  dbB = await openDb({ dialect: "sqlite", sqlitePath: dbPath });
  repoB = new Repository(dbB);
});

afterAll(async () => {
  setPluginAuditProbeForTest(null);
  await dbA.close().catch(() => {});
  await dbB.close().catch(() => {});
  rmSync(dir, { recursive: true, force: true });
});

describe("P14-B 不变量1/2：双副本去重、单执行、跨实例可见", () => {
  it("双副本并发入队同批 URL：单任务、双认领只有一个胜者、每条 URL 恰探一次", async () => {
    const urls = ["https://dup.example.com/1", "https://dup.example.com/2", "https://dup.example.com/3"];
    const queueA = getAuditQueue(repoA);
    const queueB = getAuditQueue(repoB);
    const [jobA, jobB] = await Promise.all([
      queueA.enqueue({ slug: "dup-pack", urls }),
      queueB.enqueue({ slug: "dup-pack", urls }),
    ]);
    expect(jobA.id).toBe(jobB.id);
    expect([jobA.deduplicated === true, jobB.deduplicated === true].filter(Boolean)).toHaveLength(1);

    // 双副本同时认领：只有一个拿到任务
    const [claimA, claimB] = await Promise.all([
      repoA.claimNextJob({ kinds: [PLUGIN_AUDIT_KIND] }),
      repoB.claimNextJob({ kinds: [PLUGIN_AUDIT_KIND] }),
    ]);
    const winners = [claimA, claimB].filter(Boolean);
    expect(winners).toHaveLength(1);
    const claimed = winners[0]!;
    const winnerRepo = claimA ? repoA : repoB;

    const counts = new Map<string, number>();
    setPluginAuditProbeForTest(countingProbe(counts));
    try {
      await runPluginAuditJob(winnerRepo, {
        jobId: claimed.id,
        runToken: claimed.runToken,
        shouldStop: () => false,
      }, claimed.payload);
    } finally {
      setPluginAuditProbeForTest(null);
    }
    for (const url of urls) expect(counts.get(url)).toBe(1);

    const done = await winnerRepo.completeJob(claimed.id, null, { runToken: claimed.runToken });
    expect(done).toBe(true);
    const finished = await queueB.get(claimed.id);
    expect(finished?.state).toBe("done");
    expect(finished?.progress.cursor).toBe(3);

    // 终态后同批重跑是有意的：新任务、新 id、不去重
    const rerun = await queueA.enqueue({ slug: "dup-pack", urls });
    expect(rerun.id).not.toBe(claimed.id);
    expect(rerun.deduplicated).not.toBe(true);
    await queueA.cancel(rerun.id);
  });

  it("A 入队、B 可见并认领续跑（A 消失不丢任务）", async () => {
    const queueA = getAuditQueue(repoA);
    const queueB = getAuditQueue(repoB);
    const job = await queueA.enqueue({ slug: "handoff-pack", urls: ["https://handoff.example.com/1"] });
    const seenByB = await queueB.get(job.id);
    expect(seenByB?.slug).toBe("handoff-pack");
    const listedByB = await queueB.list();
    expect(listedByB.some((j) => j.id === job.id)).toBe(true);
    const claimed = await repoB.claimNextJob({ kinds: [PLUGIN_AUDIT_KIND] });
    expect(claimed?.id).toBe(job.id);
    await repoB.completeJob(job.id, null, { runToken: claimed!.runToken });
  });
});

describe("P14-B 不变量6：cancel/retry 与旧队列同口径", () => {
  it("cancel pending → canceled；retry 退避排期且保留 cursor；超轮次拒绝", async () => {
    const queue = getAuditQueue(repoA);
    const job = await queue.enqueue({ slug: "retry-pack", urls: ["https://retry.example.com/1", "https://retry.example.com/2"] });
    const canceled = await queue.cancel(job.id);
    expect(canceled?.state).toBe("canceled");

    const before = Date.now();
    const retried = await queue.retry(job.id);
    expect(retried?.state).toBe("pending");
    expect(retried?.nextRunAt).toBeGreaterThan(before); // 指数退避排期，不是立即可认领

    // 退避到期前不可认领
    const earlyClaim = await repoA.claimNextJob({ kinds: [PLUGIN_AUDIT_KIND] });
    expect(earlyClaim?.id).not.toBe(job.id);

    // 轮次上限：payload.attempt=3 时 retry 拒绝
    await repoA.run("UPDATE jobs SET status = 'cancelled', next_run_at = NULL WHERE id = ?", [job.id]);
    const row = await repoA.getJob(job.id);
    const payload = row!.payload as { attempt: number };
    payload.attempt = 3;
    await repoA.run("UPDATE jobs SET payload = ? WHERE id = ?", [JSON.stringify(payload), job.id]);
    expect(await queue.retry(job.id)).toBeNull();
  });

  it("cancel done 返回 null（不可取消已完成）", async () => {
    const queue = getAuditQueue(repoA);
    const job = await queue.enqueue({ slug: "done-pack", urls: ["https://done.example.com/1"] });
    const claimed = await repoA.claimNextJob({ kinds: [PLUGIN_AUDIT_KIND] });
    expect(claimed?.id).toBe(job.id);
    await repoA.completeJob(job.id, null, { runToken: claimed!.runToken });
    expect(await queue.cancel(job.id)).toBeNull();
  });
});

describe("P14-B 不变量4/5：存量导入与回滚导出", () => {
  const legacyPath = join(dir, "audit-jobs.json");

  it("未终态任务导入（id/cursor 保留）、终态跳过、文件留底改名；导入后从 cursor 续跑完成", async () => {
    const urls = [1, 2, 3, 4, 5].map((i) => `https://legacy.example.com/${i}`);
    const legacy = {
      version: 1,
      jobs: [
        {
          id: "job_legacy_pending",
          slug: "legacy-pack",
          idempotencyKey: "legacy-key-pending",
          urls,
          state: "pending",
          progress: { cursor: 3, total: 5, ok: 3, blocked: 0, suspicious: 0, broken: 0 },
          results: [{ kind: "ok", status: 200 }, { kind: "ok", status: 200 }, { kind: "ok", status: 200 }, null, null],
          createdAt: 1000,
          updatedAt: 2000,
          attempt: 1,
        },
        {
          id: "job_legacy_running",
          slug: "legacy-running-pack",
          idempotencyKey: "legacy-key-running",
          urls: ["https://legacy.example.com/r1"],
          state: "running",
          progress: { cursor: 0, total: 1, ok: 0, blocked: 0, suspicious: 0, broken: 0 },
          results: [null],
          createdAt: 1500,
          updatedAt: 2500,
          attempt: 2,
        },
        {
          id: "job_legacy_done",
          slug: "legacy-done-pack",
          idempotencyKey: "legacy-key-done",
          urls: ["https://legacy.example.com/d1"],
          state: "done",
          progress: { cursor: 1, total: 1, ok: 1, blocked: 0, suspicious: 0, broken: 0 },
          results: [{ kind: "ok", status: 200 }],
          createdAt: 500,
          updatedAt: 900,
          attempt: 1,
        },
      ],
    };
    writeFileSync(legacyPath, JSON.stringify(legacy), "utf8");
    process.env.NAVHUB_AUDIT_QUEUE_PATH = legacyPath;
    try {
      const result = await migrateLegacyAuditQueue(repoA);
      expect(result.imported).toBe(2);
      expect(result.skippedTerminal).toBe(1);
      expect(result.renamedTo).toContain(".migrated-");
      expect(existsSync(legacyPath)).toBe(false);
      expect(existsSync(result.renamedTo!)).toBe(true);

      const queue = getAuditQueue(repoA);
      const imported = await queue.get("job_legacy_pending");
      expect(imported?.state).toBe("pending");
      expect(imported?.progress.cursor).toBe(3);
      expect(imported?.attempt).toBe(1);
      expect(await queue.get("job_legacy_done")).toBeNull();

      // 从 cursor 续跑：只探剩下的 2 条
      const claimed = await repoA.claimNextJob({ kinds: [PLUGIN_AUDIT_KIND] });
      expect(claimed?.id).toBe("job_legacy_pending");
      const counts = new Map<string, number>();
      setPluginAuditProbeForTest(countingProbe(counts));
      try {
        await runPluginAuditJob(repoA, {
          jobId: claimed!.id,
          runToken: claimed!.runToken,
          shouldStop: () => false,
        }, claimed!.payload);
      } finally {
        setPluginAuditProbeForTest(null);
      }
      expect([...counts.keys()].sort()).toEqual([urls[3], urls[4]]);
      await repoA.completeJob(claimed!.id, null, { runToken: claimed!.runToken });
      const finished = await queue.get("job_legacy_pending");
      expect(finished?.progress.cursor).toBe(5);
      expect(finished?.results.every((r) => r?.kind === "ok")).toBe(true);

      // 迁移幂等：文件已改名，再跑导入 0
      const again = await migrateLegacyAuditQueue(repoA);
      expect(again.imported).toBe(0);
      expect(again.renamedTo).toBeNull();
    } finally {
      delete process.env.NAVHUB_AUDIT_QUEUE_PATH;
    }
  });

  it("回滚导出：未终态任务写回旧形态且可被旧代码读回", async () => {
    const outPath = join(dir, "rollback-audit-jobs.json");
    const script = resolve(__dirname, "../../../scripts/export-audit-jobs-rollback.mjs");
    const { stdout } = await execFileAsync(process.execPath, [script, "--db", dbPath, "--out", outPath]);
    expect(stdout).toContain("已导出");
    const parsed = JSON.parse(readFileSync(outPath, "utf8")) as { version: number; jobs: Array<{ id: string; state: string }> };
    expect(parsed.version).toBe(1);
    // job_legacy_running 仍未终态，应在导出里；已完成的 job_legacy_pending 不在
    expect(parsed.jobs.map((j) => j.id)).toContain("job_legacy_running");
    expect(parsed.jobs.map((j) => j.id)).not.toContain("job_legacy_pending");

    // 旧代码路径读回：openAuditQueue 能列出并认领
    const oldQueue = await openAuditQueue(outPath);
    const listed = await oldQueue.list();
    expect(listed.some((j) => j.id === "job_legacy_running")).toBe(true);
    const claimed = await oldQueue.claim();
    expect(claimed?.id).toBe("job_legacy_running");
  });
});

describe("P14-B 不变量3：SIGTERM 停机后新实例续跑无重复探活", () => {
  let ctx: AppContext;

  beforeAll(async () => {
    ctx = await createContext(
      loadConfig({
        mode: "lite",
        sqlitePath: join(dir, "sigterm.db"),
        identitySecret: "test-secret-please-rotate",
        identitySignatureStrict: false,
        embedding: {
          model: "Xenova/bge-small-zh-v1.5",
          endpoint: "https://hf-mirror.com",
          dtype: "q8",
          cacheDir: join(dir, "models"),
          dim: 512,
          enabled: false,
        },
        fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
        corsOrigins: ["*"],
      }),
    );
  });

  afterAll(async () => {
    setPluginAuditProbeForTest(null);
    await ctx.close();
  });

  it("停机收 cancelled 且进度落盘；启动清扫后新 Runner 续跑，每条 URL 恰探一次", async () => {
    const urls = Array.from({ length: 25 }, (_, i) => `https://sigterm.example.com/${i + 1}`);
    const counts = new Map<string, number>();
    let probeCalls = 0;
    let releaseBarrier: (() => void) | null = null;
    const barrier = new Promise<void>((r) => { releaseBarrier = r; });
    setPluginAuditProbeForTest(async (url: string) => {
      counts.set(url, (counts.get(url) ?? 0) + 1);
      probeCalls += 1;
      // 第 13 次探活卡住：制造「已落盘 10 条 + 在途 3 条」的停机窗口
      if (probeCalls === 13) await barrier;
      return { kind: "ok", status: 200 };
    });
    try {
      const queue = getAuditQueue(ctx.repo);
      const job = await queue.enqueue({ slug: "sigterm-pack", urls });

      const runner = new JobRunner(ctx, {});
      const ticking = runner.tick();
      for (let i = 0; i < 400 && probeCalls < 13; i++) await new Promise((r) => setTimeout(r, 25));
      expect(probeCalls).toBe(13);

      // 模拟 SIGTERM：stop() 中止在途任务，drain 等 handler 在批边界结算
      runner.stop();
      releaseBarrier!();
      await runner.drain(10_000);
      await ticking;

      const stopped = await ctx.repo.getJob(job.id);
      expect(stopped?.status).toBe("cancelled");
      const stoppedPayload = stopped!.payload as { progress: { cursor: number } };
      expect(stoppedPayload.progress.cursor).toBe(13); // 在途批次进度已落盘，不重测

      // 新实例启动清扫：停机中止的行重新排队
      const requeued = await requeueShutdownCancelledAuditJobs(ctx.repo);
      expect(requeued).toBe(1);

      const runner2 = new JobRunner(ctx, {});
      await runner2.tick();
      const finished = await ctx.repo.getJob(job.id);
      expect(finished?.status).toBe("done");
      for (const url of urls) expect(counts.get(url)).toBe(1);
      const auditJob = await queue.get(job.id);
      expect(auditJob?.state).toBe("done");
      expect(auditJob?.progress).toMatchObject({ cursor: 25, total: 25, ok: 25 });
      expect(auditJob?.attempt).toBe(2);
    } finally {
      setPluginAuditProbeForTest(null);
    }
  }, 60_000);
});
