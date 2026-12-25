/**
 * /api/sites 与 /api/facets 路由级限流配置守卫（W887 §三 → W990）
 *
 * 锁定当前事实：两路由均**没有** config.rateLimit 覆盖，严格继承全局
 * `NAVHUB_RATE_LIMIT_MAX`（非 test 环境默认 300/min，见 apps/api/src/config.ts:864、
 * server.ts:375-401）；并给出 W887 §三推荐 120–180/min 的参数化接口规格。
 *
 * 本单只加守卫与参数化接口，不改任何线上阈值或路由配置。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

/** W887 §三推荐区间（只读规格，未接线到线上路由）。 */
export const RECOMMENDED_ROUTE_LIMITS = {
  "/api/sites": { min: 120, max: 180, recommended: 150 },
  "/api/facets": { min: 120, max: 180, recommended: 120 },
} as const;

export type RouteLimitKey = keyof typeof RECOMMENDED_ROUTE_LIMITS;

/**
 * 参数化接口：若后续在路由 config 中接入 routeRateLimit 覆盖表，
 * 由本函数统一解析（当前覆盖表为空 ⇒ 两路由继承全局额度）。
 */
export function resolveRouteRateLimit(
  route: RouteLimitKey,
  globalMax: number,
  overrides: Partial<Record<RouteLimitKey, number>> = {},
): number {
  return overrides[route] ?? globalMax;
}

const ADMIN = "route-ratelimit-guard-admin";
let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

function limitHeaderOf(res: { headers: Record<string, unknown> }): number | undefined {
  const raw = res.headers["x-ratelimit-limit"];
  return raw === undefined ? undefined : Number(raw);
}

async function withGlobalRateLimit<T>(max: number, fn: (srv: Awaited<ReturnType<typeof buildServer>>, c: AppContext) => Promise<T>): Promise<T> {
  const prev = process.env.NAVHUB_RATE_LIMIT_MAX;
  process.env.NAVHUB_RATE_LIMIT_MAX = String(max);
  let tmpCtx: AppContext | undefined;
  let tmpApp: Awaited<ReturnType<typeof buildServer>> | undefined;
  try {
    tmpCtx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, `limit-${max}.db`), authRequired: true, adminToken: ADMIN, embedding: { enabled: false } }));
    tmpApp = await buildServer(tmpCtx);
    return await fn(tmpApp, tmpCtx);
  } finally {
    if (tmpApp) await tmpApp.close();
    if (tmpCtx) await tmpCtx.close();
    if (prev === undefined) delete process.env.NAVHUB_RATE_LIMIT_MAX;
    else process.env.NAVHUB_RATE_LIMIT_MAX = prev;
  }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-route-ratelimit-guard-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), authRequired: true, adminToken: ADMIN, embedding: { enabled: false } }));
  app = await buildServer(ctx);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("/api/sites 与 /api/facets 继承全局限流", () => {
  it("默认全局额度下，两路由 x-ratelimit-limit 均等于 ctx.config.rateLimitMax", async () => {
    const auth = { authorization: "Bearer " + ADMIN };
    const sites = await app.inject({ method: "GET", url: "/api/sites", headers: auth });
    const facets = await app.inject({ method: "GET", url: "/api/facets", headers: auth });
    expect(sites.statusCode).toBe(200);
    expect(facets.statusCode).toBe(200);
    expect(limitHeaderOf(sites)).toBe(ctx.config.rateLimitMax);
    expect(limitHeaderOf(facets)).toBe(ctx.config.rateLimitMax);
  });

  it("改变全局额度（300→180）时两路由同步跟随，证无路由级覆盖", async () => {
    await withGlobalRateLimit(300, async (srv, c) => {
      expect(c.config.rateLimitMax).toBe(300);
      expect(limitHeaderOf(await srv.inject({ method: "GET", url: "/api/sites", headers: { authorization: "Bearer " + ADMIN } }))).toBe(300);
      expect(limitHeaderOf(await srv.inject({ method: "GET", url: "/api/facets", headers: { authorization: "Bearer " + ADMIN } }))).toBe(300);
    });
    await withGlobalRateLimit(180, async (srv, c) => {
      expect(c.config.rateLimitMax).toBe(180);
      expect(limitHeaderOf(await srv.inject({ method: "GET", url: "/api/sites", headers: { authorization: "Bearer " + ADMIN } }))).toBe(180);
      expect(limitHeaderOf(await srv.inject({ method: "GET", url: "/api/facets", headers: { authorization: "Bearer " + ADMIN } }))).toBe(180);
    });
  });

  it("对照 /api/search GET 600 / POST 120：路由级覆盖机制存在且未被误删", async () => {
    const auth = { authorization: "Bearer " + ADMIN };
    expect(limitHeaderOf(await app.inject({ method: "GET", url: "/api/search?q=ai", headers: auth }))).toBe(600);
    expect(limitHeaderOf(await app.inject({ method: "POST", url: "/api/search", payload: { q: "ai" }, headers: auth }))).toBe(120);
  });
});

describe("W887 §三参数化接口（只读规格，未接线）", () => {
  it("空覆盖表返回全局额度；填入推荐区间后返回推荐值且全部落在 120–180", () => {
    for (const [route, spec] of Object.entries(RECOMMENDED_ROUTE_LIMITS)) {
      const key = route as RouteLimitKey;
      expect(resolveRouteRateLimit(key, 300)).toBe(300);
      expect(resolveRouteRateLimit(key, 300, { [key]: spec.recommended })).toBe(spec.recommended);
      expect(spec.recommended).toBeGreaterThanOrEqual(120);
      expect(spec.recommended).toBeLessThanOrEqual(180);
    }
  });
});
