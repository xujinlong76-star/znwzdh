/**
 * 导航 public 投影平替门槛守卫（321 §3.2 单 B / 364 B 单，2026-12-24 第397线）。
 *
 * 此前 projectNavigation 把 relations 原样透传到 public 投影，前端卡片
 * 取第一条 alternative 作「平替」徽标——目标 broken/dead/软删全不查，
 * 失效条占位、后面可用平替轮不到。本守卫钉住 public 投影与 relations
 * GET 同步同一 core 单源门槛（@navhub/core alternative-gate）：
 * - alternative 边目标 broken / 巡检 dead / targetSiteId 解析不到（软删
 *   消失）→ public relations 剔除，前端自动顺延下一条可用平替；
 * - 解析表用入参全量 sites（public visibleSites 已滤 broken/pending，
 *   用之会把 broken 目标误判站外未知保留）；无 targetSiteId 按
 *   targetUrl 解析（与 relations GET findSiteByUrl 同口径：7 种变体、
 *   只认未软删行），站外未知/软删 URL 解析不到保留 unchecked；
 * - bot-blocked 永不进 dead：suspect-bot 保留 usableClaim=false；
 *   pending/archived/未来戳/stale/unchecked/单次失败保留 usable=false；
 *   usableClaim 仅 active + fresh(0<=age<=7天) + 巡检 ok；
 * - 保留 alternative 边标 tier=A/claimLabel=对标平替/healthGate；
 *   非 alternative 边不剔不标 A、public 中逐项不变；
 * - raw 视图逐字节不变（管理端读改写面，快照缺项=用户删除红线）：
 *   relations 与落库种子 JSON 逐字相等、不加 tier/healthGate。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { invalidateSnapshotCache } from "../src/storage.ts";

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8" as const, dim: 512, enabled: false },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};
const NAV = "src/navsphere/content/navigation.json";
const DAY = 24 * 60 * 60 * 1000;

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
const ids: Record<string, string> = {};
const urls: Record<string, string> = {};
let seededRelations: Array<Record<string, unknown>> = [];

type Row = {
  relationType: string;
  targetSiteId?: string | null;
  targetTitle: string;
  targetUrl: string;
  tier?: string;
  claimLabel?: string;
  healthGate?: { state: string; usableClaim: boolean; lastCheckedAt: number | null };
};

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

async function getSnapshot(query = ""): Promise<any> {
  invalidateSnapshotCache();
  const res = await app.inject({ method: "GET", url: "/api/storage?path=" + encodeURIComponent(NAV) + query });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

function sourceRelations(data: any): Row[] {
  for (const top of data.navigationItems ?? []) {
    for (const item of [...(top.items ?? []), ...(top.subCategories ?? []).flatMap((s: any) => s.items ?? [])]) {
      if (item.id === ids.navsource) return item.relations ?? [];
    }
  }
  throw new Error("源站不在快照中");
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-nav-alt-gate-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "api.db") } as never));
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

  await mk("navfresh", "新鲜可用平替");
  await mk("navdead", "巡检已失效平替");
  await mk("navbroken", "已标记失效平替");
  await mk("navbot", "疑似反爬平替");
  await mk("navbot5xx", "反爬5xx平替");
  await mk("navpending", "待审新鲜平替");
  await mk("navarchived", "归档新鲜平替");
  await mk("navstale", "过期巡检平替");
  await mk("navunchecked", "未巡检平替");
  await mk("navsuspect", "单次404平替");
  await mk("navfuture", "未来时间戳平替");
  await mk("navdeleted", "已软删平替");

  await health(ids.navfresh!, 200, true);
  await health(ids.navdead!, 404, false);
  await health(ids.navdead!, 404, false);
  await ctx.repo.updateSite(ids.navbroken!, { status: "broken" });
  await health(ids.navbot!, 403, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await health(ids.navbot5xx!, 503, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await health(ids.navbot5xx!, 503, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await ctx.repo.run("UPDATE sites SET consecutive_failures = 2 WHERE id = ?", [ids.navbot5xx]);
  await health(ids.navpending!, 200, true);
  await ctx.repo.updateSite(ids.navpending!, { status: "pending" });
  await health(ids.navarchived!, 200, true);
  await ctx.repo.updateSite(ids.navarchived!, { status: "archived" });
  await health(ids.navstale!, 200, true);
  await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() - 8 * DAY, ids.navstale]);
  await health(ids.navsuspect!, 404, false);
  await health(ids.navfuture!, 200, true);
  await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() + DAY, ids.navfuture]);
  // navunchecked：不写巡检记录

  const alt = (slug: string, title: string) => ({
    targetSiteId: ids[slug]!,
    targetTitle: title,
    targetUrl: urls[slug]!,
    relationType: "alternative",
  });
  // 顺序即前端取第一条的顺序：broken/dead 占位在前，fresh 第三——
  // public 剔除后第一条 alternative 必须顺延为 fresh。
  seededRelations = [
    alt("navbroken", "已标记失效平替"),
    alt("navdead", "巡检已失效平替"),
    alt("navfresh", "新鲜可用平替"),
    alt("navbot", "疑似反爬平替"),
    alt("navbot5xx", "反爬5xx平替"),
    alt("navpending", "待审新鲜平替"),
    alt("navarchived", "归档新鲜平替"),
    alt("navstale", "过期巡检平替"),
    alt("navunchecked", "未巡检平替"),
    alt("navsuspect", "单次404平替"),
    alt("navfuture", "未来时间戳平替"),
    alt("navdeleted", "已软删平替"),
    // 无 targetSiteId：targetUrl 变体命中站内 dead（www+尾斜杠）→ 同 GET 口径剔除
    { targetTitle: "URL命中失效平替", targetUrl: "https://www.navdead.example.com/", relationType: "alternative" },
    // 无 targetSiteId：targetUrl 变体命中站内 fresh → 保留并标真实 healthGate
    { targetTitle: "URL命中新鲜平替", targetUrl: "https://www.navfresh.example.com/", relationType: "alternative" },
    // 无 targetSiteId：targetUrl 命中已软删站 → 解析不到（只认未软删行，与 GET 同口径）保留 unchecked
    { targetTitle: "URL命中软删平替", targetUrl: "https://navdeleted.example.com", relationType: "alternative" },
    { targetTitle: "站外未知平替", targetUrl: "https://nav-external-unknown.example.org", relationType: "alternative" },
    // 非 alternative 不是平替宣称：指向 dead/broken 也不剔、不标 A
    { targetSiteId: ids.navdead!, targetTitle: "巡检已失效平替", targetUrl: urls.navdead!, relationType: "related" },
    { targetSiteId: ids.navbroken!, targetTitle: "已标记失效平替", targetUrl: urls.navbroken!, relationType: "complementary" },
  ];
  await mk("navsource", "导航平替源站", { relations: seededRelations });

  // 软删目标：关系行还在、目标站已进回收站
  await ctx.repo.deleteSite(ids.navdeleted!);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("导航 public 投影平替门槛（321 单 B）", () => {
  it("public：broken/dead/软删 targetSiteId alternative 边剔除，第一条顺延 fresh", async () => {
    const rows = sourceRelations(await getSnapshot("&view=public"));
    const alts = rows.filter((r) => r.relationType === "alternative");
    const targetIds = alts.map((r) => r.targetSiteId);
    expect(targetIds).not.toContain(ids.navbroken);
    expect(targetIds).not.toContain(ids.navdead);
    expect(targetIds).not.toContain(ids.navdeleted);
    // 前端 find(relationType==='alternative') 取第一条：必须是 fresh
    expect(alts[0]?.targetSiteId).toBe(ids.navfresh);
    expect(alts[0]?.healthGate).toMatchObject({ state: "fresh-accessible", usableClaim: true });
  });

  it("public：保留 alternative 标 tier=A/对标平替，usableClaim 仅 active+fresh+ok", async () => {
    const rows = sourceRelations(await getSnapshot("&view=public"));
    const byTarget = new Map(
      rows.filter((r) => r.relationType === "alternative" && r.targetSiteId).map((r) => [r.targetSiteId, r]),
    );
    for (const row of byTarget.values()) {
      expect(row.tier).toBe("A");
      expect(row.claimLabel).toBe("对标平替");
      expect(row.healthGate).toBeDefined();
    }
    expect(byTarget.get(ids.navstale!)?.healthGate).toMatchObject({ state: "stale", usableClaim: false });
    expect(byTarget.get(ids.navunchecked!)?.healthGate).toMatchObject({ state: "unchecked", usableClaim: false });
    expect(byTarget.get(ids.navsuspect!)?.healthGate).toMatchObject({ state: "suspect", usableClaim: false });
    for (const slug of ["navpending", "navarchived", "navfuture"]) {
      expect(byTarget.get(ids[slug]!)?.healthGate?.usableClaim, slug).toBe(false);
      expect(byTarget.get(ids[slug]!)?.healthGate?.state, slug).not.toBe("fresh-accessible");
    }
  });

  it("public：bot-blocked 永不进 dead，403 与 BOT_BLOCKED+5xx+连续>=2 均保留 suspect-bot", async () => {
    const rows = sourceRelations(await getSnapshot("&view=public"));
    const byTarget = new Map(
      rows.filter((r) => r.relationType === "alternative" && r.targetSiteId).map((r) => [r.targetSiteId, r]),
    );
    expect(byTarget.get(ids.navbot!)?.healthGate).toMatchObject({ state: "suspect-bot", usableClaim: false });
    expect(byTarget.get(ids.navbot5xx!)?.healthGate).toMatchObject({ state: "suspect-bot", usableClaim: false });
  });

  it("public：无 targetSiteId 按 targetUrl 解析（变体同 GET 口径），站外/软删 URL 保留 unchecked", async () => {
    const rows = sourceRelations(await getSnapshot("&view=public"));
    const altUrls = rows.filter((r) => r.relationType === "alternative").map((r) => r.targetUrl);
    expect(altUrls).not.toContain("https://www.navdead.example.com/");
    const urlFresh = rows.find((r) => r.targetUrl === "https://www.navfresh.example.com/");
    expect(urlFresh?.tier).toBe("A");
    expect(urlFresh?.healthGate).toMatchObject({ state: "fresh-accessible", usableClaim: true });
    const urlDeleted = rows.find((r) => r.targetUrl === "https://navdeleted.example.com");
    expect(urlDeleted?.healthGate).toMatchObject({ state: "unchecked", usableClaim: false });
    const external = rows.find((r) => r.targetUrl === "https://nav-external-unknown.example.org");
    expect(external?.tier).toBe("A");
    expect(external?.claimLabel).toBe("对标平替");
    expect(external?.healthGate).toMatchObject({ state: "unchecked", usableClaim: false, lastCheckedAt: null });
  });

  it("public：非 alternative 边不剔不标 A 且逐项不变", async () => {
    const rows = sourceRelations(await getSnapshot("&view=public"));
    const nonAlt = rows.filter((r) => r.relationType !== "alternative");
    const seededNonAlt = seededRelations.filter((r) => r.relationType !== "alternative");
    expect(JSON.stringify(nonAlt)).toBe(JSON.stringify(seededNonAlt));
    for (const row of nonAlt) {
      expect(row.tier).toBeUndefined();
      expect(row.healthGate).toBeUndefined();
    }
  });

  it("raw：relations 逐字节不变（与种子 JSON 逐字相等、不加 tier/healthGate）", async () => {
    const rows = sourceRelations(await getSnapshot());
    expect(JSON.stringify(rows)).toBe(JSON.stringify(seededRelations));
    for (const row of rows) {
      expect(row.tier).toBeUndefined();
      expect(row.claimLabel).toBeUndefined();
      expect(row.healthGate).toBeUndefined();
    }
  });
});
