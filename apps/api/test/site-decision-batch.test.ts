/**
 * 批量站点决策信号接口（POST /api/sites/decision-batch）硬约束测试：
 *  1. 按站点 id 批量取价格分面 + 分类名次分位 + 健康趋势摘要，口径与
 *     单站 GET /api/sites/:id/decision 逐字一致（价格=facets.pricing
 *     受控词、名次=分类内公开列表同序、趋势=health_checks 真实历史）；
 *  2. 名次分位沿用单站口径：分类总数 >= 10 才给 percentile，小样本回 null；
 *  3. 无数据诚实无信号：价格未标注回 null、巡检 <3 次趋势回 null；
 *     不存在/不可见的 id 直接不在 signals 里出现（不编造、不泄露存在性）；
 *  4. 批量上限 200：超限 400，空 ids 400。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let bigCatFirst: string;
let bigCatLast: string;
let smallCatSite: string;
let noSignalSite: string;
let pendingId: string;

interface BatchSignal {
  pricing: { value: string; label: string; verifiedAt: number | null; basis: string } | null;
  categoryRank: { rank: number; total: number; percentile: number | null } | null;
  health: {
    ok: boolean | null;
    lastCheckedAt: number | null;
    checkedAgeMs: number | null;
    freshness: "fresh" | "stale" | "unchecked";
    checks: number;
    okRate: number | null;
    trend: "stable" | "flaky" | "down" | null;
  };
  popularity: {
    tier: string;
    bandLabel: string;
    dataDate: string;
    stale: boolean;
    basis: string;
  } | null;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-decision-batch-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  app = await buildServer(ctx);
  await app.ready();

  const mk = async (categoryId: string, title: string, sort: number, pricing?: string) => {
    const s = await ctx.repo.createSite({
      url: `https://${title.toLowerCase().replace(/\s+/g, "-")}.example.com`,
      title,
      description: `${title} 简介`,
      categoryId,
      tags: ["AI"],
      sort,
    });
    if (pricing) await ctx.repo.setSiteFacets(s.id, { pricing: [pricing] });
    return s.id;
  };

  // 大分类：12 站（分位可给）。sort 升序即名次序。
  const big = await ctx.repo.createCategory({ title: "AI 工具", slug: "ai-tools" });
  const bigIds: string[] = [];
  for (let i = 1; i <= 12; i++) {
    bigIds.push(await mk(big.id, `Tool ${String(i).padStart(2, "0")}`, i, i === 1 ? "freemium" : undefined));
  }
  bigCatFirst = bigIds[0];
  bigCatLast = bigIds[11];

  // 小分类：3 站（分位必须回 null）。
  const small = await ctx.repo.createCategory({ title: "小类", slug: "small-cat" });
  smallCatSite = await mk(small.id, "Small One", 1, "paid");
  await mk(small.id, "Small Two", 2);
  noSignalSite = await mk(small.id, "Small Three", 3);

  const pending = await ctx.repo.createSite({
    url: "https://pending-batch.example.com",
    title: "Pending Batch",
    categoryId: big.id,
    sort: 0,
  });
  pendingId = pending.id;
  await ctx.repo.updateSite(pendingId, { status: "pending" } as never);

  // bigCatFirst：10 次巡检 9 成功 → stable，okRate 0.9
  for (let i = 0; i < 10; i++) {
    await ctx.repo.updateSiteHealth(bigCatFirst, {
      httpStatus: i === 0 ? 503 : 200,
      ok: i !== 0,
      latencyMs: 100,
      redirectTo: null,
      error: i === 0 ? "boom" : null,
      markBroken: false,
    });
  }
  // smallCatSite：1 次巡检 → 趋势不足
  await ctx.repo.updateSiteHealth(smallCatSite, {
    httpStatus: 200,
    ok: true,
    latencyMs: 80,
    redirectTo: null,
    error: null,
    markBroken: false,
  });
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function batch(ids: string[]) {
  return app.inject({
    method: "POST",
    url: "/api/sites/decision-batch",
    payload: { ids },
  });
}

describe("POST /api/sites/decision-batch", () => {
  it("大分类：价格/名次/分位/趋势全部真实回填，分位口径 total>=10", async () => {
    const res = await batch([bigCatFirst, bigCatLast]);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { signals: Record<string, BatchSignal> };
    const first = body.signals[bigCatFirst];
    expect(first.pricing).toEqual({ value: "freemium", label: "免费增值", verifiedAt: null, basis: "site_facet" });
    expect(first.categoryRank).toEqual({ rank: 1, total: 12, percentile: 91.7 });
    expect(first.health.ok).toBe(true);
    expect(first.health.checks).toBe(10);
    expect(first.health.okRate).toBeCloseTo(0.9, 5);
    expect(first.health.trend).toBe("stable");
    expect(first.health.freshness).toBe("fresh");
    const last = body.signals[bigCatLast];
    expect(last.categoryRank).toEqual({ rank: 12, total: 12, percentile: 0 });
    expect(last.pricing).toBeNull();
  });

  it("小分类：分位回 null（小样本不给假精确），趋势不足回 null", async () => {
    const res = await batch([smallCatSite, noSignalSite]);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { signals: Record<string, BatchSignal> };
    expect(body.signals[smallCatSite].pricing).toEqual({ value: "paid", label: "商业付费", verifiedAt: null, basis: "site_facet" });
    expect(body.signals[smallCatSite].categoryRank).toEqual({ rank: 1, total: 3, percentile: null });
    expect(body.signals[smallCatSite].health.checks).toBe(1);
    expect(body.signals[smallCatSite].health.trend).toBeNull();
    const none = body.signals[noSignalSite];
    expect(none.pricing).toBeNull();
    expect(none.health.ok).toBeNull();
    expect(none.health.freshness).toBe("unchecked");
    expect(none.health.checkedAgeMs).toBeNull();
    expect(none.health.checks).toBe(0);
    expect(none.health.trend).toBeNull();
  });

  it("不存在的 id 不出现在 signals 里；pending 可见性与详情同口径", async () => {
    const res = await batch([bigCatFirst, "no-such-id", pendingId]);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { signals: Record<string, BatchSignal> };
    expect(body.signals["no-such-id"]).toBeUndefined();
    const detail = await app.inject({ method: "GET", url: `/api/sites/${pendingId}` });
    if (detail.statusCode === 200) {
      expect(body.signals[pendingId]).toBeDefined();
    } else {
      expect(body.signals[pendingId]).toBeUndefined();
    }
  });

  it("批量上限与空请求：超 200 回 400，空 ids 回 400", async () => {
    const over = await batch(Array.from({ length: 201 }, (_, i) => `id-${i}`));
    expect(over.statusCode).toBe(400);
    const empty = await batch([]);
    expect(empty.statusCode).toBe(400);
  });

  it("批量结果与单站 decision 口径一致（同站同值）", async () => {
    const single = await app.inject({ method: "GET", url: `/api/sites/${bigCatFirst}/decision` });
    expect(single.statusCode).toBe(200);
    const s = single.json() as BatchSignal & { favoritesCount: number };
    const res = await batch([bigCatFirst]);
    const b = (res.json() as { signals: Record<string, BatchSignal> }).signals[bigCatFirst];
    expect(b.pricing).toEqual(s.pricing);
    expect(b.categoryRank).toEqual(s.categoryRank);
    expect(b.health.ok).toBe(s.health.ok);
    expect(b.health.checks).toBe(s.health.checks);
    expect(b.health.okRate).toBeCloseTo(s.health.okRate ?? -1, 5);
    expect(b.health.trend).toBe(s.health.trend);
    expect(b.popularity).toEqual(s.popularity);
  });
});
