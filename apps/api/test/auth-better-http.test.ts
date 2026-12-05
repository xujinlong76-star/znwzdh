/**
 * better-auth 宿主端点实测（真 node:http server + fetch，非 mock）。
 * ADR-0012 P2：sign-up / sign-in / get-session 三步 + fail-closed 两条 +
 * Set-Cookie 属性保真（值脱敏、属性全列）。
 *
 * 2026-12-05 安全修复 R01：原生注册已禁用（disableSignUp），唯一注册入口是
 * 站内 /api/account/register；本文件改用 repo.createUserWithPassword 播种
 * （双写 user/account 行），sign-up 用例改为断言 400。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createContext, loadConfig, type AppContext } from "@navhub/api";
import { createAuthHttpHandler, type AuthHttpHandler } from "../src/routes/auth-better.ts";
import { githubOAuthConfigured } from "../src/auth-better.ts";

let dir: string;
let ctx: AppContext;
let server: Server;
let base: string;
let handler: AuthHttpHandler;

const EMAIL = "p2-verify@example.com";
const PASSWORD = "P2-Verify-Pass-123456";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-auth-better-"));
  ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "auth.db"),
    embedding: { model: "x", endpoint: "x", dtype: "q8", cacheDir: join(dir, "m"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
    fetch: { timeoutMs: 1200, maxBytes: 131072, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest" },
  }));
  handler = await createAuthHttpHandler(ctx);
  // R01/R45：原生注册已禁，播种走站内注册同款写路径（repo 双写 user/account 行），
  // 再标记邮箱已验证（R46：未验证登录 403）。
  const created = await ctx.repo.createUserWithPassword({ username: "P2 Verify", email: EMAIL, password: PASSWORD });
  expect(created.ok).toBe(true);
  expect(await ctx.repo.setUserEmailVerified((created as { user: { id: string } }).user.id)).toBe(true);
  server = createServer((req, res) => {
    void handler.handle(req, res).then((consumed) => {
      if (!consumed && !res.writableEnded) {
        res.writeHead(404);
        res.end("not found");
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("better-auth 端点三步", () => {
  it("R01：原生 sign-up 已禁用（保留管理员邮箱也不行）→ 400", async () => {
    const res = await fetch(base + "/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@navhub.local", password: PASSWORD, name: "admin" }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("EMAIL_PASSWORD_SIGN_UP_DISABLED");
    // eslint-disable-next-line no-console
    console.log("@@AUTH@@ SIGN_UP_DISABLED=400 code=" + body.code);
  });

  it("sign-in 200 并下发会话 cookie", async () => {
    const res = await fetch(base + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => /session/i.test(c))).toBe(true);
    // 记录 cookie 供后续用例（仅本文件内存，不打印）
    signInCookies.push(...setCookies.map((c) => c.split(";")[0]));
    // eslint-disable-next-line no-console
    console.log("@@AUTH@@ SIGN_IN=200 cookie_names=" + signInCookies.map((c) => c.split("=")[0]).join(","));
  });

  it("get-session 用 sign-in cookie 拿到会话", async () => {
    expect(signInCookies.length).toBeGreaterThan(0);
    const res = await fetch(base + "/api/auth/get-session", {
      headers: { cookie: signInCookies.join("; ") },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body?.user?.email).toBe(EMAIL);
    // eslint-disable-next-line no-console
    console.log("@@AUTH@@ GET_SESSION=200 email_match=true");
  });
});

const signInCookies: string[] = [];

describe("fail-closed", () => {
  it("错密码不发会话（sign-in 401，无 Set-Cookie session）", async () => {
    const res = await fetch(base + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: EMAIL, password: "wrong-password" }),
    });
    expect(res.status).toBe(401);
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => /session_token/i.test(c))).toBe(false);
    // eslint-disable-next-line no-console
    console.log("@@AUTH@@ WRONG_PASSWORD=401 no_session_cookie=true");
  });

  it("无 cookie 读会话 → /api/auth-nh/session 返回 401", async () => {
    const res = await fetch(base + "/api/auth-nh/session", {
      headers: { "x-navhub-subject": "user-" + EMAIL },
    });
    expect(res.status).toBe(401);
    // eslint-disable-next-line no-console
    console.log("@@AUTH@@ NO_COOKIE_SESSION=401");
  });

  it("串号（subject ≠ session.user.id）→ 401", async () => {
    expect(signInCookies.length).toBeGreaterThan(0);
    const res = await fetch(base + "/api/auth-nh/session", {
      headers: { cookie: signInCookies.join("; "), "x-navhub-subject": "attacker-subject" },
    });
    expect(res.status).toBe(401);
    // eslint-disable-next-line no-console
    console.log("@@AUTH@@ SUBJECT_MISMATCH=401");
  });

  it("401 响应体不含 email/name（匿名不泄露用户字段）", async () => {
    // 无 cookie + 带一个伪 subject，确认失败响应体只有 error，不携带任何用户字段
    const res = await fetch(base + "/api/auth-nh/session", {
      headers: { "x-navhub-subject": "attacker-subject" },
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body)).not.toContain("email");
    expect(Object.keys(body)).not.toContain("name");
    expect(Object.keys(body)).not.toContain("userId");
    expect(JSON.stringify(body)).not.toContain(EMAIL);
    // eslint-disable-next-line no-console
    console.log("@@AUTH@@ 401_BODY_NO_PII=true fields=" + Object.keys(body).join(","));
  });
});

describe("治理端点成功路径（email/name 契约补充）", () => {
  it("带正确 cookie + subject → 200，返回 userId/email/name/sid/issuedAt/passwordVersion", async () => {
    expect(signInCookies.length).toBeGreaterThan(0);
    // 先从 get-session 拿真实 user.id 作为 subject（防串号校验要求相等）
    const gs = await fetch(base + "/api/auth/get-session", {
      headers: { cookie: signInCookies.join("; ") },
    });
    const gsb = (await gs.json()) as any;
    const userId = gsb?.user?.id as string;
    expect(typeof userId).toBe("string");

    const res = await fetch(base + "/api/auth-nh/session", {
      headers: { cookie: signInCookies.join("; "), "x-navhub-subject": userId },
    });
    expect(res.status).toBe(200);
    const gov = (await res.json()) as Record<string, unknown>;
    expect(gov.userId).toBe(userId);
    expect(gov.email).toBe(EMAIL); // 管理员白名单判定输入
    expect(gov.name).toBe("P2 Verify");
    expect(typeof gov.passwordVersion).toBe("number");
    // email 部分脱敏打印（不打印完整）
    const masked = EMAIL.replace(/^(.{2}).*(@.*)$/, "$1***$2");
    // eslint-disable-next-line no-console
    console.log("@@AUTH@@ GOV_200 userId_match=true email=" + masked + " name_present=true");
  });
});

describe("登录方式探测 /api/auth/providers（DS1204-A1）", () => {
  it("GET 返回 200 且含 credentials（修复前 better-auth 恒 404，GitHub 入口永远显示未配置）", async () => {
    const res = await fetch(base + "/api/auth/providers");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, { id?: string }>;
    expect(body.credentials?.id).toBe("credentials");
    // github 是否出现必须与 socialProviders 挂载判定一致（同一函数）
    expect(Boolean(body.github)).toBe(githubOAuthConfigured());
  });

  it("githubOAuthConfigured：env 缺失/占位 → false，齐备 → true", () => {
    expect(githubOAuthConfigured({})).toBe(false);
    expect(githubOAuthConfigured({ GITHUB_CLIENT_ID: "x" })).toBe(false);
    expect(
      githubOAuthConfigured({
        GITHUB_CLIENT_ID: "your-github-client-id",
        GITHUB_CLIENT_SECRET: "your-github-client-secret",
      }),
    ).toBe(false);
    expect(
      githubOAuthConfigured({ GITHUB_CLIENT_ID: "real-id", GITHUB_CLIENT_SECRET: "real-secret" }),
    ).toBe(true);
  });

  it("非 GET → 405", async () => {
    const res = await fetch(base + "/api/auth/providers", { method: "POST" });
    expect(res.status).toBe(405);
  });
});
