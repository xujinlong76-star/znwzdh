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
