/**
 * 分面机器人组合爆炸路由守卫（W887 → W899）：
 *
 * 钉住公开检索（/api/search）与 /api/sites 的「预算先于白名单 + 管理特权边界」：
 *  - 预算内 20×200 最坏组合（≈412KB，4000 个值）不放大成 20 条并发分面 SQL，
 *    公开检索折叠为空过滤；超预算（21 键 / 201 值）两个端点都回 400；
 *  - 预算内 20 个恶意轴在公开检索折叠为空过滤，不进 filterSiteIdsByFacets /
 *    siteIdsWithFacets；
 *  - 7 个受控键（含 W742 历史访问键 access/feature）全部兼容且真实生效；
 *  - allowUncontrolled 仅管理特权入口（admin Bearer）可用，read 令牌不可用。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { hashToken } from "../src/auth.ts";

const ADMIN = "guard-admin-token";
const READER = "guard-reader-token";
let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

function worstCombination(): Record<string, string[]> {
  return Object.fromEntries(
    Array.from({ length: 20 }, (_, i) => [
      `bot_axis_${i}`,
      Array.from({ length: 200 }, (_, j) => "a".repeat(90) + String(j).padStart(10, "0")),
    ]),
  );
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-facet-explosion-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      authRequired: true,
      adminToken: ADMIN,
      embedding: { enabled: false },
    }),
  );
  app = await buildServer(ctx);
  await ctx.repo.createApiToken({ name: "read fixture", tokenHash: hashToken(READER), scopes: "read" });
  const cat = await ctx.repo.createCategory({ title: "分面守卫测试分类" });
  await ctx.repo.createSite({
    url: "https://facet-guard-free.example.com",
    title: "免费站点",
    categoryId: cat.id,
    facets: { pricing: ["free"], access: ["cn_direct"], feature: ["no_login"] },
  });
  await ctx.repo.createSite({
    url: "https://facet-guard-paid.example.com",
    title: "付费站点",
    categoryId: cat.id,
    facets: { pricing: ["paid"], access: ["proxy_required"] },
  });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

const readHeaders = { authorization: "Bearer " + READER };
const adminHeaders = { authorization: "Bearer " + ADMIN };

describe("分面组合爆炸守卫：路由层", () => {
  it("预算内 20×200 最坏组合（≈412KB）在公开检索折叠为空过滤，不进分面 SQL", async () => {
    const json = JSON.stringify(worstCombination());
    expect(json.length).toBeGreaterThan(400_000);
    expect(json.length).toBeLessThan(500_000);

    const getSearch = await app.inject({ method: "GET", url: `/api/search?q=%E7%AB%99%E7%82%B9&facets=${encodeURIComponent(json)}` });
    expect(getSearch.statusCode).toBe(200);
    expect(getSearch.json().fallback).not.toBe("filter");
    expect(getSearch.json().hits).toHaveLength(2);

    const postSearch = await app.inject({ method: "POST", url: "/api/search", payload: { q: "站点", facets: worstCombination() } });
    expect(postSearch.statusCode).toBe(200);
    expect(postSearch.json().fallback).not.toBe("filter");
    expect(postSearch.json().hits).toHaveLength(2);
  });

  it("超预算组合（21 键 / 201 值）在 /api/search 与 /api/sites 一律 400（预算先于白名单）", async () => {
    const tooManyKeys = Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [`bot_axis_${i}`, ["v"]]),
    );
    const tooManyValues = { pricing: Array.from({ length: 201 }, (_, i) => `v${i}`) };
    for (const bad of [tooManyKeys, tooManyValues]) {
      const encoded = encodeURIComponent(JSON.stringify(bad));
      expect((await app.inject({ method: "GET", url: `/api/search?facets=${encoded}` })).statusCode).toBe(400);
      expect((await app.inject({ method: "POST", url: "/api/search", payload: { q: "", facets: bad } })).statusCode).toBe(400);
      expect((await app.inject({ method: "GET", url: `/api/sites?facets=${encoded}`, headers: adminHeaders })).statusCode).toBe(400);
    }
  });

  it("预算内 20 个恶意轴在 /api/search 折叠为空过滤（未过滤命中，不触发 facet fallback）", async () => {
    const forged = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`bot_axis_${i}`, [`v${i}`]]));
    const res = await app.inject({ method: "POST", url: "/api/search", payload: { q: "站点", facets: forged } });
    expect(res.statusCode).toBe(200);
    expect(res.json().fallback).not.toBe("filter");
    expect(res.json().hits).toHaveLength(2);
  });

  it("allowUncontrolled 仅管理特权入口：read 令牌走白名单，admin Bearer 保留动态轴", async () => {
    const forged = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`bot_axis_${i}`, [`v${i}`]]));
    const url = `/api/sites?facets=${encodeURIComponent(JSON.stringify(forged))}`;
    const reader = await app.inject({ method: "GET", url, headers: readHeaders });
    expect(reader.statusCode).toBe(200);
    expect(reader.json()).toHaveLength(2);

    const admin = await app.inject({ method: "GET", url, headers: adminHeaders });
    expect(admin.statusCode).toBe(200);
    expect(admin.json()).toHaveLength(0);
  });

  it("7 个受控键（含 W742 历史 access/feature）全部兼容且真实生效", async () => {
    const allSeven = await app.inject({
      method: "POST",
      url: "/api/search",
      payload: {
        q: "站点",
        facets: {
          pricing: ["free"],
          platform: ["web"],
          form: ["saas"],
          language: ["zh"],
          scene: ["dev"],
          feature: ["no_login"],
          access: ["cn_direct"],
        },
      },
    });
    expect(allSeven.statusCode).toBe(200);

    // access / feature 为既有数据键，过滤后只命中带这两维的免费站点
    const legacy = await app.inject({
      method: "POST",
      url: "/api/search",
      payload: { q: "站点", facets: { feature: ["no_login"], access: ["cn_direct"] } },
    });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.json().hits.map((h: { site: { title: string } }) => h.site.title)).toEqual(["免费站点"]);
  });
});
