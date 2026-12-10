/**
 * 快讯增量派生回放测试（总管直派工单 2026-12-09）。
 * 杜绝「假新增宣称」与跨期复读：口径锚定 sites.created_at，
 * 真·今日新增=[D 00:00+08, D+1 00:00+08)，近期新增=[D-6, D)，
 * 去重排除近 14 天已展示 id，fresh=false 开场白禁「新收录/新加/今天上新」。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import {
  briefDateKey,
  briefDayStartMs,
  generateDailyBrief,
} from "../src/brief/brief.ts";

const DAY = 86_400_000;
let dir: string;
let ctx: AppContext;
let catId: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-brief-derive-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  const cat = await ctx.repo.createCategory({ title: "派生测试", slug: "brief-derive" });
  catId = cat.id;
});

afterEach(async () => {
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function addSite(id: string, title: string, createdAt: number): Promise<void> {
  await ctx.repo.createSiteWithId({
    id,
    url: "https://brief-derive.test/" + id,
    title,
    description: null,
    tags: [],
    categoryId: catId,
  });
  // createSiteWithId 把 created_at 写成 now；回放测试必须控制到毫秒级窗口边界。
  await ctx.repo.run("UPDATE sites SET created_at = ? WHERE id = ?", [createdAt, id]);
}

async function gen(dateKey: string, caller?: () => Promise<string | null>) {
  const now = new Date(briefDayStartMs(dateKey) + 12 * 3_600_000);
  return generateDailyBrief(ctx, { now, openingCaller: caller ?? (async () => null) });
}

describe("快讯增量派生 · 回放断言", () =>{ 
  it("fresh 严格锚定今日窗口 [D 00:00+08, D+1 00:00+08)：窗口前 1ms 不算今日", async () => {
    const D = "2026-12-05";
    const start = briefDayStartMs(D);
    await addSite("edge-before", "窗口前站点", start - 1);
    await addSite("today-one", "今日站点", start + 1000);
    const g = await gen(D);
    const ids = g.payload.newSites.map((s) => s.id);
    console.log("[回放] fresh 窗口:", g.payload.fresh, g.payload.newSitesScope, JSON.stringify(ids));
    expect(g.payload.fresh).toBe(true);
    expect(g.payload.newSitesScope).toBe("today");
    expect(ids).toEqual(["today-one"]);
    expect(ids).not.toContain("edge-before");
  });

  it("近期窗口 [D-6, D)：D-6 收录、D-7 不收录，杜绝无限回落", async () => {
    const D = "2026-12-20";
    const recentStart = briefDayStartMs(D) - 6 * DAY;
    await addSite("r6", "近六日甲", recentStart + 1000);
    await addSite("r5", "近五日乙", recentStart + DAY);
    await addSite("r4", "近四日丙", recentStart + 2 * DAY);
    await addSite("r7", "七日外丁", recentStart - 1000);
    const g = await gen(D);
    const ids = g.payload.newSites.map((s) => s.id);
    console.log("[回放] 近期窗口:", g.payload.fresh, g.payload.newSitesScope, JSON.stringify(ids), g.payload.newestAddedOn);
    expect(g.payload.fresh).toBe(false);
    expect(g.payload.newSitesScope).toBe("recent");
    expect(ids).toContain("r6");
    expect(ids).toContain("r4");
    expect(ids).not.toContain("r7");
    expect(g.payload.newestAddedOn).toBe(briefDateKey(recentStart + 2 * DAY));
  });

  it("去重复活：近 14 天已展示 id 被排除，连续 3 期 id 集合不复读", async () =>{ 
    const d4 = "2027-01-04";
    const d5 = "2027-01-05";
    const d6 = "2027-01-06";
    const d7 = "2027-01-07";
    await addSite("a", "甲站", briefDayStartMs(d4) + 1000);
    await addSite("b", "乙站", briefDayStartMs(d4) + 2000);
    await addSite("c", "丙站", briefDayStartMs(d4) + 3000);
    await gen(d4);
    await gen(d5);
    await addSite("d", "丁站", briefDayStartMs(d5) + 1000);
    await addSite("e", "戊站", briefDayStartMs(d5) + 2000);
    await addSite("f", "己站", briefDayStartMs(d5) + 3000);
    const sets: string[][] = [];
    for (const date of [d5, d6, d7]) {
      const g = await gen(date);
      const ids = g.payload.newSites.map((s) => s.id);
      sets.push(ids);
      console.log("[回放] " + date + ":", g.payload.fresh, g.payload.newSitesScope, JSON.stringify(ids));
    }
    const sig = sets.map((s) => s.slice().sort().join(","));
    expect(new Set(sig).size).toBeGreaterThan(1);
    // d/e/f 在 d5 展示过，d6/d7 的 recent 池已把它们连同 a/b/c 一并排除（近 14 天去重生效）。
    expect(sets[0]).toEqual(["f", "e", "d"]);
    expect(sets[1]).not.toContain("d");
    expect(sets[2]).not.toContain("a");
  });

  it("断供期（12-04 起无新增）：scope=recent 且 newestAddedOn=2026-12-03", async () => {
    const D = "2026-12-05";
    const last = briefDayStartMs("2026-12-03") + 3_600_000;
    await addSite("x1", "旧站甲", last);
    await addSite("x2", "旧站乙", last + 1);
    await addSite("x3", "旧站丙", last + 2);
    const g = await gen(D);
    const ids = g.payload.newSites.map((s) => s.id);
    console.log("[回放] 断供:", g.payload.newSitesScope, g.payload.newestAddedOn, JSON.stringify(ids));
    expect(g.payload.fresh).toBe(false);
    expect(g.payload.newSitesScope).toBe("recent");
    expect(g.payload.newestAddedOn).toBe("2026-12-03");
    expect(ids).toContain("x1");
  });

  it("fresh=false 模板话术无「新收录/新加/今天上新」，改中性「站内最近收录于 X」", async () =>{ 
    const D = "2026-12-05";
    await addSite("n1", "最近收录站点甲", briefDayStartMs("2026-12-03") + 1000);
    await addSite("n2", "最近收录站点乙", briefDayStartMs("2026-12-03") + 2000);
    await addSite("n3", "最近收录站点丙", briefDayStartMs("2026-12-03") + 3000);
    const g = await gen(D);
    console.log("[回放] 中性话术:", g.opening);
    expect(g.payload.fresh).toBe(false);
    expect(g.opening).not.toMatch(/新收录|新加|今天上新/);
    expect(g.opening).toContain("站内最近收录于 2026-12-03");
  });

  it("fresh=false 模型若说「新收录」被锚定校验丢弃、回落模板", async () => {
    const D = "2026-12-05";
    await addSite("m1", "最近收录站点甲", briefDayStartMs("2026-12-03") + 1000);
    const g = await gen(D, async () => "早上好喵，今天新收录了最近收录站点甲这个站点，快来看看呀");
    console.log("[回放] 模型话术回落:", g.openingMode, g.opening);
    expect(g.openingMode).toBe("template");
    expect(g.opening).not.toMatch(/新收录|新加|今天上新/);
  });
});
