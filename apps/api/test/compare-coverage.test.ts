/**
 * GET /api/compare 覆盖率补测：覆盖率门禁 run 47734226929 报
 * compare.ts branches 96.97% < floor 100%。
 *
 * 既有 compare-api.test.ts 已覆盖：正常 2–4 站、去重、404（不存在 /
 * pending / archived）、public/favorites 双模式、数量 400、缓存头。
 * 本文件只补三条从未走过的分支：
 *   1. favorites 模式下价格数值真实存在（prices.get(id) ?? null 的取值侧）；
 *   2. public 模式下 enabled=false 的站 → 整单 404（site.enabled !== false 的
 *      假侧；既有 404 用例只用了不存在 / pending / archived）；
 *   3. favorites 模式下已禁用站无名次（categoryRanks.get(id) ?? null 的取空侧；
 *      名次只按分类内可见站定序，已禁用站不在名次 Map 里；
 *      sites.category_id 列为 NOT NULL，无法用“无分类站”构造该分支）。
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

let siteAId = "";
let siteBId = "";
let siteUnrankedId = "";
let siteDisabledId = "";

const USER = "user-1";
const userHeaders = { "x-navhub-user-id": USER };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-compare-coverage-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  (ctx as { embedding: unknown }).embedding = null;
  app = await buildServer(ctx);
  await app.ready();

  const cat = await ctx.repo.createCategory({ title: "效率办公", slug: "office" });
  const a = await ctx.repo.createSite({
    url: "https://cov-a.example.com", title: "A 站", description: "A",
    categoryId: cat.id, tags: ["PPT"], facets: { pricing: ["free"], platform: ["web"], form: ["saas"] },
  });
  siteAId = a.id;
  const b = await ctx.repo.createSite({
    url: "https://cov-b.example.com", title: "B 站", description: "B",
    categoryId: cat.id, tags: ["PPT"], facets: { pricing: ["paid"], platform: ["web"], form: ["saas"] },
  });
  siteBId = b.id;
  const c = await ctx.repo.createSite({
    url: "https://cov-unranked.example.com", title: "已禁用收藏站", description: "已禁用但已收藏",
    categoryId: cat.id, tags: ["PPT"],
  });
  siteUnrankedId = c.id;
  const d = await ctx.repo.createSite({
    url: "https://cov-disabled.example.com", title: "已禁用站", description: "已禁用",
    categoryId: cat.id, tags: ["PPT"],
  });
  siteDisabledId = d.id;
  await ctx.repo.run("UPDATE sites SET enabled = 0 WHERE id = ?", [siteDisabledId]);

  await ctx.repo.addFavorite({ userId: USER, siteId: siteAId, note: "自用", tags: ["PPT"] });
  await ctx.repo.addFavorite({ userId: USER, siteId: siteBId });
  await ctx.repo.addFavorite({ userId: USER, siteId: siteUnrankedId });
  // 名次只排可见站：favorites 模式仍可比已禁用站，但它不在名次 Map 里。
  await ctx.repo.run("UPDATE sites SET enabled = 0 WHERE id = ?", [siteUnrankedId]);
  // 只有 A 有 owner 价格记录：favorites 模式下 A 的 price 格有值，B 仍为空。
  await ctx.repo.upsertSitePrice({
    ownerIdentity: USER, siteId: siteAId, amountMinor: 9900, currency: "CNY",
    period: "month", freeTierLimit: null, sourceType: "manual", sourceUrl: null,
    verifiedAt: Date.now(),
  });
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

type Cell = { value: unknown; verified: boolean };

describe("GET /api/compare 覆盖率补测", () => {
  it("favorites 模式：有价格记录的站 price 格有值，无记录的站为空", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/compare?siteIds=${siteAId},${siteBId}`,
      headers: userHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().mode).toBe("favorites");
    const items = res.json().items as Array<{ siteId: string; price: Cell }>;
    const a = items.find((i) => i.siteId === siteAId)!;
    const b = items.find((i) => i.siteId === siteBId)!;
    expect(a.price.value).not.toBeNull();
    expect(a.price.verified).toBe(true);
    expect(b.price.value).toBeNull();
  });

  it("public 模式：混入 enabled=false 的站 → 整单 404，不点名 id", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/compare?siteIds=${siteAId},${siteDisabledId}`,
      headers: userHeaders,
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe("NOT_FOUND");
    expect(JSON.stringify(res.json())).not.toContain(siteDisabledId);
  });

  it("favorites 模式下已禁用站可比但无名次：rank 格为空，不编造名次", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/compare?siteIds=${siteAId},${siteUnrankedId}`,
      headers: userHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().mode).toBe("favorites");
    const items = res.json().items as Array<{ siteId: string; rank: Cell }>;
    const c = items.find((i) => i.siteId === siteUnrankedId)!;
    expect(c.rank.value).toBeNull();
    expect(c.rank.verified).toBe(false);
  });
});

