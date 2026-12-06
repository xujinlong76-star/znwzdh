/**
 * 安全审计修复 W1 回归测试（2026-12-05，R01/R02/R03/R42/R43/R44/R45/R46/R47/R54/R55/R48/R51）。
 *
 * 真 Fastify 服务 + 真 HTTP fetch（非 inject mock，hijack 路由也要走真实 socket），
 * 临时 SQLite 库；邮件用捕获式假发送器（令牌只经邮件传递）。
 *
 * 注意：better-auth 的按账号限流是进程内 Map（见 auth-better.ts），同一文件内
 * 各用例用不同邮箱隔离；beforeEach 额外清掉限流状态防顺序依赖。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
// /tmp 是 512M tmpfs，常被其他会话占满（2026-12-05 实测 100%）；测试临时库改放
// node_modules/.cache（已 gitignore，不污染工作树），afterAll 清理。
const TMP_ROOT = join(process.cwd(), "node_modules", ".cache", "w1-test");
if (!existsSync(TMP_ROOT)) mkdirSync(TMP_ROOT, { recursive: true });
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { resetLoginFailureStateForTests } from "../src/auth-better.ts";
import type { MailMessage, MailResult, MailTransport } from "@navhub/ai";

const dir = mkdtempSync(join(TMP_ROOT, "navhub-secfix-w1-"));
const captured: MailMessage[] = [];

let ctx: AppContext;
let app: FastifyInstance;
let base: string;

const baseOverrides = {
  mode: "lite" as const,
  embedding: {
    model: "m",
    endpoint: "https://hf-mirror.com",
    dtype: "q8" as const,
    cacheDir: join(dir, "models"),
    dim: 512,
    enabled: false,
  },
  llm: {
    baseUrl: "https://api.deepseek.com",
    apiKey: null,
    model: "deepseek-chat",
    timeoutMs: 3000,
  },
  fetch: {
    timeoutMs: 1000,
    maxBytes: 65536,
    maxRedirects: 1,
    allowPrivateNetworks: false,
    userAgent: "NavHubTest/0.1",
  },
  corsOrigins: ["http://localhost:3000", "http://127.0.0.1:3000"],
};

beforeAll(async () => {
  ctx = await createContext(loadConfig({ ...baseOverrides, sqlitePath: join(dir, "w1.db") }));
  const fakeMail: MailTransport = {
    isConfigured: () => true,
    describe: () => "test://capture",
    sendMail: async (message: MailMessage): Promise<MailResult> => {
      captured.push(message);
      return { ok: true, messageId: "test-" + captured.length };
    },
  };
  (ctx as { mail: MailTransport }).mail = fakeMail;
  app = await buildServer(ctx);
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = "http://127.0.0.1:" + (app.server.address() as AddressInfo).port;
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  resetLoginFailureStateForTests();
});

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return res;
}

async function signIn(email: string, password: string) {
  const res = await post("/api/auth/sign-in/email", { email, password });
  const cookies = res.headers.getSetCookie().map((c) => c.split(";")[0]);
  return { res, cookies, status: res.status };
}

function extractToken(message: MailMessage, label: string): string {
  const match = message.text.match(new RegExp(`${label}[^\\s]*token=([A-Za-z0-9_-]+)`));
  expect(match, `邮件里应包含 ${label} 令牌`).not.toBeNull();
  return match![1];
}

async function registerAndVerify(username: string, email: string, password: string): Promise<string> {
  captured.length = 0;
  const reg = await post("/api/account/register", { username, email, password });
  expect(reg.status, "注册应 201").toBe(201);
  const verifyMsg = captured.find((m) => m.text.includes("verify-email"));
  expect(verifyMsg, "注册应发验证邮件").toBeDefined();
  const token = extractToken(verifyMsg!, "verify-email");
  const verified = await post("/api/account/verify-email", { token });
  expect(verified.status, "邮箱验证应 200").toBe(200);
  const user = await ctx.repo.findUserByEmail(email);
  expect(user).not.toBeNull();
  return user!.id;
}

describe("R01 原生注册已禁", () => {
  it("保留管理员邮箱自注册 → 400（提权路径关闭）", async () => {
    const res = await post("/api/auth/sign-up/email", {
      email: "admin@navhub.local",
      password: "Admin-Self-Reg-123456",
      name: "admin",
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("EMAIL_PASSWORD_SIGN_UP_DISABLED");
  });

  it("普通邮箱原生注册同样 → 400", async () => {
    const res = await post("/api/auth/sign-up/email", {
      email: "native@example.com",
      password: "Native-Self-Reg-123456",
      name: "native",
    });
    expect(res.status).toBe(400);
  });
});

describe("R45/R46/R47/R03 注册→验证→登录全程", () => {
  it("注册双写 user/account 行；未验证登录 403；验证后登录 200 且会话带 sid/issuedAt/Max-Age=7天", async () => {
    const email = "w1-flow@example.com";
    const password = "W1-Flow-Pass-123456";
    captured.length = 0;
    const reg = await post("/api/account/register", { username: "w1flow", email, password });
    expect(reg.status).toBe(201);
    // R45：双写已落库（同一 id、同一哈希）
    const baUser = (await ctx.repo.raw("SELECT id, email, email_verified, password_version FROM user WHERE email = ?", [email]))[0];
    expect(baUser, "user 行应存在").toBeDefined();
    const baAccount = (
      await ctx.repo.raw("SELECT id, account_id, provider_id, password FROM account WHERE user_id = ? AND provider_id = 'credential'", [String(baUser.id)])
    )[0];
    expect(baAccount, "credential account 行应存在").toBeDefined();
    expect(String(baAccount.account_id)).toBe(String(baUser.id));
    const legacy = (await ctx.repo.raw("SELECT password_hash FROM users WHERE id = ?", [String(baUser.id)]))[0];
    expect(String(baAccount.password)).toBe(String(legacy.password_hash));
    expect(Number(baUser.email_verified)).toBe(0);

    // R46：未验证登录 403
    const blocked = await signIn(email, password);
    expect(blocked.status).toBe(403);
    const blockedBody = (await blocked.res.json()) as { code?: string };
    expect(blockedBody.code).toBe("EMAIL_NOT_VERIFIED");

    // 验证后登录 200
    const verifyMsg = captured.find((m) => m.text.includes("verify-email"));
    const token = extractToken(verifyMsg!, "verify-email");
    expect((await post("/api/account/verify-email", { token })).status).toBe(200);
    const baUserAfter = (await ctx.repo.raw("SELECT email_verified FROM user WHERE id = ?", [String(baUser.id)]))[0];
    expect(Number(baUserAfter.email_verified)).toBe(1);

    const ok = await signIn(email, password);
    expect(ok.status).toBe(200);
    const sessionCookie = ok.res.headers.getSetCookie().find((c) => /session/i.test(c)) ?? "";
    expect(sessionCookie).toMatch(/HttpOnly/i);
    // R47：Max-Age = 7 天（604800 秒）
    expect(sessionCookie).toMatch(/Max-Age=604800/);

    // R03：治理端点返回 sid + issuedAt + passwordVersion
    const gs = await fetch(base + "/api/auth/get-session", { headers: { cookie: ok.cookies.join("; ") } });
    expect(gs.status).toBe(200);
    const userId = ((await gs.json()) as { user?: { id?: string } }).user?.id;
    expect(typeof userId).toBe("string");
    const govRes = await fetch(base + "/api/auth-nh/session", {
      headers: { cookie: ok.cookies.join("; "), "x-navhub-subject": userId! },
    });
    expect(govRes.status).toBe(200);
    const gov = (await govRes.json()) as { sid?: unknown; issuedAt?: unknown; passwordVersion?: unknown };
    expect(typeof gov.sid).toBe("string");
    expect(String(gov.sid).length).toBeGreaterThan(0);
    expect(typeof gov.issuedAt).toBe("number");
    expect(gov.passwordVersion).toBe(0);
  });
});

describe("R02 密码重置", () => {
  it("重置后旧口令 401、新口令 200；两表版本同升；旧 better-auth 会话行被删", async () => {
    const email = "w1-reset@example.com";
    const oldPw = "W1-Reset-Old-123456";
    const newPw = "W1-Reset-New-123456";
    const userId = await registerAndVerify("w1reset", email, oldPw);
    const first = await signIn(email, oldPw);
    expect(first.status).toBe(200);
    expect(first.cookies.length).toBeGreaterThan(0);

    captured.length = 0;
    expect((await post("/api/account/forgot-password", { email })).status).toBe(200);
    const resetMsg = captured.find((m) => m.text.includes("reset-password"));
    const token = extractToken(resetMsg!, "reset-password");
    const reset = await post("/api/account/reset-password", { token, password: newPw });
    expect(reset.status).toBe(200);
    const resetBody = (await reset.json()) as { betterAuthSessionsRevoked?: unknown; sessionsRevoked?: unknown };
    expect(resetBody.betterAuthSessionsRevoked).toBe(1);

    // 旧口令 401、新口令 200
    expect((await signIn(email, oldPw)).status).toBe(401);
    expect((await signIn(email, newPw)).status).toBe(200);

    // 两表 password_version 同升到 1
    const usersRow = (await ctx.repo.raw("SELECT password_version FROM users WHERE id = ?", [userId]))[0];
    const baRow = (await ctx.repo.raw("SELECT password_version FROM user WHERE id = ?", [userId]))[0];
    expect(Number(usersRow.password_version)).toBe(1);
    expect(Number(baRow.password_version)).toBe(1);

    // 旧会话 cookie 已失效（get-session 对失效会话返回字面量 null）
    const stale = await fetch(base + "/api/auth/get-session", {
      headers: { cookie: first.cookies.join("; ") },
    });
    const staleBody = (await stale.json()) as { session?: unknown } | null;
    expect(staleBody === null || (staleBody as { session?: unknown }).session == null).toBe(true);
  });
});

describe("R42 lazy rehash 与 90 天硬期限", () => {
  it("legacy 哈希登录成功后立即升级为现代格式；再登录仍 200", async () => {
    const email = "w1-rehash@example.com";
    const password = "W1-Rehash-Pass-123456";
    const created = await ctx.repo.createUserWithPassword({ username: "w1rehash", email, password });
    expect(created.ok).toBe(true);
    const userId = (created as { user: { id: string } }).user.id;
    await ctx.repo.setUserEmailVerified(userId);
    const before = (await ctx.repo.raw("SELECT password FROM account WHERE user_id = ? AND provider_id = 'credential'", [userId]))[0];
    expect(String(before.password).startsWith("scrypt$")).toBe(true);

    expect((await signIn(email, password)).status).toBe(200);
    const after = (await ctx.repo.raw("SELECT password FROM account WHERE user_id = ? AND provider_id = 'credential'", [userId]))[0];
    expect(String(after.password).startsWith("scrypt$")).toBe(false);
    // users 表仍是 legacy 格式（只升级登录读的表）
    const legacyRow = (await ctx.repo.raw("SELECT password_hash FROM users WHERE id = ?", [userId]))[0];
    expect(String(legacyRow.password_hash).startsWith("scrypt$")).toBe(true);
    // 现代格式再登录仍 200
    expect((await signIn(email, password)).status).toBe(200);
  });

  it("legacy 哈希超过 90 天 → 403 LEGACY_PASSWORD_EXPIRED（区别于口令错的 401）", async () => {
    const email = "w1-expired@example.com";
    const password = "W1-Expired-Pass-123456";
    const created = await ctx.repo.createUserWithPassword({ username: "w1expired", email, password });
    expect(created.ok).toBe(true);
    const userId = (created as { user: { id: string } }).user.id;
    await ctx.repo.setUserEmailVerified(userId);
    await ctx.repo.runCount("UPDATE account SET created_at = ? WHERE user_id = ? AND provider_id = 'credential'", [
      Date.now() - 91 * 24 * 60 * 60 * 1000,
      userId,
    ]);
    const res = await signIn(email, password);
    expect(res.status).toBe(403);
    const body = (await res.res.json()) as { code?: string; message?: string };
    expect(body.code).toBe("LEGACY_PASSWORD_EXPIRED");
    expect(body.message ?? "").toContain("重置");
  });
});

describe("R43 按账号限流", () => {
  it("同一账号 5 次错密 401、第 6 次 429、正确口令也被锁；其他账号不受影响", async () => {
    const email = "w1-locked@example.com";
    const password = "W1-Locked-Pass-123456";
    await registerAndVerify("w1locked", email, password);
    const otherEmail = "w1-other@example.com";
    await registerAndVerify("w1other", otherEmail, "W1-Other-Pass-123456");

    for (let i = 0; i < 5; i++) {
      expect((await signIn(email, "wrong-password")).status, `第 ${i + 1} 次错密应 401`).toBe(401);
    }
    const sixth = await signIn(email, "wrong-password");
    expect(sixth.status).toBe(429);
    const locked = await signIn(email, password);
    expect(locked.status).toBe(429);
    // 其他账号不受影响
    expect((await signIn(otherEmail, "W1-Other-Pass-123456")).status).toBe(200);
  });
});

describe("R44 GitHub OAuth 接线与能力探针（无凭证）", () => {
  it("未配凭证时 providers 只有 credentials；sign-in/social github 非 2xx", async () => {
    const res = await fetch(base + "/api/auth/providers");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["credentials"]);
    const social = await post("/api/auth/sign-in/social", {
      provider: "github",
      callbackURL: "http://localhost:3000/",
      disableRedirect: true,
    });
    expect(social.status).toBeGreaterThanOrEqual(400);
  });
});

describe("R54 登出", () => {
  it("登出删 better-auth 会话行 + 吊销 legacy 设备行；旧 cookie 读会话为空", async () => {
    const email = "w1-signout@example.com";
    const password = "W1-Signout-Pass-123456";
    const userId = await registerAndVerify("w1signout", email, password);
    const login = await signIn(email, password);
    expect(login.status).toBe(200);
    const gs = await fetch(base + "/api/auth/get-session", { headers: { cookie: login.cookies.join("; ") } });
    const sid = ((await gs.json()) as { session?: { sid?: string } }).session?.sid;
    expect(typeof sid).toBe("string");
    // 登记一个 legacy 设备行（token = sha256(sid)）
    const sidToken = createHash("sha256").update(sid!).digest("hex");
    await ctx.repo.upsertSessionActivity({
      token: sidToken,
      userId,
      userAgent: "w1-test",
      expiresAt: Date.now() + 86_400_000,
    });
    const out = await post("/api/auth/sign-out", {}, { cookie: login.cookies.join("; ") });
    expect([200, 204]).toContain(out.status);
    // legacy 行已被吊销（hook 是 after 钩子，短暂轮询防竞态）
    let revokedAt: unknown = null;
    for (let i = 0; i < 20; i++) {
      const row = (await ctx.repo.raw("SELECT revoked_at FROM sessions WHERE token = ?", [sidToken]))[0];
      revokedAt = row?.revoked_at;
      if (revokedAt != null) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(revokedAt, "legacy 设备行应在登出后被吊销").not.toBeNull();
    // 旧 cookie 读会话为空（get-session 对失效会话返回字面量 null）
    const stale = await fetch(base + "/api/auth/get-session", {
      headers: { cookie: login.cookies.join("; ") },
    });
    const staleBody = (await stale.json()) as { session?: unknown } | null;
    expect(staleBody === null || (staleBody as { session?: unknown }).session == null).toBe(true);
  });
});

describe("R55 遗留登录端点下线", () => {
  it("POST /api/account/login → 404", async () => {
    const res = await post("/api/account/login", { identifier: "nobody@example.com", password: "x" });
    expect(res.status).toBe(404);
  });
});

describe("R48/R51 配置守卫", () => {
  const OLD_ENV = { ...process.env };

  function restoreEnv() {
    for (const k of Object.keys(process.env)) {
      if (!(k in OLD_ENV)) delete process.env[k];
    }
    for (const [k, v] of Object.entries(OLD_ENV)) {
      if (v !== undefined) process.env[k] = v;
    }
  }

  afterAll(() => restoreEnv());

  it("R51：测试环境缺密钥仍可加载，且不是公开弱默认值", () => {
    const prev = process.env.NAVHUB_SESSION_SECRET;
    try {
      delete process.env.NAVHUB_SESSION_SECRET;
      process.env.NODE_ENV = "test";
      const cfg = loadConfig();
      expect(cfg.sessionSecret).not.toBe("insecure-dev-secret-change-me");
      expect(cfg.sessionSecret.length).toBeGreaterThanOrEqual(32);
    } finally {
      if (prev === undefined) delete process.env.NAVHUB_SESSION_SECRET;
      else process.env.NAVHUB_SESSION_SECRET = prev;
      restoreEnv();
    }
  });

  it("R51：开发环境缺密钥生成一次性随机密钥（两次加载不同，且非公开默认值）", () => {
    const prevSecret = process.env.NAVHUB_SESSION_SECRET;
    const prevNode = process.env.NODE_ENV;
    try {
      delete process.env.NAVHUB_SESSION_SECRET;
      process.env.NODE_ENV = "development";
      const a = loadConfig().sessionSecret;
      const b = loadConfig().sessionSecret;
      expect(a).not.toBe("insecure-dev-secret-change-me");
      expect(a.length).toBeGreaterThanOrEqual(32);
      expect(b).not.toBe(a);
    } finally {
      if (prevSecret === undefined) delete process.env.NAVHUB_SESSION_SECRET;
      else process.env.NAVHUB_SESSION_SECRET = prevSecret;
      if (prevNode === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNode;
      restoreEnv();
    }
  });

  it("R48：生产 + http 公网 publicUrl 拒绝启动；https 与回环放行", () => {
    const prev = {
      NODE_ENV: process.env.NODE_ENV,
      SECRET: process.env.NAVHUB_SESSION_SECRET,
      URL: process.env.NAVHUB_PUBLIC_URL,
      AUTH: process.env.NAVHUB_AUTH_REQUIRED,
      ADMIN: process.env.NAVHUB_ADMIN_TOKEN,
      MAIL: process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK,
    };
    try {
      process.env.NODE_ENV = "production";
      process.env.NAVHUB_SESSION_SECRET = "a-very-strong-production-secret-with-at-least-32-chars!";
      process.env.NAVHUB_ADMIN_TOKEN = "a-very-strong-admin-token-with-at-least-32-chars-ok";
      process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK = "1";
      process.env.NAVHUB_AUTH_REQUIRED = "true";
      process.env.NAVHUB_PUBLIC_URL = "http://example.com";
      expect(() => loadConfig()).toThrow(/https:\/\//);
      process.env.NAVHUB_PUBLIC_URL = "https://example.com";
      expect(() => loadConfig()).not.toThrow();
      process.env.NAVHUB_PUBLIC_URL = "http://localhost:8787";
      expect(() => loadConfig()).not.toThrow();
    } finally {
      if (prev.NODE_ENV === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prev.NODE_ENV;
      if (prev.SECRET === undefined) delete process.env.NAVHUB_SESSION_SECRET;
      else process.env.NAVHUB_SESSION_SECRET = prev.SECRET;
      if (prev.URL === undefined) delete process.env.NAVHUB_PUBLIC_URL;
      else process.env.NAVHUB_PUBLIC_URL = prev.URL;
      if (prev.AUTH === undefined) delete process.env.NAVHUB_AUTH_REQUIRED;
      else process.env.NAVHUB_AUTH_REQUIRED = prev.AUTH;
      if (prev.ADMIN === undefined) delete process.env.NAVHUB_ADMIN_TOKEN;
      else process.env.NAVHUB_ADMIN_TOKEN = prev.ADMIN;
      if (prev.MAIL === undefined) delete process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK;
      else process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK = prev.MAIL;
      restoreEnv();
    }
  });
});

describe("R44 GitHub OAuth 接线（有凭证）", () => {
  let dir2: string;
  let ctx2: AppContext;
  let app2: FastifyInstance;
  let base2: string;
  const OLD_GH = {
    id: process.env.GITHUB_CLIENT_ID,
    secret: process.env.GITHUB_CLIENT_SECRET,
  };

  beforeAll(async () => {
    process.env.GITHUB_CLIENT_ID = "test-github-client-id";
    process.env.GITHUB_CLIENT_SECRET = "test-github-client-secret";
    dir2 = mkdtempSync(join(TMP_ROOT, "navhub-secfix-w1-gh-"));
    ctx2 = await createContext(
      loadConfig({
        ...baseOverrides,
        sqlitePath: join(dir2, "w1-gh.db"),
        embedding: { ...baseOverrides.embedding, cacheDir: join(dir2, "models") },
      }),
    );
    app2 = await buildServer(ctx2);
    await app2.listen({ port: 0, host: "127.0.0.1" });
    base2 = "http://127.0.0.1:" + (app2.server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await app2.close();
    await ctx2.close();
    rmSync(dir2, { recursive: true, force: true });
    if (OLD_GH.id === undefined) delete process.env.GITHUB_CLIENT_ID;
    else process.env.GITHUB_CLIENT_ID = OLD_GH.id;
    if (OLD_GH.secret === undefined) delete process.env.GITHUB_CLIENT_SECRET;
    else process.env.GITHUB_CLIENT_SECRET = OLD_GH.secret;
  });

  it("配凭证时 providers 含 github；sign-in/social 返回 GitHub 授权地址", async () => {
    const res = await fetch(base2 + "/api/auth/providers");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["credentials", "github"]);
    const social = await fetch(base2 + "/api/auth/sign-in/social", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "github", disableRedirect: true }),
      redirect: "manual",
    });
    if (social.status === 200) {
      const payload = (await social.json()) as { url?: string };
      expect(payload.url ?? "").toContain("github.com/login/oauth/authorize");
    } else {
      expect([302, 303]).toContain(social.status);
      expect(social.headers.get("location") ?? "").toContain("github.com/login/oauth/authorize");
    }
  });
});

describe("R31 Origin 校验（gate1 集成补记：回环放行、远端仍拦）", () => {
  it("远端 Origin 写请求 → 403；回环 Origin 不被 R31 拦（落到业务层）", async () => {
    const remote = await post(
      "/api/auth/sign-in/email",
      { email: "r31@example.com", password: "R31-Pass-123456" },
      { Origin: "https://evil.example.com" },
    );
    expect(remote.status).toBe(403);
    expect(((await remote.json()) as { error?: string }).error).toContain("Origin");

    const loopback = await post(
      "/api/auth/sign-in/email",
      { email: "r31@example.com", password: "R31-Pass-123456" },
      { Origin: "http://localhost:3000" },
    );
    // 回环源通过 R31 与 better-auth origin 校验，落到凭据层：用户不存在 → 401
    expect(loopback.status).toBe(401);
  });
});
