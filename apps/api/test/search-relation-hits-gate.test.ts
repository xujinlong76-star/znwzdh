/**
 * C 旁路 relationHits 平替门槛守卫（321 §3.1 C / §3.4 C 列 + 364 C 单，2026-12-24 第401线）。
 *
 * GET /api/search 的 relationHits 此前直透传 findRelationsByQuery(q, 3)：
 * store 只挡来源站软删/enabled，不查 status/health，被推荐的 sourceSite
 * broken 或巡检 dead 档照样被当「对标平替」推荐。本守卫钉住与 A 级
 * relations 同一 core 单源门槛（@navhub/core alternative-gate），判
 * sourceSite（被推荐者）而非 target：
 * - sourceSite broken/dead 一律不返回（非 alternative 行同判——被推荐的
 *   仍是 sourceSite），路由层超取 12 条过滤后 slice(0,3) 补足召回；
 * - bot-blocked 永不进 dead 档：BOT_BLOCKED+5xx+连续>=2 保留 suspect-bot、
 *   usableClaim=false；判定须在 publicSearchSite 剥 health.error 之前用
 *   原始 sourceSite（剥后 503+连续2 会误判 dead 误杀）；
 * - usableClaim 仅 active + fresh(0<=age<=7天) + 巡检 ok；pending/archived/
 *   未来戳/stale/unchecked/单次失败保留 usableClaim=false 不剔；
 * - 保留 alternative 行标 tier="A"、claimLabel="对标平替"，非 alternative
 *   不标 A；每行 healthGate 判 sourceSite；
 * - 软删/enabled 来源站由 store 挡（回归断言）；空 relationHits 字段省略、
 *   U-85 单拉丁字母护栏不变。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, enabled: false },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

const DAY = 24 * 60 * 60 * 1000;

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
const ids: Record<string, string> = {};

async function health(id: string, httpStatus: number, ok: boolean, error: string | null = null) {
  await ctx.repo.updateSiteHealth(id, {
    httpStatus,
    ok,
    latencyMs: 120,
    redirectTo: null,
    error,
    markBroken: false,
    currentStatus: "active",
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-search-relationhits-gate-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "api.db") }));
  app = await buildServer(ctx);
  await app.ready();

  const categoryId = await ctx.repo.ensureUncategorized();
  const mk = async (slug: string, title: string) => {
    const s = await ctx.repo.createSite({
      url: `https://${slug}.example.com`,
      title,
      description: `${title} 描述`,
      categoryId,
      tags: ["工具"],
    } as never);
    ids[slug] = s.id;
    return s;
  };
  // 每个来源站挂一条指向带唯一查询词 target 的关系行；搜该词即召回该来源站。
  const rel = async (
    slug: string,
    token: string,
    relationType: "alternative" | "related" = "alternative",
    confidence = 1,
  ) => {
    await ctx.repo.setSiteRelations(ids[slug]!, [
      {
        targetTitle: `${token} 对标目标`,
        targetUrl: `https://${token.toLowerCase()}-target.example.org`,
        relationType,
        confidence,
      },
    ]);
  };

  // GateAlpha：broken / dead / bot5xx / fresh + 非 alternative 的 broken 来源
  await mk("rhbroken", "已标记失效来源站");
  await mk("rhdead", "巡检已失效来源站");
  await mk("rhbot5xx", "反爬5xx来源站");
  await mk("rhfresh", "新鲜可用来源站");
  await mk("rhbrokenrelated", "非平替失效来源站");
  await ctx.repo.updateSite(ids.rhbroken!, { status: "broken" });
  await health(ids.rhdead!, 404, false);
  await health(ids.rhdead!, 404, false);
  await health(ids.rhbot5xx!, 503, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await health(ids.rhbot5xx!, 503, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await ctx.repo.run("UPDATE sites SET consecutive_failures = 2 WHERE id = ?", [ids.rhbot5xx]);
  await health(ids.rhfresh!, 200, true);
  await ctx.repo.updateSite(ids.rhbrokenrelated!, { status: "broken" });
  await rel("rhbroken", "GateAlpha");
  await rel("rhdead", "GateAlpha");
  await rel("rhbot5xx", "GateAlpha");
  await rel("rhfresh", "GateAlpha");
  await rel("rhbrokenrelated", "GateAlpha", "related");

  // GateBeta：pending / archived / 未来戳（fresh+ok 也不冒充可用）
  await mk("rhpending", "待审来源站");
  await mk("rharchived", "已归档来源站");
  await mk("rhfuture", "未来时间戳来源站");
  await health(ids.rhpending!, 200, true);
  await ctx.repo.updateSite(ids.rhpending!, { status: "pending" });
  await health(ids.rharchived!, 200, true);
  await ctx.repo.updateSite(ids.rharchived!, { status: "archived" });
  await health(ids.rhfuture!, 200, true);
  await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() + DAY, ids.rhfuture]);
  await rel("rhpending", "GateBeta");
  await rel("rharchived", "GateBeta");
  await rel("rhfuture", "GateBeta");

  // GateGamma：stale / unchecked / 单次失败
  await mk("rhstale", "过期巡检来源站");
  await mk("rhunchecked", "未巡检来源站");
  await mk("rhsingle", "单次404来源站");
  await health(ids.rhstale!, 200, true);
  await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() - 8 * DAY, ids.rhstale]);
  await health(ids.rhsingle!, 404, false);
  await rel("rhstale", "GateGamma");
  await rel("rhunchecked", "GateGamma");
  await rel("rhsingle", "GateGamma");

  // GateDelta：前 3 全 dead（confidence 更高排前），超取须补足 3 条 fresh
  for (const n of [1, 2, 3]) {
    await mk(`rhdelta-dead${n}`, `超取失效来源站${n}`);
    await health(ids[`rhdelta-dead${n}`]!, 404, false);
    await health(ids[`rhdelta-dead${n}`]!, 404, false);
    await rel(`rhdelta-dead${n}`, "GateDelta", "alternative", 1 - n / 100);
  }
  for (const n of [1, 2, 3]) {
    await mk(`rhdelta-fresh${n}`, `超取新鲜来源站${n}`);
    await health(ids[`rhdelta-fresh${n}`]!, 200, true);
    await rel(`rhdelta-fresh${n}`, "GateDelta", "alternative", 0.5 - n / 100);
  }

  // GateEpsilon：非 alternative fresh 不标 A；软删来源站 store 已挡
  await mk("rhrelatedfresh", "非平替新鲜来源站");
  await mk("rhdeleted", "已软删来源站");
  await health(ids.rhrelatedfresh!, 200, true);
  await health(ids.rhdeleted!, 200, true);
  await rel("rhrelatedfresh", "GateEpsilon", "related");
  await rel("rhdeleted", "GateEpsilon");
  await ctx.repo.deleteSite(ids.rhdeleted!);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

type Hit = {
  relationType: string;
  sourceSiteId?: string;
  tier?: string;
  claimLabel?: string;
  healthGate?: { state: string; usableClaim: boolean; lastCheckedAt: number | null };
  sourceSite?: { id: string; health?: { error?: string } } | null;
};

async function searchHits(q: string): Promise<{ body: Record<string, unknown>; hits: Hit[] }> {
  const res = await app.inject({ method: "GET", url: `/api/search?q=${encodeURIComponent(q)}` });
  expect(res.statusCode).toBe(200);
  const body = res.json() as Record<string, unknown>;
  return { body, hits: (body.relationHits as Hit[] | undefined) ?? [] };
}

const sourceIds = (hits: Hit[]) => hits.map((h) => h.sourceSiteId);

describe("C 旁路 relationHits 门槛（321 §3.4 C 列）", () => {
  it("sourceSite broken/dead 不返回（含非 alternative 行），bot/fresh 保留", async () => {
    const { hits } = await searchHits("gatealpha");
    expect(sourceIds(hits)).not.toContain(ids.rhbroken);
    expect(sourceIds(hits)).not.toContain(ids.rhdead);
    expect(sourceIds(hits)).not.toContain(ids.rhbrokenrelated);
    expect(sourceIds(hits)).toContain(ids.rhbot5xx);
    expect(sourceIds(hits)).toContain(ids.rhfresh);
    expect(hits).toHaveLength(2);
  });

  it("bot 剥 error 前判定：suspect-bot 保留标注、usable=false，响应不带 health.error", async () => {
    const { hits } = await searchHits("gatealpha");
    const bot = hits.find((h) => h.sourceSiteId === ids.rhbot5xx)!;
    expect(bot.tier).toBe("A");
    expect(bot.claimLabel).toBe("对标平替");
    expect(bot.healthGate?.state).toBe("suspect-bot");
    expect(bot.healthGate?.usableClaim).toBe(false);
    expect(bot.sourceSite?.health?.error).toBeUndefined();
  });

  it("fresh+ok active：tier=A、healthGate fresh-accessible、usable=true", async () => {
    const { hits } = await searchHits("gatealpha");
    const fresh = hits.find((h) => h.sourceSiteId === ids.rhfresh)!;
    expect(fresh.tier).toBe("A");
    expect(fresh.claimLabel).toBe("对标平替");
    expect(fresh.healthGate?.state).toBe("fresh-accessible");
    expect(fresh.healthGate?.usableClaim).toBe(true);
    expect(typeof fresh.healthGate?.lastCheckedAt).toBe("number");
  });

  it("pending/archived/未来戳保留 usable=false 不剔", async () => {
    const { hits } = await searchHits("gatebeta");
    expect(sourceIds(hits).sort()).toEqual([ids.rharchived, ids.rhfuture, ids.rhpending].sort());
    for (const h of hits) {
      expect(h.tier).toBe("A");
      expect(h.healthGate?.usableClaim).toBe(false);
      expect(h.healthGate?.state).not.toBe("fresh-accessible");
    }
  });

  it("stale/unchecked/单次失败保留 usable=false 不剔", async () => {
    const { hits } = await searchHits("gategamma");
    const bySource = new Map(hits.map((h) => [h.sourceSiteId, h]));
    expect(bySource.get(ids.rhstale)?.healthGate?.state).toBe("stale");
    expect(bySource.get(ids.rhunchecked)?.healthGate?.state).toBe("unchecked");
    expect(bySource.get(ids.rhunchecked)?.healthGate?.lastCheckedAt).toBeNull();
    expect(bySource.get(ids.rhsingle)?.healthGate?.state).toBe("suspect");
    for (const h of hits) expect(h.healthGate?.usableClaim).toBe(false);
    expect(hits).toHaveLength(3);
  });

  it("前 3 全 dead 时超取补足 3 条 fresh，召回不缩水", async () => {
    const { hits } = await searchHits("gatedelta");
    expect(hits).toHaveLength(3);
    expect(sourceIds(hits).sort()).toEqual(
      [ids["rhdelta-fresh1"], ids["rhdelta-fresh2"], ids["rhdelta-fresh3"]].sort(),
    );
    for (const h of hits) expect(h.healthGate?.usableClaim).toBe(true);
  });

  it("非 alternative 不标 A 但带 healthGate；软删来源站 store 已挡", async () => {
    const { hits } = await searchHits("gateepsilon");
    expect(sourceIds(hits)).not.toContain(ids.rhdeleted);
    const related = hits.find((h) => h.sourceSiteId === ids.rhrelatedfresh)!;
    expect(related.relationType).toBe("related");
    expect(related.tier).toBeUndefined();
    expect(related.claimLabel).toBeUndefined();
    expect(related.healthGate?.state).toBe("fresh-accessible");
    expect(related.healthGate?.usableClaim).toBe(true);
  });

  it("无命中时 relationHits 字段省略；U-85 单拉丁字母不变", async () => {
    const { body } = await searchHits("gatezeta-nomatch");
    expect(body.relationHits).toBeUndefined();
    const single = await searchHits("e");
    expect(single.body.relationHits).toBeUndefined();
  });
});
