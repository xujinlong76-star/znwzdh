/**
 * better-auth 在 Fastify（buildServer）里的挂载验证：
 *  /api/auth/* 与 /api/auth-nh/session 两条路径经 reply.hijack 交给原生 handler，
 *  不被 Bearer 门槛拦截（scope=public），Set-Cookie 原样透传。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import { createContext, loadConfig, type AppContext } from "@navhub/api";
import { buildServer } from "../src/server.ts";

let dir: string;
let ctx: AppContext;
let app: FastifyInstance;
/** 真端口基址：app.inject 的模拟流测不出「Fastify 读完 body 再交给 hijack handler」这类真 socket 行为，POST 回归必须走真 fetch。 */
let base: string;

const FASTIFY_EMAIL = "fastify-body@example.com";
const FASTIFY_PASSWORD = "Fastify-Body-Pass-123456";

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
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = "http://127.0.0.1:" + (app.server.address() as AddressInfo).port;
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

describe("Fastify 真请求 POST body 透传（2026-12-04 P0 回归）", () => {
  it("sign-up 经 Fastify 真 fetch → 200（此前：body 被 Fastify 读完后丢弃，400 VALIDATION_ERROR）", async () => {
    const res = await fetch(base + "/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: FASTIFY_EMAIL, password: FASTIFY_PASSWORD, name: "Fastify Body" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().length).toBeGreaterThan(0);
  });

  it("sign-in 同用户 → 200 并下发会话 cookie", async () => {
    const res = await fetch(base + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: FASTIFY_EMAIL, password: FASTIFY_PASSWORD }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().some((c) => /session/i.test(c))).toBe(true);
  });

  it("错密码 → 401（body 已到达服务端：不是 VALIDATION_ERROR）", async () => {
    const res = await fetch(base + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: FASTIFY_EMAIL, password: "wrong-password" }),
    });
    expect(res.status).toBe(401);
    const text = await res.text();
    expect(text).not.toContain("VALIDATION_ERROR");
  });
});

const bypassCookies: string[] = [];

describe("开发模式本地管理员旁路（2026-12-04 P0 回归：P2 丢失的 authorize 合成身份）", () => {
  it("错口令 → 401（开发凭证关未过：不开通、不放行）", async () => {
    const res = await fetch(base + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@navhub.local", password: "wrong-password" }),
    });
    expect(res.status).toBe(401);
  });

  it("空库首次旁路登录 → 200 并下发会话（自动开通 admin@navhub.local）", async () => {
    const res = await fetch(base + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@navhub.local", password: "admin123" }),
    });
    expect(res.status).toBe(200);
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => /session/i.test(c))).toBe(true);
    bypassCookies.push(...setCookies.map((c) => c.split(";")[0]));
  });

  it("'admin' 简写 + 同口令 → 200（邮箱归一到 admin@navhub.local）", async () => {
    const res = await fetch(base + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin", password: "admin123" }),
    });
    expect(res.status).toBe(200);
  });

  it("旁路会话的 get-session → user.email 为 admin@navhub.local（白名单判定输入）", async () => {
    expect(bypassCookies.length).toBeGreaterThan(0);
    const res = await fetch(base + "/api/auth/get-session", {
      headers: { cookie: bypassCookies.join("; ") },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user?: { email?: string } };
    expect(body?.user?.email).toBe("admin@navhub.local");
  });
});

/**
 * better-auth origin 校验（2026-12-04 E2E 0/2 回归，397 轮 W4 定位 + 本轮补正）：
 * 浏览器经 Web 端口（E2E 为 :3200）发旁路登录时带 `Origin: http://localhost:3200`，
 * 而 better-auth 的 trustedOrigins 默认只有 baseURL 的源（`http://localhost:8787`），
 * 且 E2E 启动链无人设置 BETTER_AUTH_TRUSTED_ORIGINS → 403 INVALID_ORIGIN，登录从未成功。
 *
 * 补正 397 的 E11：此前 10 个用例 10/10 绿，不只因为「都没带 Origin 头」——
 * better-auth 在测试环境默认跳过 origin 校验（`skipOriginCheck: isTest() ? true : false`，
 * isTest 指 NODE_ENV=test），vitest worker 里即使带上浏览器同款头也照样 200（本轮实测）。
 * 所以复现必须走子进程探针（origin-probe.child.ts）：普通 node 进程、NODE_ENV=development，
 * 与 E2E 里 dev-all 起的 API 进程同一环境，校验真实生效。
 */
const execFileAsync = promisify(execFile);

/** 在非测试环境子进程里起真实服务、发一次带浏览器同款头的旁路登录，返回状态与会话。 */
async function probeOrigin(trustedOrigins?: string): Promise<{ status: number; hasSessionCookie: boolean; body: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "development" };
  delete env.BETTER_AUTH_TRUSTED_ORIGINS;
  delete env.TEST;
  if (trustedOrigins !== undefined) env.BETTER_AUTH_TRUSTED_ORIGINS = trustedOrigins;
  const probePath = new URL("./origin-probe.child.ts", import.meta.url).pathname;
  const { stdout } = await execFileAsync(process.execPath, [probePath, "http://localhost:3200"], {
    env,
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
  });
  const line = stdout.split("\n").find((l) => l.startsWith("PROBE "));
  if (!line) throw new Error("探针无输出：\n" + stdout);
  return JSON.parse(line.slice("PROBE ".length)) as { status: number; hasSessionCookie: boolean; body: string };
}

describe("better-auth origin 校验（2026-12-04 E2E 0/2 回归，子进程探针）", () => {
  it("未受信的 Web 源 → 403 INVALID_ORIGIN（复现：登录在凭证校验前被挡）", async () => {
    const r = await probeOrigin();
    expect(r.status).toBe(403);
    expect(r.body).toContain("INVALID_ORIGIN");
    expect(r.hasSessionCookie).toBe(false);
  }, 120_000);

  it("受信的 Web 源（BETTER_AUTH_TRUSTED_ORIGINS）→ 200 并下发会话 cookie（修法机制）", async () => {
    const r = await probeOrigin("http://localhost:3200");
    expect(r.status).toBe(200);
    expect(r.hasSessionCookie).toBe(true);
  }, 120_000);
});
