/**
 * /api/search 与 /api/facets 缓存身份 + 限流配置守卫（W887 §三 → W936）
 *
 * 锁定 W887 §三的关键口径不回归（本单只读守卫，不改任何线上阈值）：
 *  - /api/search GET：SEARCH_VARY 同口径 4 个身份头 + maxAge 20 + etag + 600/min；
 *  - /api/search POST：120/min（且无 GET 缓存头）；
 *  - /api/facets：继承全局 300/min + maxAge 60 + etag，进程缓存键无 facets 参数。
 *
 * 断言取运行时实际响应头（Vary / Cache-Control / ETag / x-ratelimit-limit），
 * 不钉源码行号或无关字面量；阈值来自 @fastify/rate-limit 实际下发的额度，
 * 若有人改阈值或漏配 Vary/CachePolicy，本守卫即红。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

/** 与 apps/api/src/routes/search.ts SEARCH_VARY 同口径的 4 个身份头。 */
const SEARCH_VARY_HEADERS = ["x-navhub-anon-id", "x-navhub-user-id", "authorization", "cookie"];

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

function varySet(res: { headers: Record<string, unknown> }): Set<string> {
  return new Set(
    String(res.headers.vary ?? "")
      .split(",")
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean),
  );
}

function rateLimitOf(res: { headers: Record<string, unknown> }): number | undefined {
  const raw = res.headers["x-ratelimit-limit"];
  return raw === undefined ? undefined : Number(raw);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-search-cache-guard-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      authRequired: true,
      adminToken: "search-cache-guard-admin",
      embedding: { enabled: false },
    }),
  );
  app = await buildServer(ctx);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("/api/search 缓存身份与限流配置", () => {
  it("GET 声明 SEARCH_VARY 同口径 4 个身份头，累加保留 Origin，且带 private + max-age=20 + ETag", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/search?q=ai",
      headers: { authorization: "Bearer search-cache-guard-admin", origin: "https://www.58q8.com" },
    });
    expect(res.statusCode).toBe(200);
    const vary = varySet(res);
    for (const h of SEARCH_VARY_HEADERS) {
      expect(vary.has(h), `GET /api/search Vary 必须包含 ${h}，实际=${[...vary].join(", ")}`).toBe(true);
    }
    expect(vary.has("origin")).toBe(true);
    expect(String(res.headers["cache-control"])).toContain("private");
    expect(String(res.headers["cache-control"])).toContain("max-age=20");
    expect(res.headers.etag).toBeTruthy();
  });

  it("GET 限流额度 600/min，POST 限流额度 120/min（路由级覆盖全局 300）", async () => {
    const getRes = await app.inject({
      method: "GET",
      url: "/api/search?q=ai",
      headers: { authorization: "Bearer search-cache-guard-admin" },
    });
    expect(getRes.statusCode).toBe(200);
    expect(rateLimitOf(getRes)).toBe(600);

    const postRes = await app.inject({
      method: "POST",
      url: "/api/search",
      payload: { q: "ai" },
      headers: { authorization: "Bearer search-cache-guard-admin" },
    });
    expect(postRes.statusCode).toBe(200);
    expect(rateLimitOf(postRes)).toBe(120);
    expect(String(postRes.headers["cache-control"] ?? "")).not.toContain("max-age=20");
  });
});

describe("/api/facets 缓存与全局限流配置", () => {
  it("继承全局限流（非 test 环境默认 300/min），带 private + max-age=60 + ETag", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/facets",
      headers: { authorization: "Bearer search-cache-guard-admin" },
    });
    expect(res.statusCode).toBe(200);
    // 测试进程 NODE_ENV=test 下全局限流默认 10_000（config.ts:864）；
    // 这里先证 /api/facets 没有路由级覆盖、严格取全局 ctx.config.rateLimitMax。
    expect(rateLimitOf(res)).toBe(ctx.config.rateLimitMax);

    // 再以生产默认额度 300 建独立实例，证 /api/facets 实际下发 300/min。
    const prev = process.env.NAVHUB_RATE_LIMIT_MAX;
    process.env.NAVHUB_RATE_LIMIT_MAX = "300";
    let prodCtx: AppContext | undefined;
    let prodApp: Awaited<ReturnType<typeof buildServer>> | undefined;
    try {
      prodCtx = await createContext(
        loadConfig({
          mode: "lite",
          sqlitePath: join(dir, "facets-prod-limit.db"),
          authRequired: true,
          adminToken: "search-cache-guard-admin",
          embedding: { enabled: false },
        }),
      );
      prodApp = await buildServer(prodCtx);
      const prodRes = await prodApp.inject({
        method: "GET",
        url: "/api/facets",
        headers: { authorization: "Bearer search-cache-guard-admin" },
      });
      expect(prodRes.statusCode).toBe(200);
      expect(rateLimitOf(prodRes)).toBe(300);
      expect(String(prodRes.headers["cache-control"])).toContain("private");
      expect(String(prodRes.headers["cache-control"])).toContain("max-age=60");
      expect(prodRes.headers.etag).toBeTruthy();
      expect(prodRes.json().definitions).toBeTruthy();
    } finally {
      if (prodApp) await prodApp.close();
      if (prodCtx) await prodCtx.close();
      if (prev === undefined) delete process.env.NAVHUB_RATE_LIMIT_MAX;
      else process.env.NAVHUB_RATE_LIMIT_MAX = prev;
    }
  });
});
