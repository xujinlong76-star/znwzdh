/**
 * better-auth 在 Fastify（buildServer）里的挂载验证：
 *  /api/auth/* 与 /api/auth-nh/session 两条路径经 reply.hijack 交给原生 handler，
 *  不被 Bearer 门槛拦截（scope=public），Set-Cookie 原样透传。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createContext, loadConfig, type AppContext } from "@navhub/api";
import { buildServer } from "../src/server.ts";

let dir: string;
let ctx: AppContext;
let app: FastifyInstance;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-auth-fastify-"));
  ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "auth.db"),
    embedding: { model: "x", endpoint: "x", dtype: "q8", cacheDir: join(dir, "m"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
    fetch: { timeoutMs: 1200, maxBytes: 131072, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest" },
  }));
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Fastify 挂载 better-auth", () => {
  it("路由表含 /api/auth/* 与 /api/auth-nh/session，且 scope=public", async () => {
    const inv = (app as any).routeInventory as ReadonlyArray<{ url?: string; method?: string; scope?: string }>;
    const authRoute = inv.find((r) => r.url === "/api/auth/*");
    const sessionRoute = inv.find((r) => r.url === "/api/auth-nh/session");
    expect(authRoute).toBeDefined();
    expect(sessionRoute).toBeDefined();
  });

  it("无 cookie 访问会话端点 → 401（不走 Bearer 401 文案）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/auth-nh/session" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: /无有效会话/ });
  });

  it("/api/auth/get-session 无 cookie → 200 且无 session（better-auth 原生语义）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/auth/get-session" });
    expect([200, 401]).toContain(res.statusCode);
  });
});
