/**
 * E2E admin 播种守卫（fix/admin-seed-e2e-1205）。
 *
 * 背景：better-auth 迁移后空库无 admin 账号播种，登录页「以管理员身份一键进入」
 * 恒 401，admin-* E2E 24 条必败烧重试。修复 = env 门控播种（仅显式开关开启时），
 * 生产默认关、绝不引入默认账号。
 *
 * 本守卫两层：
 *  1. 计划判定（纯函数）：无开关 / 无口令 / 生产环境 → 一律不播种。
 *  2. 真实链路（真 node:http + fetch）：开关开启时 handler 构造即播种，
 *     sign-in 200、get-session 邮箱命中、auth-nh/session 200 且 sid 存在；
 *     开关关闭时 sign-in 401 且 user 表无该行。
 * 旧代码证伪：播种模块不存在时本文件导入即失败；即便只看链路断言，
 * 旧 handler 在开关开启下 sign-in 仍 401（复现脚本 repro-admin-seed.mjs 实测）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createContext, loadConfig, type AppContext } from "@navhub/api";
import { createAuthHttpHandler, type AuthHttpHandler } from "../src/routes/auth-better.ts";
import { E2E_ADMIN_EMAIL, resolveAdminSeedPlan } from "../src/admin-seed.ts";

const SEED_PASSWORD = "Guard-Seed-Pass-123456";

describe("播种计划判定（生产默认关）", () => {
  it("无开关 → 不播种", () => {
    const plan = resolveAdminSeedPlan({});
    expect(plan.enabled).toBe(false);
  });

  it("开关开但无口令 → 不播种", () => {
    const plan = resolveAdminSeedPlan({ NAVHUB_E2E_ADMIN_SEED: "1" });
    expect(plan.enabled).toBe(false);
  });

  it("生产环境（NODE_ENV=production）即便开关+口令齐全 → 不播种", () => {
    const plan = resolveAdminSeedPlan({
      NAVHUB_E2E_ADMIN_SEED: "1",
      NAVHUB_E2E_ADMIN_PASSWORD: SEED_PASSWORD,
      NODE_ENV: "production",
    });
    expect(plan.enabled).toBe(false);
  });

  it("生产构建 E2E（NAVHUB_E2E_PROD=1）显式开启 → 播种", () => {
    const plan = resolveAdminSeedPlan({
      NAVHUB_E2E_ADMIN_SEED: "1",
      NAVHUB_E2E_ADMIN_PASSWORD: SEED_PASSWORD,
      NODE_ENV: "production",
      NAVHUB_E2E_PROD: "1",
    });
    expect(plan.enabled).toBe(true);
  });

  it("开关+口令+非生产 → 播种，邮箱为管理员固定身份", () => {
    const plan = resolveAdminSeedPlan({
      NAVHUB_E2E_ADMIN_SEED: "1",
      NAVHUB_E2E_ADMIN_PASSWORD: SEED_PASSWORD,
      NODE_ENV: "development",
    });
    expect(plan.enabled).toBe(true);
    expect(plan.email).toBe(E2E_ADMIN_EMAIL);
    expect(E2E_ADMIN_EMAIL).toBe("admin@navhub.local");
  });
});

interface Stack {
  dir: string;
  ctx: AppContext;
  server: Server;
  base: string;
}

async function bootStack(port: number, seed: boolean): Promise<Stack> {
  // 固定端口在 CI 并行分片里会撞上残留占用（EADDRINUSE 实测）：撞端口时
  // 换下一个端口整栈重试（publicUrl 须在 createContext 前定版，故整段重试）。
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      return await bootStackOnce(port + attempt, seed);
    } catch (err) {
      lastError = err;
      if ((err as { code?: string })?.code !== "EADDRINUSE") throw err;
    }
  }
  throw lastError;
}

async function bootStackOnce(port: number, seed: boolean): Promise<Stack> {
  const saved = {
    seed: process.env.NAVHUB_E2E_ADMIN_SEED,
    password: process.env.NAVHUB_E2E_ADMIN_PASSWORD,
    publicUrl: process.env.NAVHUB_PUBLIC_URL,
  };
  process.env.NAVHUB_PUBLIC_URL = "http://127.0.0.1:" + port;
  if (seed) {
    process.env.NAVHUB_E2E_ADMIN_SEED = "1";
    process.env.NAVHUB_E2E_ADMIN_PASSWORD = SEED_PASSWORD;
  } else {
    delete process.env.NAVHUB_E2E_ADMIN_SEED;
    delete process.env.NAVHUB_E2E_ADMIN_PASSWORD;
  }
  try {
    const dir = mkdtempSync(join(tmpdir(), "navhub-admin-seed-"));
    const ctx = await createContext(loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "auth.db"),
      embedding: { model: "x", endpoint: "x", dtype: "q8", cacheDir: join(dir, "m"), dim: 512, enabled: false },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
      fetch: { timeoutMs: 1200, maxBytes: 131072, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest" },
    }));
    const handler: AuthHttpHandler = await createAuthHttpHandler(ctx);
    const server = createServer((req, res) => {
      void handler.handle(req, res).then((consumed) => {
        if (!consumed && !res.writableEnded) { res.writeHead(404); res.end("nf"); }
      });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.removeListener("error", reject);
          resolve();
        });
      });
    } catch (err) {
      await ctx.close().catch(() => {});
      throw err;
    }
    return { dir, ctx, server, base: "http://127.0.0.1:" + port };
  } finally {
    if (saved.seed === undefined) delete process.env.NAVHUB_E2E_ADMIN_SEED; else process.env.NAVHUB_E2E_ADMIN_SEED = saved.seed;
    if (saved.password === undefined) delete process.env.NAVHUB_E2E_ADMIN_PASSWORD; else process.env.NAVHUB_E2E_ADMIN_PASSWORD = saved.password;
    if (saved.publicUrl === undefined) delete process.env.NAVHUB_PUBLIC_URL; else process.env.NAVHUB_PUBLIC_URL = saved.publicUrl;
  }
}

async function signIn(base: string, email: string, password: string) {
  return fetch(base + "/api/auth/sign-in/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ email, password }),
  });
}

describe("播种关闭：空库无默认账号", () => {
  let stack: Stack;
  beforeAll(async () => { stack = await bootStack(46701, false); });
  afterAll(async () => {
    await new Promise<void>((r) => stack.server.close(() => r()));
    await stack.ctx.close();
    rmSync(stack.dir, { recursive: true, force: true });
  });

  it("sign-in 401 且 user 表无 admin 行", async () => {
    const res = await signIn(stack.base, E2E_ADMIN_EMAIL, SEED_PASSWORD);
    expect(res.status).toBe(401);
    const rows = await stack.ctx.repo.raw('SELECT COUNT(*) AS n FROM "user" WHERE email = ?', [E2E_ADMIN_EMAIL]);
    expect(Number(rows[0].n)).toBe(0);
  });
});

describe("播种开启：admin 旁路登录全链可用", () => {
  let stack: Stack;
  beforeAll(async () => { stack = await bootStack(46702, true); });
  afterAll(async () => {
    await new Promise<void>((r) => stack.server.close(() => r()));
    await stack.ctx.close();
    rmSync(stack.dir, { recursive: true, force: true });
  });

  it("sign-in 200、get-session 邮箱命中、auth-nh/session 200 且 sid 存在", async () => {
    const res = await signIn(stack.base, E2E_ADMIN_EMAIL, SEED_PASSWORD);
    expect(res.status).toBe(200);
    const cookies = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    expect(cookies.length).toBeGreaterThan(0);

    const gs = await fetch(stack.base + "/api/auth/get-session", { headers: { cookie: cookies } });
    expect(gs.status).toBe(200);
    const body = (await gs.json()) as any;
    expect(body?.user?.email).toBe(E2E_ADMIN_EMAIL);
    expect(typeof body?.session?.sid).toBe("string");
    expect(body.session.sid.length).toBeGreaterThan(0);

    const nh = await fetch(stack.base + "/api/auth-nh/session", {
      headers: { cookie: cookies, "x-navhub-subject": body.user.id },
    });
    expect(nh.status).toBe(200);
    const gov = (await nh.json()) as any;
    expect(gov.email).toBe(E2E_ADMIN_EMAIL);
    expect(gov.provider).toBe("credential");
  });

  it("错口令仍 401（播种不等于放行任意口令）", async () => {
    const res = await signIn(stack.base, E2E_ADMIN_EMAIL, "wrong-password");
    expect(res.status).toBe(401);
  });

  it("account 表为 credential 提供方（better-auth 正规行）", async () => {
    const rows = await stack.ctx.repo.raw(
      'SELECT a.provider_id AS pid FROM account a JOIN "user" u ON u.id = a.user_id WHERE u.email = ?',
      [E2E_ADMIN_EMAIL],
    );
    expect(rows.length).toBe(1);
    expect(rows[0].pid).toBe("credential");
  });
});
