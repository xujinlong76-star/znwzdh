/**
 * 存活预算监控守卫（149 §4 预算单，2026-12-24）：每日 240 轮转 + 7 天新鲜 SLA
 * 之内，broken/suspect 优先复检——恢复要快、定性要稳，连续失败第二击不隔太久。
 * 只锁预算分配顺序与 picked 优先计数，不改判定口径（bot-blocked 不判死等归判定单）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { JobRunner } from "../src/jobs.ts";

const DAY = 86_400_000;
let dir: string;
let ctx: AppContext;

function insertSite(opts: {
  id: string;
  status?: string;
  healthOk: number;
  consecutiveFailures: number;
  lastCheckedAt: number;
}) {
  ctx.db.sqlite!
    .prepare(
      `INSERT INTO sites (id, url, title, category_id, status, enabled, sort,
                          health_ok, http_status, last_checked_at, consecutive_failures,
                          created_at, updated_at)
       VALUES (?, ?, ?, 'cat-budget', ?, 1, 0, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      opts.id,
      `https://${opts.id}.example.com`,
      opts.id,
      opts.status ?? "active",
      opts.healthOk,
      opts.healthOk ? 200 : 404,
      opts.lastCheckedAt,
      opts.consecutiveFailures,
      opts.lastCheckedAt,
      opts.lastCheckedAt,
    );
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-liveness-budget-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 1000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  await ctx.repo.createCategory({ id: "cat-budget", title: "预算监控", sort: 1, source: "api" } as never);
  const now = Date.now();
  // 健康但最久未查：旧口径（纯陈旧排序）会排第一
  insertSite({ id: "healthy-stale", healthOk: 1, consecutiveFailures: 0, lastCheckedAt: now - 30 * DAY });
  insertSite({ id: "healthy-fresh", healthOk: 1, consecutiveFailures: 0, lastCheckedAt: now - 1 * DAY });
  // suspect：单次失败未定性，第二击要快
  insertSite({ id: "suspect-recent", healthOk: 0, consecutiveFailures: 1, lastCheckedAt: now - 2 * DAY });
  // broken：优先确认恢复
  insertSite({ id: "broken-recent", status: "broken", healthOk: 0, consecutiveFailures: 2, lastCheckedAt: now - 3 * DAY });
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("存活预算：broken/suspect 优先复检", () => {
  it("复核名额内 broken > suspect > 健康陈旧，且 picked 带优先计数进巡检报告", async () => {
    const runner = new JobRunner(ctx, { intervalMs: 1000 });
    const selection = await (runner as any).patrolTargets(4);
    const ids = selection.targets.map((s: { id: string }) => s.id);
    expect(ids.indexOf("broken-recent")).toBeLessThan(ids.indexOf("suspect-recent"));
    expect(ids.indexOf("suspect-recent")).toBeLessThan(ids.indexOf("healthy-stale"));
    expect(selection.picked.priorityBroken).toBe(1);
    expect(selection.picked.prioritySuspect).toBe(1);
  });

  it("名额只够 2 个时优先保 broken+suspect，不被健康陈旧站挤掉", async () => {
    const runner = new JobRunner(ctx, { intervalMs: 1000 });
    const selection = await (runner as any).patrolTargets(2);
    const ids = selection.targets.map((s: { id: string }) => s.id);
    expect(ids).toContain("broken-recent");
    expect(ids).toContain("suspect-recent");
  });
});
