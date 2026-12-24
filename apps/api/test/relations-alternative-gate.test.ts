/**
 * A 级 relations 平替目标门槛守卫（149 规格 §5/§7 守卫 2，2026-12-24 第273线）。
 *
 * 167/240 已给 B 向量兜底与 C 启发式兜底（/api/rank/alternatives）加门槛，
 * 但 A 级策展平替（relations relationType=alternative，详情页「对标平替」
 * 主出口 GET /api/sites/:id/relations）此前不查目标存活：broken 或巡检
 * dead 档（连续失败>=2 + 404/410/451/5xx、status 仍 active）的目标照样
 * 被推荐为对标平替。本守卫钉住 A 路径与 B/C 同步同一门槛（共享谓词）：
 * - alternative 目标 broken/dead 一律剔除（outgoing/all/incoming 按各自
 *   行的 target 判定，反向推导行以推导后的 target 判定，图谱边同步）；
 * - bot-blocked 永不进 dead 档：suspect-bot 保留但 usableClaim=false；
 * - usableClaim 仅 status=active + fresh(0<=age<=7天) + 巡检 ok；
 *   stale/未巡检/单次疑似/pending/未来时间戳/外部未知目标保留但不冒充可用；
 * - 保留的 alternative 行标 tier="A"、claimLabel="对标平替"；非 alternative
 *   关系不是平替宣称，不剔除、不标 A（B/C 不冒充 A 的镜像面）；
 * - carryoverUsable 仅当 all 中至少一条保留 alternative usableClaim。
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
const urls: Record<string, string> = {};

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
  dir = mkdtempSync(join(tmpdir(), "navhub-relations-gate-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "api.db") }));
  app = await buildServer(ctx);
  await app.ready();

  const categoryId = await ctx.repo.ensureUncategorized();
  const mk = async (slug: string, title: string, extra: Record<string, unknown> = {}) => {
    const s = await ctx.repo.createSite({
      url: `https://${slug}.example.com`,
      title,
      description: `${title} 描述`,
      categoryId,
      tags: ["工具"],
      ...extra,
    } as never);
    ids[slug] = s.id;
    urls[slug] = s.url;
    return s;
  };

  // ext- 源站须在目标站建站之前创建：写入时 targetUrl 解析不到站内目标，
  // 关系行 target_site_id 为 NULL，图谱生成 ext- 节点（321 §4 旁路形态）。
  // 目标站随后建站不会回填该行，图谱须按节点 url 解析判定。
  // 夹具目标用 d/f/b/x/z 五个首字母（历史绕开旧截断 base64 ext- id
  // 同首字母碰撞；363 已改完整 url 哈希，首字母互异不再必需，保留夹具）。
  await mk("relextsource", "图谱ext源站", {
    relations: [
      { targetTitle: "巡检已失效对标平替", targetUrl: "https://d-extdead.example.com", relationType: "alternative" },
      { targetTitle: "新鲜可用对标平替", targetUrl: "https://f-extfresh.example.com", relationType: "alternative" },
      { targetTitle: "疑似反爬对标平替", targetUrl: "https://b-extbot.example.com", relationType: "alternative" },
      { targetTitle: "已软删对标平替", targetUrl: "https://x-extdeleted.example.com", relationType: "alternative" },
      { targetTitle: "站外未知平替", targetUrl: "https://z-ext-external.example.org", relationType: "alternative" },
    ],
  });
  await mk("relsource", "平替源站");
  await mk("relfresh", "新鲜可用对标平替");
  await mk("reldead404", "巡检已失效对标平替");
  await mk("reldead5xx", "连续5xx对标平替");
  await mk("relbroken", "已标记失效对标平替");
  await mk("relbot", "疑似反爬对标平替");
  await mk("relbot5xx", "反爬5xx对标平替");
  await mk("relstale", "过期巡检对标平替");
  await mk("relunchecked", "未巡检对标平替");
  await mk("relsuspect", "单次404对标平替");
  await mk("relpendingfresh", "待审新鲜对标平替");
  await mk("relfuturefresh", "未来时间戳对标平替");
  await mk("relinvdead", "反向指向源站的失效站");
  await mk("relinvfresh", "反向指向源站的新鲜站");
  await mk("relbotonly", "只有反爬与过期平替的源站");
  await mk("reldeleted", "已软删对标平替");
  await mk("d-extdead", "ext巡检已失效对标平替");
  await mk("f-extfresh", "ext新鲜可用对标平替");
  await mk("b-extbot", "ext疑似反爬对标平替");
  await mk("x-extdeleted", "ext已软删对标平替");
  // metadata 兜底源站：关系表无行、site.relations 里挂一条无 targetSiteId
  // 的 alternative，targetUrl 精确命中巡检 dead 站——兜底路同样须剔除。
  await mk("relmetasource", "元数据兜底源站", {
    relations: [
      {
        targetTitle: "巡检已失效对标平替",
        targetUrl: "https://reldead404.example.com",
        relationType: "alternative",
      },
      {
        targetTitle: "新鲜可用对标平替",
        targetUrl: "https://relfresh.example.com",
        relationType: "alternative",
      },
      {
        targetTitle: "疑似反爬对标平替",
        targetUrl: "https://relbot.example.com",
        relationType: "alternative",
      },
      {
        targetTitle: "已软删对标平替",
        targetUrl: "https://reldeleted.example.com",
        relationType: "alternative",
      },
      {
        targetTitle: "站外未知平替",
        targetUrl: "https://rel-meta-external.example.org",
        relationType: "alternative",
      },
    ],
  });

  await health(ids.relfresh!, 200, true);
  await health(ids.reldead404!, 404, false);
  await health(ids.reldead404!, 404, false);
  await health(ids.reldead5xx!, 503, false);
  await health(ids.reldead5xx!, 503, false);
  await ctx.repo.updateSite(ids.relbroken!, { status: "broken" });
  await health(ids.relbot!, 403, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  // BOT_BLOCKED + 5xx + 连续>=2 存量形态（updateSiteHealth 对 bot 清零计数）
  await health(ids.relbot5xx!, 503, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await health(ids.relbot5xx!, 503, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await ctx.repo.run("UPDATE sites SET consecutive_failures = 2 WHERE id = ?", [ids.relbot5xx]);
  await health(ids.relstale!, 200, true);
  await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() - 8 * DAY, ids.relstale]);
  await health(ids.relsuspect!, 404, false);
  await health(ids.relpendingfresh!, 200, true);
  await ctx.repo.updateSite(ids.relpendingfresh!, { status: "pending" });
  await health(ids.relfuturefresh!, 200, true);
  await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() + DAY, ids.relfuturefresh]);
  await health(ids.relinvdead!, 404, false);
  await health(ids.relinvdead!, 404, false);
  await health(ids.relinvfresh!, 200, true);
  await health(ids["d-extdead"]!, 404, false);
  await health(ids["d-extdead"]!, 404, false);
  await health(ids["f-extfresh"]!, 200, true);
  await health(ids["b-extbot"]!, 403, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  // relunchecked / relsource / relbotonly：不写巡检记录

  const alt = (slug: string, title: string) => ({
    targetSiteId: ids[slug]!,
    targetTitle: title,
    targetUrl: urls[slug]!,
    relationType: "alternative" as const,
  });

  await ctx.repo.setSiteRelations(ids.relsource!, [
    alt("relfresh", "新鲜可用对标平替"),
    alt("reldead404", "巡检已失效对标平替"),
    alt("reldead5xx", "连续5xx对标平替"),
    alt("relbroken", "已标记失效对标平替"),
    alt("relbot", "疑似反爬对标平替"),
    alt("relbot5xx", "反爬5xx对标平替"),
    alt("relstale", "过期巡检对标平替"),
    alt("relunchecked", "未巡检对标平替"),
    alt("relsuspect", "单次404对标平替"),
    alt("relpendingfresh", "待审新鲜对标平替"),
    alt("relfuturefresh", "未来时间戳对标平替"),
    alt("reldeleted", "已软删对标平替"),
    {
      targetTitle: "站外未知平替",
      targetUrl: "https://rel-external-unknown.example.org",
      relationType: "alternative" as const,
    },
    // 非 alternative 关系不是平替宣称：指向 dead/broken 也不剔、不标 A
    {
      targetSiteId: ids.reldead404!,
      targetTitle: "巡检已失效对标平替",
      targetUrl: urls.reldead404!,
      relationType: "related" as const,
    },
    {
      targetSiteId: ids.relbroken!,
      targetTitle: "已标记失效对标平替",
      targetUrl: urls.relbroken!,
      relationType: "complementary" as const,
    },
  ]);

  // 反向边：失效站/新鲜站各自把源站标为 alternative（对称推导进 all）
  await ctx.repo.setSiteRelations(ids.relinvdead!, [alt("relsource", "平替源站")]);
  await ctx.repo.setSiteRelations(ids.relinvfresh!, [alt("relsource", "平替源站")]);

  // 软删目标：关系行还在、目标站已进回收站，不得再作对标平替推荐
  await ctx.repo.deleteSite(ids.reldeleted!);
  await ctx.repo.deleteSite(ids["x-extdeleted"]!);

  // 只有 bot + stale 平替的源站：carryoverUsable 必须为 false
  await ctx.repo.setSiteRelations(ids.relbotonly!, [
    alt("relbot", "疑似反爬对标平替"),
    alt("relstale", "过期巡检对标平替"),
  ]);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

type Row = {
  relationType: string;
  targetSiteId?: string | null;
  targetUrl: string;
  tier?: string;
  claimLabel?: string;
  healthGate?: { state: string; usableClaim: boolean; lastCheckedAt: number | null };
};

const altTargetIds = (rows: Row[]) =>
  rows.filter((r) => r.relationType === "alternative").map((r) => r.targetSiteId);

describe("A 级 relations 平替门槛（149 §5）", () => {
  it("outgoing/all：broken 与巡检 dead 档 alternative 目标一律剔除，单次疑似不误剔", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${ids.relsource}/relations` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    for (const rows of [body.outgoing, body.all] as Row[][]) {
      const targets = altTargetIds(rows);
      expect(targets).not.toContain(ids.relbroken);
      expect(targets).not.toContain(ids.reldead404);
      expect(targets).not.toContain(ids.reldead5xx);
      expect(targets).not.toContain(ids.reldeleted);
      expect(targets).toContain(ids.relfresh);
      expect(targets).toContain(ids.relsuspect);
    }
    expect(body.total).toBe(body.all.length);
  });

  it("保留的 alternative 标 tier=A/对标平替，usableClaim 仅 active+fresh+ok", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${ids.relsource}/relations` });
    const body = res.json();
    const byTarget = new Map(
      (body.all as Row[]).filter((r) => r.relationType === "alternative").map((r) => [r.targetSiteId, r]),
    );
    for (const row of byTarget.values()) {
      expect(row.tier).toBe("A");
      expect(row.claimLabel).toBe("对标平替");
    }
    expect(byTarget.get(ids.relfresh!)?.healthGate).toMatchObject({ state: "fresh-accessible", usableClaim: true });
    expect(byTarget.get(ids.relstale!)?.healthGate).toMatchObject({ state: "stale", usableClaim: false });
    expect(byTarget.get(ids.relunchecked!)?.healthGate).toMatchObject({ state: "unchecked", usableClaim: false });
    expect(byTarget.get(ids.relsuspect!)?.healthGate).toMatchObject({ state: "suspect", usableClaim: false });
    expect(byTarget.get(ids.relpendingfresh!)?.healthGate?.usableClaim).toBe(false);
    expect(byTarget.get(ids.relpendingfresh!)?.healthGate?.state).not.toBe("fresh-accessible");
    expect(byTarget.get(ids.relfuturefresh!)?.healthGate?.usableClaim).toBe(false);
    expect(byTarget.get(ids.relfuturefresh!)?.healthGate?.state).not.toBe("fresh-accessible");
    expect(body.carryoverUsable).toBe(true);
  });

  it("bot-blocked 永不进 dead：403 与 BOT_BLOCKED+5xx+连续>=2 均保留 suspect-bot", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${ids.relsource}/relations` });
    const body = res.json();
    const byTarget = new Map(
      (body.all as Row[]).filter((r) => r.relationType === "alternative").map((r) => [r.targetSiteId, r]),
    );
    expect(byTarget.get(ids.relbot!)?.healthGate).toMatchObject({ state: "suspect-bot", usableClaim: false });
    expect(byTarget.get(ids.relbot5xx!)?.healthGate).toMatchObject({ state: "suspect-bot", usableClaim: false });
  });

  it("站外未知 alternative 保留但 unchecked 不冒充可用；非 alternative 不剔不标 A", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${ids.relsource}/relations` });
    const body = res.json();
    const external = (body.all as Row[]).find((r) => r.targetUrl === "https://rel-external-unknown.example.org");
    expect(external?.tier).toBe("A");
    expect(external?.healthGate).toMatchObject({ state: "unchecked", usableClaim: false });
    const related = (body.all as Row[]).find((r) => r.relationType === "related");
    expect(related?.targetSiteId).toBe(ids.reldead404);
    expect(related?.tier).toBeUndefined();
    expect(related?.claimLabel).toBeUndefined();
    const complementary = (body.all as Row[]).find((r) => r.relationType === "complementary");
    expect(complementary?.targetSiteId).toBe(ids.relbroken);
    expect(complementary?.tier).toBeUndefined();
  });

  it("反向推导 alternative 同步门槛：失效反向站不进 all，新鲜反向站保留且可用", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${ids.relsource}/relations` });
    const body = res.json();
    const targets = altTargetIds(body.all as Row[]);
    expect(targets).not.toContain(ids.relinvdead);
    expect(targets).toContain(ids.relinvfresh);
    const invFresh = (body.all as Row[]).find(
      (r) => r.relationType === "alternative" && r.targetSiteId === ids.relinvfresh,
    );
    expect(invFresh?.healthGate).toMatchObject({ state: "fresh-accessible", usableClaim: true });
  });

  it("只有 bot/stale 平替时 carryoverUsable=false，不冒充仍可正常使用", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${ids.relbotonly}/relations` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(altTargetIds(body.all as Row[])).toContain(ids.relbot);
    expect(body.carryoverUsable).toBe(false);
    for (const row of (body.all as Row[]).filter((r) => r.relationType === "alternative")) {
      expect(row.healthGate?.usableClaim).toBe(false);
    }
  });

  it("metadata 兜底 alternative 按 targetUrl 解析目标站，dead 剔除、fresh 保留", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${ids.relmetasource}/relations` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const altUrls = (body.all as Row[]).filter((r) => r.relationType === "alternative").map((r) => r.targetUrl);
    expect(altUrls).not.toContain("https://reldead404.example.com");
    expect(altUrls).toContain("https://relfresh.example.com");
  });

  it("图谱 alternative 边同步门槛：dead/broken 边与孤儿节点剔除，bot 与非 alternative 保留", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${ids.relsource}/graph?maxNeighbors=50` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const altEdgeTargets = (body.edges as Array<{ target: string; relationType: string }>)
      .filter((e) => e.relationType === "alternative")
      .map((e) => e.target);
    expect(altEdgeTargets).not.toContain(ids.reldead404);
    expect(altEdgeTargets).not.toContain(ids.reldead5xx);
    expect(altEdgeTargets).not.toContain(ids.relbroken);
    expect(altEdgeTargets).not.toContain(ids.relinvdead);
    expect(altEdgeTargets).toContain(ids.relfresh);
    expect(altEdgeTargets).toContain(ids.relbot);
    expect(altEdgeTargets).toContain(ids.relbot5xx);
    const nodeIds = (body.nodes as Array<{ id: string }>).map((n) => n.id);
    expect(nodeIds).not.toContain(ids.reldead5xx);
    expect(nodeIds).toContain(ids.relbot);
    // related 边指向 dead 站不是平替宣称，图谱保留
    expect(
      (body.edges as Array<{ target: string; relationType: string }>).some(
        (e) => e.relationType === "related" && e.target === ids.reldead404,
      ),
    ).toBe(true);
  });

  it("图谱 ext- alternative 边按节点 url 解析与 GET 同口径：dead 剔除、fresh 可用、bot 保留、软删/站外解析不到保留 unchecked", async () => {
    // 同一无 id 行 GET 口径先钉住，图谱断言与之逐项一致
    const getRes = await app.inject({ method: "GET", url: `/api/sites/${ids.relextsource}/relations` });
    const getAltUrls = (getRes.json().all as Row[])
      .filter((r) => r.relationType === "alternative")
      .map((r) => r.targetUrl);
    expect(getAltUrls).not.toContain("https://d-extdead.example.com");
    expect(getAltUrls).toContain("https://f-extfresh.example.com");
    expect(getAltUrls).toContain("https://x-extdeleted.example.com");
    const res = await app.inject({ method: "GET", url: `/api/sites/${ids.relextsource}/graph?maxNeighbors=50` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    type Node = { id: string; url?: string };
    type Edge = {
      target: string;
      relationType: string;
      tier?: string;
      claimLabel?: string;
      healthGate?: { state: string; usableClaim: boolean; lastCheckedAt: number | null };
    };
    const nodeById = new Map((body.nodes as Node[]).map((n) => [n.id, n]));
    const altEdges = (body.edges as Edge[]).filter((e) => e.relationType === "alternative");
    // 夹具确为 ext- 边（target_site_id 未回填），不是 id 边冒充覆盖
    for (const e of altEdges) expect(e.target.startsWith("ext-")).toBe(true);
    const edgeByUrl = new Map(altEdges.map((e) => [nodeById.get(e.target)?.url, e]));
    // dead URL 的 ext- 边与节点 absent（与 GET 剔除同口径）
    expect(edgeByUrl.has("https://d-extdead.example.com")).toBe(false);
    expect((body.nodes as Node[]).map((n) => n.url)).not.toContain("https://d-extdead.example.com");
    // fresh URL 边不再 unchecked：fresh-accessible 且 usableClaim=true
    expect(edgeByUrl.get("https://f-extfresh.example.com")?.healthGate).toMatchObject({
      state: "fresh-accessible",
      usableClaim: true,
    });
    expect(edgeByUrl.get("https://f-extfresh.example.com")?.tier).toBe("A");
    // bot URL 边保留 suspect-bot、usableClaim=false
    expect(edgeByUrl.get("https://b-extbot.example.com")?.healthGate).toMatchObject({
      state: "suspect-bot",
      usableClaim: false,
    });
    // 软删目标 findSiteByUrl 解析不到、站外未知同样解析不到：与 GET 无 id 行
    // 同口径保留 unchecked，不另造「软删剔除」
    expect(edgeByUrl.get("https://x-extdeleted.example.com")?.healthGate).toMatchObject({
      state: "unchecked",
      usableClaim: false,
    });
    expect(edgeByUrl.get("https://z-ext-external.example.org")?.healthGate).toMatchObject({
      state: "unchecked",
      usableClaim: false,
    });
  });
});

/**
 * 图谱 slice 超取补位守卫（369 B 方案，2026-12-24 第410线）。
 *
 * store 先 slice(0,maxNeighbors) 再由路由剔 dead/broken alternative 时，
 * 被剔边占位不补位：N=3 且前 3 全失效时图谱返回 0 条邻居。B 方案路由层
 * 超取 min(4N,200) 后剔再截回 N（store 零改动、语义不放宽）；窗口剔除率
 * <=75% 且有货时填满 N，>75% 残余缩水有界登记、不冒充精确修复。
 * 夹具新源站独立建、confidence 显式定序、ext host 首字母互异。
 */
describe("图谱 slice 超取补位（369 B 方案）", () => {
  type GraphEdge = {
    source: string;
    target: string;
    relationType: string;
    tier?: string;
    healthGate?: { state: string; usableClaim: boolean; lastCheckedAt: number | null };
  };
  type GraphNode = { id: string; url?: string };

  const mkSite = async (slug: string, title: string, extra: Record<string, unknown> = {}) => {
    const categoryId = await ctx.repo.ensureUncategorized();
    return ctx.repo.createSite({
      url: `https://${slug}.example.com`,
      title,
      description: `${title} 描述`,
      categoryId,
      tags: ["工具"],
      ...extra,
    } as never);
  };
  const altTo = (
    target: { id: string; url: string },
    title: string,
    confidence: number,
    relationType: "alternative" | "related" = "alternative",
  ) => ({
    targetSiteId: target.id,
    targetTitle: title,
    targetUrl: target.url,
    relationType,
    confidence,
  });
  const graphOf = async (sourceId: string, query = "") => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${sourceId}/graph${query}` });
    expect(res.statusCode).toBe(200);
    return res.json() as { centerSiteId: string; nodes: GraphNode[]; edges: GraphEdge[] };
  };

  it("① id 路补位：前 3 全失效时超取窗口内 fresh/bot/stale 补满 maxNeighbors=3", async () => {
    const source = await mkSite("gsidsource", "图谱补位id源站");
    const dead = await mkSite("gsiddead", "补位巡检失效站");
    const broken = await mkSite("gsidbroken", "补位已标记失效站");
    const deleted = await mkSite("gsiddeleted", "补位已软删站");
    const fresh = await mkSite("gsidfresh", "补位新鲜可用站");
    const bot = await mkSite("gsidbot", "补位疑似反爬站");
    const stale = await mkSite("gsidstale", "补位过期巡检站");
    await health(dead.id, 404, false);
    await health(dead.id, 404, false);
    await ctx.repo.updateSite(broken.id, { status: "broken" });
    await health(fresh.id, 200, true);
    await health(bot.id, 403, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
    await health(stale.id, 200, true);
    await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() - 8 * DAY, stale.id]);
    await ctx.repo.setSiteRelations(source.id, [
      altTo(dead, "补位巡检失效站", 0.99),
      altTo(broken, "补位已标记失效站", 0.98),
      altTo(deleted, "补位已软删站", 0.97),
      altTo(fresh, "补位新鲜可用站", 0.5),
      altTo(bot, "补位疑似反爬站", 0.49),
      altTo(stale, "补位过期巡检站", 0.48),
    ]);
    await ctx.repo.deleteSite(deleted.id);

    const body = await graphOf(source.id, "?maxNeighbors=3");
    const altEdges = body.edges.filter((e) => e.relationType === "alternative");
    expect(altEdges).toHaveLength(3);
    expect(altEdges.map((e) => e.target)).toEqual([fresh.id, bot.id, stale.id]);
    expect(new Set(body.nodes.map((n) => n.id))).toEqual(new Set([source.id, fresh.id, bot.id, stale.id]));
    expect(altEdges[0]?.healthGate).toMatchObject({ state: "fresh-accessible", usableClaim: true });
    expect(altEdges[1]?.healthGate).toMatchObject({ state: "suspect-bot", usableClaim: false });
    expect(altEdges[2]?.healthGate).toMatchObject({ state: "stale", usableClaim: false });
  });

  it("② ext 路补位：前 2 ext 边命中 dead/broken 时 fresh 与站外 unchecked 补满 maxNeighbors=2", async () => {
    // 源站先建：targetUrl 尚解析不到站内目标，关系行 target_site_id 为 NULL，
    // 图谱生成 ext- 节点；目标站随后建站不回填，路由按节点 url 解析判定。
    const source = await mkSite("gsextsource", "图谱补位ext源站", {
      relations: [
        { targetTitle: "ext补位失效站", targetUrl: "https://a-gsdead.example.com", relationType: "alternative", confidence: 0.99 },
        { targetTitle: "ext补位标记失效站", targetUrl: "https://c-gsbroken.example.com", relationType: "alternative", confidence: 0.98 },
        { targetTitle: "ext补位新鲜站", targetUrl: "https://f-gsfresh.example.com", relationType: "alternative", confidence: 0.5 },
        { targetTitle: "ext补位站外站", targetUrl: "https://z-gs-external.example.org", relationType: "alternative", confidence: 0.49 },
      ],
    });
    const dead = await mkSite("a-gsdead", "ext补位失效站");
    const broken = await mkSite("c-gsbroken", "ext补位标记失效站");
    await mkSite("f-gsfresh", "ext补位新鲜站").then((fresh) => health(fresh.id, 200, true));
    await health(dead.id, 404, false);
    await health(dead.id, 404, false);
    await ctx.repo.updateSite(broken.id, { status: "broken" });

    const body = await graphOf(source.id, "?maxNeighbors=2");
    const altEdges = body.edges.filter((e) => e.relationType === "alternative");
    expect(altEdges).toHaveLength(2);
    for (const e of altEdges) expect(e.target.startsWith("ext-")).toBe(true);
    const nodeById = new Map(body.nodes.map((n) => [n.id, n]));
    expect(altEdges.map((e) => nodeById.get(e.target)?.url)).toEqual([
      "https://f-gsfresh.example.com",
      "https://z-gs-external.example.org",
    ]);
    expect(altEdges[0]?.healthGate).toMatchObject({ state: "fresh-accessible", usableClaim: true });
    expect(altEdges[1]?.healthGate).toMatchObject({ state: "unchecked", usableClaim: false });
  });

  it("③ 非 alternative 占位不剔：related 指向 dead 站保留，alternative fresh 补位", async () => {
    const source = await mkSite("gsrelsource", "图谱补位related源站");
    const dead = await mkSite("gsreldead", "related指向失效站");
    const fresh = await mkSite("gsrelfresh", "related补位新鲜站");
    await health(dead.id, 404, false);
    await health(dead.id, 404, false);
    await health(fresh.id, 200, true);
    await ctx.repo.setSiteRelations(source.id, [
      altTo(dead, "related指向失效站", 0.99, "related"),
      altTo(dead, "related指向失效站", 0.98),
      altTo(fresh, "related补位新鲜站", 0.5),
    ]);

    const body = await graphOf(source.id, "?maxNeighbors=2");
    expect(body.edges).toHaveLength(2);
    const related = body.edges.find((e) => e.relationType === "related");
    expect(related?.target).toBe(dead.id);
    expect(related?.tier).toBeUndefined();
    const alt = body.edges.find((e) => e.relationType === "alternative");
    expect(alt?.target).toBe(fresh.id);
    expect(alt?.tier).toBe("A");
  });

  it("④ 上限不泄漏：60 条 fresh alternative 时 maxNeighbors=999 只回 50、无参只回 15", async () => {
    const source = await mkSite("gsmanysource", "图谱上限源站");
    const targets = [];
    for (let i = 0; i < 60; i++) {
      const slug = `gsmany${String(i).padStart(2, "0")}`;
      const target = await mkSite(slug, `图谱上限新鲜站${i}`);
      await health(target.id, 200, true);
      targets.push(target);
    }
    await ctx.repo.setSiteRelations(
      source.id,
      targets.map((t, i) => altTo(t, `图谱上限新鲜站${i}`, 0.99 - i * 0.001)),
    );

    const capped = await graphOf(source.id, "?maxNeighbors=999");
    expect(capped.edges.length).toBeLessThanOrEqual(50);
    expect(capped.edges).toHaveLength(50);
    const defaulted = await graphOf(source.id);
    expect(defaulted.edges.length).toBeLessThanOrEqual(15);
    expect(defaulted.edges).toHaveLength(15);
  });

  it("⑤ 无缩水回归：总数小于 maxNeighbors 时返回集与顺序不变", async () => {
    const source = await mkSite("gssmallsource", "图谱小量源站");
    const first = await mkSite("gssmallfirst", "图谱小量第一站");
    const second = await mkSite("gssmallsecond", "图谱小量第二站");
    await health(first.id, 200, true);
    await health(second.id, 200, true);
    await ctx.repo.setSiteRelations(source.id, [
      altTo(first, "图谱小量第一站", 0.9),
      altTo(second, "图谱小量第二站", 0.8),
    ]);

    const body = await graphOf(source.id, "?maxNeighbors=15");
    expect(body.edges.map((e) => e.target)).toEqual([first.id, second.id]);
    expect(new Set(body.nodes.map((n) => n.id))).toEqual(new Set([source.id, first.id, second.id]));
  });

  it("⑥ 封顶纯函数：超取量 min(4N,200)，ext 解析分片并发 16", async () => {
    const mod = (await import("../src/routes/relations.ts")) as {
      graphFetchNeighbors?: (maxNeighbors: number) => number;
      GRAPH_EXT_RESOLVE_BATCH?: number;
    };
    expect(typeof mod.graphFetchNeighbors).toBe("function");
    expect(mod.graphFetchNeighbors!(1)).toBe(4);
    expect(mod.graphFetchNeighbors!(2)).toBe(8);
    expect(mod.graphFetchNeighbors!(15)).toBe(60);
    expect(mod.graphFetchNeighbors!(50)).toBe(200);
    expect(mod.GRAPH_EXT_RESOLVE_BATCH).toBe(16);
  });
});
