/**
 * 站点决策数据接口（GET /api/sites/:id/decision）硬约束测试（U-4/U-8）：
 *  1. 五件套与热度信号全部来自真实数据：价格=facets.pricing 受控词、
 *     名次=分类内与列表同序（sort ASC, trend_score DESC, id ASC）、
 *     收藏量=favorites 真实计数、巡检趋势=health_checks 真实历史；
 *  2. 无数据必须明说：价格未标注回 null（前端渲染「暂无价格信息」）、
 *     巡检历史不足 3 次趋势回 null（不造曲线）、收藏 0 就回 0；
 *  3. 可见性与详情同口径（findVisibleSite）：鉴权模式下 pending/不存在
 *     同回 404，不泄露存在性；lite 模式与详情一致放行。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { HEALTH_FRESHNESS_SLA_MS, healthFreshnessOf } from "../src/site-decision.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let catId: string;
let siteA: string;
let siteB: string;
let siteC: string;
let pendingId: string;

interface DecisionBody {
  pricing: { value: string; label: string; verifiedAt: number | null; basis: string } | null;
  categoryRank: { rank: number; total: number; percentile: number | null } | null;
  favoritesCount: number;
  health: {
    ok: boolean | null;
    httpStatus: number | null;
    latencyMs: number | null;
    lastCheckedAt: number | null;
    checkedAgeMs: number | null;
    freshness: "fresh" | "stale" | "unchecked";
    checks: number;
    okRate: number | null;
    trend: "stable" | "flaky" | "down" | null;
  };
  screenshotKey: string | null;
  visitCount: number;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-decision-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  app = await buildServer(ctx);
  await app.ready();

  const cat = await ctx.repo.createCategory({ title: "AI 写作", slug: "ai-writing" });
  catId = cat.id;
  const mk = async (title: string, sort: number, pricing?: string) => {
    const s = await ctx.repo.createSite({
      url: `https://${title.toLowerCase().replace(/\s+/g, "-")}.example.com`,
      title,
      description: `${title} 简介`,
      categoryId: catId,
      tags: ["写作", "AI"],
      sort,
    });
    if (pricing) {
      await ctx.repo.setSiteFacets(s.id, { pricing: [pricing] });
    }
    return s.id;
  };
  siteA = await mk("Alpha Writer", 1, "free");
  siteB = await mk("Beta Writer", 2, "unknown");
  siteC = await mk("Gamma Writer", 3);
  const pending = await ctx.repo.createSite({
    url: "https://pending.example.com",
    title: "Pending Writer",
    categoryId: catId,
    sort: 0,
  });
  pendingId = pending.id;
  await ctx.repo.updateSite(pendingId, { status: "pending" } as never);

  // A：2 条真实收藏 + 5 次巡检（4 成功 1 失败，markBroken=false 保持 active）
  for (const uid of ["user-1", "user-2"]) {
    await ctx.repo.addFavorite({ userId: uid, siteId: siteA });
  }
  const checksA: Array<[boolean, number]> = [
    [true, 120],
    [true, 140],
    [false, 0],
    [true, 110],
    [true, 130],
  ];
  for (const [ok, latency] of checksA) {
    await ctx.repo.updateSiteHealth(siteA, {
      httpStatus: ok ? 200 : 503,
      ok,
      latencyMs: latency,
      redirectTo: null,
      error: ok ? null : "boom",
      markBroken: false,
    });
  }
  for (let i = 0; i < 42; i++) await ctx.repo.bumpVisit(siteA);
  // B：只有 1 次巡检（趋势不足）
  await ctx.repo.updateSiteHealth(siteB, {
    httpStatus: 200,
    ok: true,
    latencyMs: 90,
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

describe("GET /api/sites/:id/decision", () => {
  it("有数据站：价格/名次/收藏/趋势全部真实回填", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${siteA}/decision` });
    expect(res.statusCode).toBe(200);
    const body = res.json() as DecisionBody;
    expect(body.pricing).toEqual({ value: "free", label: "完全免费", verifiedAt: null, basis: "site_facet" });
    expect(body.categoryRank).toEqual({ rank: 1, total: 3, percentile: null });
    expect(body.favoritesCount).toBe(2);
    expect(body.health.ok).toBe(true);
    expect(body.health.httpStatus).toBe(200);
    expect(body.health.checks).toBe(5);
    expect(body.health.okRate).toBeCloseTo(0.8, 5);
    expect(body.health.trend).toBe("flaky");
    expect(body.health.freshness).toBe("fresh");
    expect(body.health.checkedAgeMs).not.toBeNull();
    expect(body.health.checkedAgeMs as number).toBeGreaterThanOrEqual(0);
    expect(body.visitCount).toBe(42);
    expect(body.screenshotKey).toBeNull();
  });

  it("价格未标注 + 巡检历史不足：明说口径（null），不编造", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${siteB}/decision` });
    expect(res.statusCode).toBe(200);
    const body = res.json() as DecisionBody;
    expect(body.pricing).toBeNull();
    expect(body.categoryRank?.rank).toBe(2);
    expect(body.favoritesCount).toBe(0);
    expect(body.health.checks).toBe(1);
    expect(body.health.trend).toBeNull();
    expect(body.health.okRate).toBeNull();
  });

  it("无任何信号的站：名次真实、其余全明说", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${siteC}/decision` });
    expect(res.statusCode).toBe(200);
    const body = res.json() as DecisionBody;
    expect(body.pricing).toBeNull();
    expect(body.categoryRank).toEqual({ rank: 3, total: 3, percentile: null });
    expect(body.favoritesCount).toBe(0);
    expect(body.health.ok).toBeNull();
    expect(body.health.freshness).toBe("unchecked");
    expect(body.health.checkedAgeMs).toBeNull();
    expect(body.health.checks).toBe(0);
    expect(body.health.trend).toBeNull();
    expect(body.visitCount).toBe(0);
  });

  it("pending 可见性与详情同口径，不存在 404", async () => {
    // lite 模式（authRequired=false）下 canSeeUnpublishedSites 为真，
    // 详情与决策端点同口径放行；生产鉴权模式下两者同回 404。
    // 这里断言的是「同口径」本身，而不是某个模式的写死状态码。
    const detail = await app.inject({ method: "GET", url: `/api/sites/${pendingId}` });
    const p = await app.inject({ method: "GET", url: `/api/sites/${pendingId}/decision` });
    expect(p.statusCode).toBe(detail.statusCode);
    const n = await app.inject({ method: "GET", url: "/api/sites/no-such-id/decision" });
    expect(n.statusCode).toBe(404);
  });
});

describe("healthFreshnessOf 新鲜度分级", () => {
  const now = 1_800_000_000_000;
  it("未巡检=unchecked，SLA 内=fresh，超期=stale，未来时间戳不报负龄", () => {
    expect(healthFreshnessOf(null, now)).toEqual({ freshness: "unchecked", checkedAgeMs: null });
    expect(healthFreshnessOf(now, now)).toEqual({ freshness: "fresh", checkedAgeMs: 0 });
    expect(healthFreshnessOf(now - HEALTH_FRESHNESS_SLA_MS, now).freshness).toBe("fresh");
    expect(healthFreshnessOf(now - HEALTH_FRESHNESS_SLA_MS - 1, now).freshness).toBe("stale");
    expect(healthFreshnessOf(now + 60_000, now)).toEqual({ freshness: "fresh", checkedAgeMs: 0 });
  });
});

describe("toolFactsOf 核验事实接线（战略轮次8）", () => {
  it("种子工具按 host 命中：逐字段信封透传，pending 值恒 null", async () => {
    const { toolFactsOf } = await import("../src/site-decision.ts");
    const facts = toolFactsOf({ url: "https://www.opus.pro/tools/ai-subtitle-maker" }, new Date("2026-12-16T12:00:00Z"));
    expect(facts).not.toBeNull();
    expect(facts!.level).toBe("basic");
    const byField = new Map(facts!.fields.map((f) => [f.field, f]));
    expect(byField.get("startingPrice")!.status).toBe("verified");
    expect(byField.get("startingPrice")!.verifiedAt).toBe("2026-12-16");
    expect(byField.get("startingPrice")!.sourceUrl).toContain("opus.pro");
    expect(byField.get("startingPrice")!.stale).toBe(false);
    // 地区可用官网未点名：pending 且不填值，不推断直连
    expect(byField.get("cnAvailability")!.status).toBe("pending");
    expect(byField.get("cnAvailability")!.value).toBeNull();
  });

  it("未命中种子回 null，不冒充已核验；超 TTL 标 stale", async () => {
    const { toolFactsOf } = await import("../src/site-decision.ts");
    expect(toolFactsOf({ url: "https://unknown-tool.example.com" })).toBeNull();
    expect(toolFactsOf({ url: "not a url" })).toBeNull();
    const stale = toolFactsOf({ url: "https://veed.io/pricing" }, new Date("2027-03-01T00:00:00Z"));
    const price = stale!.fields.find((f) => f.field === "startingPrice")!;
    expect(price.status).toBe("verified");
    expect(price.stale).toBe(true);
  });
});

describe("popularityBandOf 全网知名度分档（战略轮次14）", () => {
  it("只报档位与数据日期，不报精确分；超 60 天标 stale", async () => {
    const { popularityBandOf } = await import("../src/site-decision.ts");
    const fresh = popularityBandOf("T3_top10k", "2026-12-03T03:42:44+08:00", new Date("2026-12-16T12:00:00Z"));
    expect(fresh).toEqual({
      tier: "T3_top10k",
      bandLabel: "全球网站排名 Top 1万 档",
      dataDate: "2026-12-03",
      stale: false,
      basis: "public_rank_composite",
    });
    const stale = popularityBandOf("T0_no_evidence", "2026-12-03T03:42:44+08:00", new Date("2027-03-01T00:00:00Z"));
    expect(stale!.bandLabel).toBe("暂无公开排名证据");
    expect(stale!.stale).toBe(true);
  });

  it("未知 tier 或非法日期回 null，不编造档位", async () => {
    const { popularityBandOf } = await import("../src/site-decision.ts");
    expect(popularityBandOf("T9_unknown", "2026-12-03T00:00:00Z")).toBeNull();
    expect(popularityBandOf("T1_top100", "not-a-date")).toBeNull();
  });
});
