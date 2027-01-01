/**
 * DS1204-A7 复现：UI 注册（/api/account/register 写旧 users 表）后，
 * UI 登录（better-auth /api/auth/sign-in/email 读 user/account 表）
 * 必须能用同一组凭据登进来。修复前：注册只写旧表，新用户恒 401。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import type { MailMessage, MailResult, MailTransport } from "@navhub/ai";

const dir = mkdtempSync(join(tmpdir(), "navhub-bridge-"));
const base = {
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
    apiKey: "",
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
  corsOrigins: ["*"],
};

let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
const captured: MailMessage[] = [];

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({ ...base, sqlitePath: join(dir, "bridge.db") }),
  );
  const fakeMail: MailTransport = {
    isConfigured: () => true,
    describe: () => "test://capture",
    sendMail: async (message: MailMessage): Promise<MailResult> => {
      captured.push(message);
      return { ok: true, messageId: "test-bridge" };
    },
  };
  (ctx as { mail: MailTransport }).mail = fakeMail;
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("注册→登录桥（DS1204-A7）", () => {
  // R01（2026-12-05 安全审计）后 requireEmailVerification=true：未验证邮箱
  // sign-in 恒 403。桥的断言不变（注册凭据能登录），但须先走完验证邮件一步
  // ——这也是真实用户路径。
  async function verifyEmailFromMail(): Promise<void> {
    const verifyMsg = captured.find((m) => m.text.includes("verify-email"));
    expect(verifyMsg, "注册应发验证邮件").toBeDefined();
    const match = verifyMsg!.text.match(/verify-email[^\s]*token=([A-Za-z0-9_-]+)/);
    expect(match, "验证邮件应含 token").not.toBeNull();
    const verified = await app.inject({
      method: "POST",
      url: "/api/account/verify-email",
      payload: { token: match![1] } as never,
    });
    expect(verified.statusCode).toBe(200);
  }

  const post = (url: string, payload: Record<string, string>) =>
    app.inject({ method: "POST", url, payload });
  const signInPath = "/api/auth/sign-in/email";
  const resendPath = "/api/account/resend-verification";
  const password = "Retention-Test-2027!";

  async function register(username: string, email: string, callbackUrl = "/favorites") {
    captured.length = 0;
    const res = await post("/api/account/register", { username, email, password, callbackUrl });
    expect(res.statusCode).toBe(201);
    expect(captured).toHaveLength(1);
    return res.json().user.id as string;
  }

  it("M3-1：验证后用原大小写用户名登录，响应不回显邮箱，cookie 可读取同一主体的治理会话", async () => {
    const username = "访客Alice";
    const email = "guest-login@example.com";
    const userId = await register(username, email);
    await verifyEmailFromMail();
    const login = await post(signInPath, { email: username, password });
    expect(login.statusCode).toBe(200);
    expect(login.body).not.toContain(email);
    const cookie = login.cookies.find((c) => c.name.endsWith("session_token"));
    expect(cookie?.httpOnly).toBe(true);
    const session = await app.inject({
      method: "GET", url: "/api/auth-nh/session",
      headers: { cookie: `${cookie!.name}=${cookie!.value}` },
    });
    expect(session.statusCode).toBe(200);
    expect(session.json()).toMatchObject({ userId, sid: expect.any(String), passwordVersion: 0 });
  });

  it("M3-1：未验证用户名仍拒登；重发共用冷却与轮换，未知用户名/邮箱与真实重发响应一致", async () => {
    const username = "GuestResend";
    const email = "guest-resend@example.com";
    const id = await register(username, email);
    const blocked = await post(signInPath, { identifier: username, password });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe("EMAIL_NOT_VERIFIED");
    expect(blocked.body).not.toContain(email);
    expect(blocked.cookies).toHaveLength(0);

    const unknown = await post(resendPath, { email: "absent@example.com" });
    expect(unknown.statusCode).toBe(200);
    expect((await post(resendPath, { identifier: "AbsentGuest" })).body).toBe(unknown.body);
    expect((await post(resendPath, { email: username })).body).toBe(unknown.body);
    expect(captured).toHaveLength(1);
    await ctx.repo.run("UPDATE auth_tokens SET created_at = created_at - 120000 WHERE user_id = ?", [id]);
    const sent = await post(resendPath, { identifier: username, callbackUrl: "/favorites" });
    expect(sent.statusCode).toBe(200);
    expect(sent.body).toBe(unknown.body);
    expect(sent.body).not.toContain(email);
    expect(captured).toHaveLength(2);
    expect(captured[1].to).toBe(email);
    const link = new URL(captured[1].text.match(/https?:\/\/\S+/)![0]);
    expect(link.searchParams.get("callbackUrl")).toBe("/favorites");
    expect(link.searchParams.has("email")).toBe(false);
    expect((await post("/api/account/verify-email", { token: link.searchParams.get("token")! })).statusCode).toBe(200);
    expect((await post(signInPath, { identifier: username, password })).statusCode).toBe(200);
  });

  it("M3-1：不存在的用户名、未知邮箱和真实账号错密均为相同的 401，无 cookie", async () => {
    const email = "guest-wrong@example.com";
    await register("GuestWrong", email);
    await verifyEmailFromMail();
    const wrong = await post(signInPath, { email, password: "incorrect" });
    expect(wrong.statusCode).toBe(401);
    for (const identifier of ["GuestWrong", "UnknownGuest", "unknown@example.com", "guestwrong"]) {
      const res = await post(signInPath, { email: identifier, password: identifier === "GuestWrong" ? "incorrect" : password });
      expect(res.statusCode).toBe(401);
      expect(res.body).toBe(wrong.body);
      expect(res.cookies).toHaveLength(0);
    }
  });

  it("M3-1：用户名、邮箱交替错密共用锁；用户名锁定响应带真实 Retry-After", async () => {
    const username = "GuestLock";
    const email = "guest-lock@example.com";
    await register(username, email);
    await verifyEmailFromMail();
    for (const account of [username, email, username, email, username]) {
      expect((await post(signInPath, { email: account, password: "incorrect" })).statusCode).toBe(401);
    }
    const locked = await post(signInPath, { identifier: username, password });
    expect(locked.statusCode).toBe(429);
    expect(Number(locked.headers["retry-after"])).toBeGreaterThan(0);
    expect(locked.body).not.toContain(email);
    expect((await post(signInPath, { email, password })).statusCode).toBe(429);
  });

  it("M3-1：注册验证邮件保留站内路径及已有邮箱，拒绝归一化后以 // 开头的路径", async () => {
    const callbackUrl = "/collections/abc?tab=1&sort=new#top";
    const email = "guest+link@example.com";
    await register("GuestLink", email, callbackUrl);
    const link = new URL(captured[0].text.match(/https?:\/\/\S+/)![0]);
    expect(link.searchParams.get("callbackUrl")).toBe(callbackUrl);
    expect(link.searchParams.get("email")).toBe(email);
    await register("GuestUnsafe", "unsafe@example.com", "/x/..//outside.example");
    expect(captured[0].text).not.toContain("outside.example");
  });

  it("经 /api/account/register 注册的用户能用 better-auth 登录并拿到会话", async () => {
    const email = "bridge-probe@example.com";
    const password = "Bridge-Probe-2026!";
    captured.length = 0;
    const reg = await app.inject({
      method: "POST",
      url: "/api/account/register",
      payload: { username: "桥探针", email, password } as never,
    });
    expect(reg.statusCode).toBe(201);
    await verifyEmailFromMail();

    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      payload: { email, password } as never,
    });
    expect(signIn.statusCode).toBe(200);
    const body = JSON.parse(signIn.body) as { token?: string; user?: { email?: string } };
    expect(body.token).toBeTruthy();
    expect(body.user?.email).toBe(email);

    const cookie = signIn.headers["set-cookie"];
    expect(cookie).toBeTruthy();
    const session = await app.inject({
      method: "GET",
      url: "/api/auth/get-session",
      headers: { cookie: Array.isArray(cookie) ? cookie.join("; ") : String(cookie) },
    });
    expect(session.statusCode).toBe(200);
    const sessBody = JSON.parse(session.body) as { user?: { email?: string } } | null;
    expect(sessBody?.user?.email).toBe(email);
  });

  it("重置密码后 better-auth 登录认新密码、不认旧密码", async () => {
    const email = "bridge-reset@example.com";
    const oldPassword = "Bridge-Old-2026!";
    const newPassword = "Bridge-New-2026!";
    captured.length = 0;
    const reg = await app.inject({
      method: "POST",
      url: "/api/account/register",
      payload: { username: "桥重置", email, password: oldPassword } as never,
    });
    expect(reg.statusCode).toBe(201);
    await verifyEmailFromMail();
    captured.length = 0;

    const forgot = await app.inject({
      method: "POST",
      url: "/api/account/forgot-password",
      payload: { email } as never,
    });
    expect(forgot.statusCode).toBe(200);
    const mail = captured[captured.length - 1];
    const match = mail.text.match(/token=([A-Za-z0-9_-]+)/);
    expect(match, "重置邮件应含 token").not.toBeNull();
    const reset = await app.inject({
      method: "POST",
      url: "/api/account/reset-password",
      payload: { token: match![1], password: newPassword } as never,
    });
    expect(reset.statusCode).toBe(200);

    const oldSignIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      payload: { email, password: oldPassword } as never,
    });
    expect(oldSignIn.statusCode).toBe(401);

    const newSignIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      payload: { email, password: newPassword } as never,
    });
    expect(newSignIn.statusCode).toBe(200);
  });
});
