/**
 * 独立排期定时器（P1-4）。
 *
 * 守两件事：
 *  1. 排期不再依赖 worker tick —— 不调用 tick() 也能按时入队；
 *  2. 去重入队 —— 同 kind 已有没跑完的任务时不再排第二条（旧实现会）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { DEFAULT_CRON_SCHEDULES, JOB_KINDS, JobRunner, planJobLanes } from "../src/jobs.ts";

const dirs: string[] = [];
const contexts: AppContext[] = [];

async function makeCtx(): Promise<AppContext> {
  const dir = mkdtempSync(join(tmpdir(), "navhub-cron-"));
  dirs.push(dir);
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "cron.db"),
    embedding: {
      model: "Xenova/bge-small-zh-v1.5",
      endpoint: "https://hf-mirror.com",
      dtype: "q8",
      cacheDir: join(dir, "models"),
      dim: 512,
      enabled: false,
    },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  const ctx = await createContext(config);
  contexts.push(ctx);
  return ctx;
}

afterEach(async () => {
  vi.useRealTimers();
  for (const ctx of contexts.splice(0)) await ctx.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("cron 独立定时器", () => {
  it("不调用 tick()，排期也会到点入队", async () => {
    const ctx = await makeCtx();
    const runner = new JobRunner(ctx);
    runner.startCronTimer(10);
    try {
      await new Promise((r) => setTimeout(r, 400));
      const pending = await ctx.repo.pendingJobsByKind();
      // 空库时所有排期都算到期：至少 recompute_rank 应该在队列里
      expect(pending.get("recompute_rank")).toBeGreaterThanOrEqual(1);
      // 水位已推进：同一周期内不会重复入队
      expect(await ctx.repo.getSystemState<number>("cron:last_run:recompute_rank")).toBeGreaterThan(0);
    } finally {
      runner.stop();
    }
  });

  it("同 kind 已有没跑完的任务时不再排第二条（去重入队）", async () => {
    const ctx = await makeCtx();
    // 模拟「上一周期排的任务还在跑」：队列里已有一条 pending 的 recompute_rank
    await ctx.repo.enqueueJob("recompute_rank", {});

    // maxPerTick=0：只跑排期检查，不消费任务
    const runner = new JobRunner(ctx, { enableCron: true, maxPerTick: 0 });
    await runner.tick();

    const pending = await ctx.repo.pendingJobsByKind();
    // 旧实现（enqueueJob）会插到 2；去重后仍然是那一条
    expect(pending.get("recompute_rank")).toBe(1);
    // 其它 kind 不受影响，照常排期
    expect(pending.get("purge_trash")).toBeGreaterThanOrEqual(1);
  });

  it("采集收敛后 crawl_fetch 由独立排期器入队，crawl_sources 停排期只保留 handler", async () => {
    // F2-01 收敛 3/3：到期源只由 crawl_fetch 一条管线生产/消费；
    // crawl_sources kind/handler 保留供手动排空存量任务，绝不再被排期。
    expect(JOB_KINDS).toContain("crawl_fetch");
    expect(JOB_KINDS).toContain("crawl_sources");
    expect(DEFAULT_CRON_SCHEDULES.some((item) => item.kind === "crawl_fetch")).toBe(true);
    expect(DEFAULT_CRON_SCHEDULES.some((item) => item.kind === "crawl_sources")).toBe(false);
    const ctx = await makeCtx();
    const runner = new JobRunner(ctx);
    runner.startCronTimer(10);
    try {
      await new Promise((r) => setTimeout(r, 400));
      const pending = await ctx.repo.pendingJobsByKind();
      expect(pending.get("crawl_fetch")).toBeGreaterThanOrEqual(1);
      expect(pending.get("crawl_sources") ?? 0).toBe(0);
    } finally {
      runner.stop();
    }
  });

});

describe("daily_brief 当天缺期自愈（2026-12-25 缺期防再发）", () => {
  // 上海 2026-12-26 10:00 = UTC 02:00；水位停在当天 05:30（入队时已推进、
  // 任务随后失败/未消费），24h interval 未到期——旧实现整天不再入队。
  const NOW = Date.UTC(2026, 11, 26, 2, 0, 0);
  const WATERMARK_TODAY = Date.UTC(2026, 11, 25, 21, 30, 0); // 上海 12-26 05:30

  async function tickAt(now: number, ctx: AppContext): Promise<void> {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const runner = new JobRunner(ctx, { enableCron: true, maxPerTick: 0 });
    await runner.tick();
    vi.useRealTimers();
  }

  it("水位为今天但当天无简报行、已过宽限时刻：仍补入队 daily_brief", async () => {
    const ctx = await makeCtx();
    await ctx.repo.setSystemState("cron:last_run:daily_brief", WATERMARK_TODAY);
    await tickAt(NOW, ctx);
    const pending = await ctx.repo.pendingJobsByKind();
    expect(pending.get("daily_brief")).toBe(1);
    // 补入队不推进常规水位：明天仍按原 interval 到期，不因自愈漂移排期
    expect(await ctx.repo.getSystemState<number>("cron:last_run:daily_brief")).toBe(WATERMARK_TODAY);
  });

  it("当天已有简报行时不重复入队，往期缺失也不补造行", async () => {
    const ctx = await makeCtx();
    await ctx.repo.setSystemState("cron:last_run:daily_brief", WATERMARK_TODAY);
    await ctx.repo.upsertDailyBrief({
      date: "2026-12-26",
      generatedAt: NOW,
      opening: "开场白",
      openingMode: "template",
      payload: JSON.stringify({ date: "2026-12-26", hotPicks: [], newSitesScope: "recent", newSites: [] }),
    });
    await tickAt(NOW, ctx);
    const pending = await ctx.repo.pendingJobsByKind();
    expect(pending.get("daily_brief") ?? 0).toBe(0);
    // 诚实口径：12-25 缺期保持缺失，绝不用今天的榜单补造往期
    expect(await ctx.repo.getDailyBrief("2026-12-25")).toBeNull();
  });

  it("宽限时刻（上海 06:00）之前当天无行也不补入队", async () => {
    const ctx = await makeCtx();
    // 上海 05:30，水位 05:10——正点任务可能还在跑，不抢跑补入队
    await ctx.repo.setSystemState("cron:last_run:daily_brief", Date.UTC(2026, 11, 25, 21, 10, 0));
    await tickAt(WATERMARK_TODAY, ctx);
    const pending = await ctx.repo.pendingJobsByKind();
    expect(pending.get("daily_brief") ?? 0).toBe(0);
  });

  it("补入队节流：上次补入队不足 30 分钟不重复补，超过则再补", async () => {
    const ctx = await makeCtx();
    await ctx.repo.setSystemState("cron:last_run:daily_brief", WATERMARK_TODAY);
    await ctx.repo.setSystemState("cron:brief_backfill_last_attempt", NOW - 5 * 60_000);
    await tickAt(NOW, ctx);
    expect((await ctx.repo.pendingJobsByKind()).get("daily_brief") ?? 0).toBe(0);

    await ctx.repo.setSystemState("cron:brief_backfill_last_attempt", NOW - 31 * 60_000);
    await tickAt(NOW, ctx);
    expect((await ctx.repo.pendingJobsByKind()).get("daily_brief")).toBe(1);
  });
});

describe("planJobLanes（PG 按 kind 并发）", () => {
  it("每 kind 不超过 maxConcurrency，总量不超过 slots", () => {
    const lanes = planJobLanes(new Map([["health_check", 10], ["reindex", 5]]));
    // health_check 的 maxConcurrency=2，reindex=1，总量 3 ≤ 4
    expect(lanes).toEqual([
      { kind: "health_check", lanes: 2 },
      { kind: "reindex", lanes: 1 },
    ]);
  });

  it("待办不足时不多开 lane，积压多的 kind 先拿名额", () => {
    // slots=2：health_check（3 条积压）先拿满 2 条，recompute_rank 只能等下一轮
    const lanes = planJobLanes(new Map([["recompute_rank", 1], ["health_check", 3]]), 2);
    expect(lanes).toEqual([{ kind: "health_check", lanes: 2 }]);

    // 单条待办只开 1 条 lane，不按上限空转
    expect(planJobLanes(new Map([["health_check", 1]]))).toEqual([{ kind: "health_check", lanes: 1 }]);
  });
});
