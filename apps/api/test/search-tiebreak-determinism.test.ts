/**
 * 搜索同分决胜键确定性（CI 基线修复批）。
 *
 * 背景：exact/pinyin 通道与 RRF 融合的同分决胜键旧口径直接用 siteId——
 * siteId 是随机 UUID，同分站点的相对顺序等于掷骰子。场景包零泄漏断言
 * （scenes-make-drama 三轮全场景 dump）因此在 CI 间歇判红：分发站与竞品
 * 同分时，席位随种子 UUID 漂移（本地连跑不复现、CI 两连红）。
 *
 * 本测试用对抗性 id 构造：标题序与 id 序相反的两站同层同分，
 * 断言内容键（title）胜出、id 只兜真重复。旧口径下必红。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-search-tiebreak-"));
  ctx = await createContext(loadConfig({
    mode: "lite", sqlitePath: join(dir, "tiebreak.db"), corsOrigins: ["*"],
  }));
  app = await buildServer(ctx);
  await app.ready();
  await ctx.repo.createCategory({ id: "reg-tiebreak", title: "决胜键测试", slug: "reg-tiebreak" });
  // 插入顺序与 id 序都让 Zeta 在前：旧口径（id ASC / FTS rowid）下 Zeta 必排第一；
  // 新口径（title ASC 内容键）下 Alpha 必排第一。两站同层（标题都含查询词）、
  // 同简介（FTS bm25 同分）、weight/trend/sort 全等——只剩决胜键分高下。
  await ctx.repo.createSiteWithId({
    id: "aaa-tiebreak-first",
    url: "https://zeta.example.com/",
    title: "Zeta 平台",
    description: "同分决胜键测试站点，简介逐字相同",
    tags: [],
    categoryId: "reg-tiebreak",
  });
  await ctx.repo.createSiteWithId({
    id: "zzz-tiebreak-last",
    url: "https://alpha.example.com/",
    title: "Alpha 平台",
    description: "同分决胜键测试站点，简介逐字相同",
    tags: [],
    categoryId: "reg-tiebreak",
  });
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("搜索同分决胜键（内容键优先于随机 id）", () => {
  it("同层同分时按 title 决胜，不按 siteId 字典序", async () => {
    const result = await ctx.search.search({ q: "平台", limit: 10, statuses: ["active"] });
    const order = result.hits.map((h) => h.siteId).filter((id) => id.includes("tiebreak"));
    expect(order).toEqual(["zzz-tiebreak-last", "aaa-tiebreak-first"]);
  });

  it("重复搜索顺序稳定（同库同序，不随调用漂移）", async () => {
    const first = await ctx.search.search({ q: "平台", limit: 10, statuses: ["active"] });
    const second = await ctx.search.search({ q: "平台", limit: 10, statuses: ["active"] });
    expect(second.hits.map((h) => h.siteId)).toEqual(first.hits.map((h) => h.siteId));
  });
});
