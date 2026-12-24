/**
 * 账号生命周期 API 测试（注册 / 验证 / 登录 / 找回 / 重置）。
 *
 * 邮件投递在测试里用「捕获式假发送器」替代：真实 SMTP 不可用于单测，
 * 而验证/重置令牌只出现在邮件正文里，必须捕获才能驱动后续流程。
 * 这同时验证了「令牌只经邮件传递、库里只存哈希」的链路。
 *
 * 改钉（2026-12-07 用户决策）：旧登录路由 POST /api/account/login 已于
 * 2026-12-04 下线（提交 1e06a81e），现行登录走 better-auth
 * POST /api/auth/sign-in/email；本文件登录断言已改钉到该口径
 * （注册后先走验证邮件，因 requireEmailVerification=true，未验证登录恒 403）。
 * 暂不移植 429 包络，契约以后单独立项。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import type { MailMessage, MailResult, MailTransport } from "@navhub/ai";
import { isValidRegisterEmail } from "../src/routes/account.ts";

const dir = mkdtempSync(join(tmpdir(), "navhub-account-"));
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
  corsOrigins: ["*"],
};

let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
/** 捕获到的邮件（用于取出验证/重置令牌） */
const captured: MailMessage[] = [];

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({ ...base, sqlitePath: join(dir, "account.db") }),
  );
  // 覆盖邮件发送器：捕获正文，返回成功（不发真实邮件）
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
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

/** 从捕获邮件里提取 URL 中的 token 参数 */
function extractToken(message: MailMessage, label: string): string {
  const match = message.text.match(
    new RegExp(`${label}[^\\s]*token=([A-Za-z0-9_-]+)`),
  );
  expect(match, `邮件里应包含 ${label} 令牌`).not.toBeNull();
  return match![1];
}

async function post(url: string, payload: unknown) {
  return app.inject({ method: "POST", url, payload: payload as never });
}

/** better-auth 登录（现行口径）：POST /api/auth/sign-in/email */
async function signIn(email: string, password: string) {
  return post("/api/auth/sign-in/email", { email, password });
}

/** 用捕获邮件里的验证令牌激活账号（未验证登录恒 403，见桥接测试） */
async function verifyEmailFromMail(email: string) {
  const verifyMsg = captured.find(
    (m) => m.to === email && m.text.includes("verify-email"),
  );
  expect(verifyMsg, `注册应给 ${email} 发验证邮件`).toBeDefined();
  const token = extractToken(verifyMsg!, "verify-email");
  expect((await post("/api/account/verify-email", { token })).statusCode).toBe(200);
}

describe("账号生命周期 API", () => {
  it("注册成功并发送验证邮件", async () => {
    captured.length = 0;
    const res = await post("/api/account/register", {
      username: "alice",
      email: "alice@example.com",
      password: "S3cret-Passw0rd!",
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.user.email).toBe("alice@example.com");
    expect(captured).toHaveLength(1);
    expect(captured[0].to).toBe("alice@example.com");
    expect(captured[0].text).toContain("验证");
  });

  it("账号-G3 注册三态：已配置且发送成功 → emailVerification=sent + 原文案（对照）", async () => {
    const res = await post("/api/account/register", {
      username: "sent186", email: "sent186@example.com", password: "Sent186Pass123!",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().emailVerification).toBe("sent");
    expect(res.json().message).toContain("查收");
  });

  it("账号-G3 注册三态：已配置但发送失败 → send_failed 文案，不谎报查收", async () => {
    const originalMail = ctx.mail;
    (ctx as { mail: MailTransport }).mail = {
      isConfigured: () => true,
      describe: () => "test://failing186",
      sendMail: async () => ({ ok: false, error: "smtp down" }),
    };
    try {
      const res = await post("/api/account/register", {
        username: "failreg186", email: "failreg186@example.com", password: "FailReg186Pass123!",
      });
      expect(res.statusCode).toBe(201);
      expect(res.json().emailVerification).toBe("send_failed");
      expect(res.json().message).not.toContain("请查收");
      expect(res.json().message).toContain("发送失败");
    } finally {
      (ctx as { mail: MailTransport }).mail = originalMail;
    }
  });

  it("重复注册返回 409，且不泄露「是用户名还是邮箱被占用」（防枚举 S-6）", async () => {
    const byEmail = await post("/api/account/register", {
      username: "alice2",
      email: "alice@example.com",
      password: "S3cret-Passw0rd!",
    });
    expect(byEmail.statusCode).toBe(409);
    // 2026-11-06：旧断言 toContain("邮箱") 依赖精确冲突文案，那是账号存在性 oracle。
    // 现在 username_taken / email_taken 统一同一文案，响应体除 requestId 外逐字节一致。
    const byName = await post("/api/account/register", {
      username: "alice",
      email: "brand-new@example.com",
      password: "S3cret-Passw0rd!",
    });
    expect(byName.statusCode).toBe(409);
    // DS1204-B4：统一错误包络带 per-request 的 requestId，逐字节比较须先剥离它——
    // requestId 是随机值，不携带「哪个标识被占用」的信息，不构成枚举 oracle；
    // 剥离后其余字节（error/code/message/retryable/ok）必须全等，防枚举语义不变。
    const stripRequestId = (raw: string) => {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      expect(typeof parsed.requestId).toBe("string");
      delete parsed.requestId;
      return JSON.stringify(parsed);
    };
    expect(stripRequestId(byName.body)).toBe(stripRequestId(byEmail.body));
  });

  it("弱密码返回 400", async () => {
    const res = await post("/api/account/register", {
      username: "weak",
      email: "weak@example.com",
      password: "123",
    });
    expect(res.statusCode).toBe(400);
  });

  it("邮箱验证：用邮件里的令牌激活账号", async () => {
    captured.length = 0;
    await post("/api/account/register", {
      username: "bob",
      email: "bob@example.com",
      password: "S3cret-Passw0rd!",
    });
    const token = extractToken(captured[0], "verify-email");

    const res = await post("/api/account/verify-email", { token });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);

    const user = await ctx.repo.findUserByEmail("bob@example.com");
    expect(user?.emailVerified).toBe(true);
  });

  it("邮箱验证：令牌一次性，重复使用失败", async () => {
    captured.length = 0;
    await post("/api/account/register", {
      username: "carol",
      email: "carol@example.com",
      password: "S3cret-Passw0rd!",
    });
    const token = extractToken(captured[0], "verify-email");
    expect(
      (await post("/api/account/verify-email", { token })).statusCode,
    ).toBe(200);
    expect(
      (await post("/api/account/verify-email", { token })).statusCode,
    ).toBe(400);
  });

  it("注册：单字符 TLD 不是真实邮箱", async () => {
    const res = await post("/api/account/register", {
      username: "tld",
      email: "a@b.c",
      password: "S3cret-Passw0rd!",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("邮箱格式");
  });

  it("登录：同一标识连续失败 5 次后锁定，正确口令也回 429", async () => {
    await post("/api/account/register", {
      username: "locky",
      email: "locky@example.com",
      password: "S3cret-Passw0rd!",
    });
    // 改钉 2026-12-07：旧 /api/account/login 已下线；锁定是 better-auth R43 锁
    // （5 次/15 分钟，按口令哈希键，见 auth-better.ts），状态码口径不变。
    await verifyEmailFromMail("locky@example.com");
    for (let i = 0; i < 5; i++) {
      const bad = await signIn("locky@example.com", "wrong");
      expect(bad.statusCode).toBe(401);
    }
    const locked = await signIn("locky@example.com", "S3cret-Passw0rd!");
    expect(locked.statusCode).toBe(429);
  });

  it("注册：单字符 TLD 不是真实邮箱", async () => {
    const res = await post("/api/account/register", {
      username: "tld",
      email: "a@b.c",
      password: "S3cret-Passw0rd!",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("邮箱格式");
  });

  // 注：锁定用例只保留一份。登录失败计数是进程内共享状态（现行口径见
  // auth-better.ts R43 锁：按口令哈希键，5 次/15 分钟），同一账号的第二份
  // 相同用例会在第一次错误登录时就拿到 429，永远跑不绿——不是生产行为错了，
  // 是用例被粘贴重复了（2026-11-15 删重复）。

  it("登录：正确口令返回用户，错误口令 401", async () => {
    await post("/api/account/register", {
      username: "dave",
      email: "dave@example.com",
      password: "S3cret-Passw0rd!",
    });
    await verifyEmailFromMail("dave@example.com");
    const ok = await signIn("dave@example.com", "S3cret-Passw0rd!");
    expect(ok.statusCode).toBe(200);
    expect(ok.json().token).toBeTruthy();
    expect(ok.json().user.email).toBe("dave@example.com");

    const bad = await signIn("dave@example.com", "wrong");
    expect(bad.statusCode).toBe(401);

    const missing = await signIn("nobody@example.com", "x");
    expect(missing.statusCode).toBe(401);
  });

  // 登录成功审计已补回（better-auth 会话创建钩子，best-effort）：审计写失败
  // 不否决已成立的登录。本用例同时守登录成功响应形状（token + user.email）。
  it("登录：成功审计 reject 是 best-effort，正确口令仍登录成功", async () => {
    await post("/api/account/register", {
      username: "audit-login",
      email: "audit-login@example.com",
      password: "S3cret-Passw0rd!",
    });
    await verifyEmailFromMail("audit-login@example.com");
    const auditSpy = vi.spyOn(ctx.repo, "audit").mockRejectedValueOnce(new Error("audit unavailable"));
    let res: Awaited<ReturnType<typeof signIn>>;
    try {
      res = await signIn("audit-login@example.com", "S3cret-Passw0rd!");
      expect(auditSpy).toHaveBeenCalledWith(expect.objectContaining({ action: "account.login" }));
    } finally {
      auditSpy.mockRestore();
    }
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      token: expect.any(String),
      user: { email: "audit-login@example.com" },
    });
  });

  it("忘记密码：无论邮箱是否存在都返回同一文案", async () => {
    captured.length = 0;
    const existing = await post("/api/account/forgot-password", {
      email: "dave@example.com",
    });
    const unknown = await post("/api/account/forgot-password", {
      email: "ghost@example.com",
    });
    expect(existing.statusCode).toBe(200);
    expect(unknown.statusCode).toBe(200);
    expect(existing.json().message).toBe(unknown.json().message);
    // 只有已注册邮箱会真实发信
    expect(captured).toHaveLength(1);
    expect(captured[0].to).toBe("dave@example.com");
  });

  it("重置密码：用邮件令牌设置新密码后可登录", async () => {
    captured.length = 0;
    await post("/api/account/register", {
      username: "erin",
      email: "erin@example.com",
      password: "OldPassw0rd!",
    });
    await verifyEmailFromMail("erin@example.com");
    await post("/api/account/forgot-password", { email: "erin@example.com" });
    const resetMsg = captured.find((m) => m.text.includes("reset-password"));
    expect(resetMsg).toBeDefined();
    const token = extractToken(resetMsg!, "reset-password");

    const res = await post("/api/account/reset-password", {
      token,
      password: "NewPassw0rd!",
    });
    expect(res.statusCode).toBe(200);

    const login = await signIn("erin@example.com", "NewPassw0rd!");
    expect(login.statusCode).toBe(200);

    const oldLogin = await signIn("erin@example.com", "OldPassw0rd!");
    expect(oldLogin.statusCode).toBe(401);
  });

  it("重置密码：吊销该用户全部会话并返回 sessionsRevoked", async () => {
    captured.length = 0;
    await post("/api/account/register", {
      username: "gail",
      email: "gail@example.com",
      password: "OldPassw0rd!",
    });
    // 先给该用户登记一个会话（canonical 身份 credentials:<uuid>）
    const user = await ctx.repo.findUserByEmail("gail@example.com");
    expect(user).not.toBeNull();
    const canonical = "credentials:" + (user?.id ?? "");
    const sid = "test-sid-acct-gail-0001";
    const sidToken = createHash("sha256").update(sid).digest("hex");
    await ctx.repo.upsertSessionActivity({
      token: sidToken,
      userId: canonical,
      userAgent: "acct-test",
      expiresAt: Date.now() + 86_400_000,
    });
    await post("/api/account/forgot-password", { email: "gail@example.com" });
    const resetMsg = captured.find((m) => m.text.includes("reset-password"));
    const resetToken = extractToken(resetMsg!, "reset-password");
    const res = await post("/api/account/reset-password", {
      token: resetToken,
      password: "NewPassw0rd!",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().sessionsRevoked).toBe(1);
    expect(await ctx.repo.isSessionRevoked(sidToken, canonical)).toBe(true);
  });

  it("重置密码：legacy OAuth 认领后的 raw / credentials / provider 会话全部撤销", async () => {
    captured.length = 0;
    await post("/api/account/register", {
      username: "legacy-oauth-reset",
      email: "legacy-oauth-reset@example.com",
      password: "OldPassw0rd!",
    });
    const user = await ctx.repo.findUserByEmail("legacy-oauth-reset@example.com");
    expect(user).not.toBeNull();
    const rawId = user?.id ?? "";
    await ctx.repo.upsertOauthUser({
      id: "github:legacy-oauth-reset-provider",
      username: "legacy-oauth-reset",
      email: "legacy-oauth-reset@example.com",
    });

    const identities = [rawId, "credentials:" + rawId, "github:legacy-oauth-reset-provider"];
    const sessions = identities.map((identity, index) => {
      const sid = `test-sid-legacy-oauth-${index}`;
      return { identity, sid, token: createHash("sha256").update(sid).digest("hex") };
    });
    for (const session of sessions) {
      await ctx.repo.upsertSessionActivity({
        token: session.token,
        userId: session.identity,
        userAgent: "legacy-oauth-test",
        expiresAt: Date.now() + 86_400_000,
      });
    }

    await post("/api/account/forgot-password", { email: "legacy-oauth-reset@example.com" });
    const resetMsg = captured.find((m) => m.text.includes("reset-password"));
    const resetToken = extractToken(resetMsg!, "reset-password");
    const res = await post("/api/account/reset-password", {
      token: resetToken,
      password: "NewPassw0rd!",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().sessionsRevoked).toBe(3);
    for (const session of sessions) {
      expect(await ctx.repo.isSessionRevoked(session.token, session.identity)).toBe(true);
    }
  });

  it("重置密码：旧登录返回的版本失效，新登录版本可建立会话", async () => {
    captured.length = 0;
    await post("/api/account/register", {
      username: "version-race",
      email: "version-race@example.com",
      password: "OldPassw0rd!",
    });
    // 改钉 2026-12-07：sign-in 响应体不回传 passwordVersion，版本改从库里读
    // （findUserByEmail 返回 UserRecord.passwordVersion；重置时 +1，见 users.ts）。
    await verifyEmailFromMail("version-race@example.com");
    const user = await ctx.repo.findUserByEmail("version-race@example.com");
    const oldVersion = user?.passwordVersion ?? 0;
    expect(oldVersion).toBe(0);
    const oldLogin = await signIn("version-race@example.com", "OldPassw0rd!");
    expect(oldLogin.statusCode).toBe(200);
    const canonical = "credentials:" + (user?.id ?? "");

    await post("/api/account/forgot-password", { email: "version-race@example.com" });
    const resetMsg = captured.find((m) => m.text.includes("reset-password"));
    const resetToken = extractToken(resetMsg!, "reset-password");
    expect((await post("/api/account/reset-password", {
      token: resetToken,
      password: "NewPassw0rd!",
    })).statusCode).toBe(200);

    const staleSid = createHash("sha256").update("stale-login-result-sid").digest("hex");
    expect(await ctx.repo.isSessionRevoked(staleSid, canonical, Date.now() + 1000, oldVersion)).toBe(true);

    const newLogin = await signIn("version-race@example.com", "NewPassw0rd!");
    expect(newLogin.statusCode).toBe(200);
    const newUser = await ctx.repo.findUserByEmail("version-race@example.com");
    expect(newUser?.passwordVersion).toBe(oldVersion + 1);
    const freshSid = createHash("sha256").update("fresh-login-result-sid").digest("hex");
    expect(await ctx.repo.isSessionRevoked(
      freshSid,
      canonical,
      Date.now() + 1000,
      newUser?.passwordVersion ?? oldVersion + 1,
    )).toBe(false);
  });

  it("重置密码：提交后的成功审计失败仍返回成功，重放令牌才返回 400", async () => {
    captured.length = 0;
    await post("/api/account/register", {
      username: "audit-reset",
      email: "audit-reset@example.com",
      password: "OldPassw0rd!",
    });
    await verifyEmailFromMail("audit-reset@example.com");
    await post("/api/account/forgot-password", { email: "audit-reset@example.com" });
    const resetMsg = captured.find((m) => m.text.includes("reset-password"));
    const resetToken = extractToken(resetMsg!, "reset-password");

    const auditSpy = vi.spyOn(ctx.repo, "audit").mockRejectedValueOnce(new Error("audit unavailable"));
    let res: Awaited<ReturnType<typeof post>>;
    try {
      res = await post("/api/account/reset-password", {
        token: resetToken,
        password: "NewPassw0rd!",
      });
    } finally {
      auditSpy.mockRestore();
    }
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    expect(res.body).toContain("密码已重置");
    expect((await signIn("audit-reset@example.com", "NewPassw0rd!")).statusCode).toBe(200);
    expect((await post("/api/account/reset-password", {
      token: resetToken,
      password: "Another1!",
    })).statusCode).toBe(400);
  });

  it("重置密码：撤销失败 fail-closed，令牌/密码/会话整体回滚且可安全重试", async () => {
    captured.length = 0;
    await post("/api/account/register", {
      username: "hank",
      email: "hank@example.com",
      password: "OldPassw0rd!",
    });
    await verifyEmailFromMail("hank@example.com");
    const user = await ctx.repo.findUserByEmail("hank@example.com");
    expect(user).not.toBeNull();
    const rawId = user?.id ?? "";
    const canonical = "credentials:" + rawId;
    const sidToken = createHash("sha256").update("test-sid-acct-hank-rollback").digest("hex");
    await ctx.repo.upsertSessionActivity({
      token: sidToken,
      userId: canonical,
      userAgent: "acct-rollback-test",
      expiresAt: Date.now() + 86_400_000,
    });

    // 模拟“已写部分撤销数据后失败”，验证事务连这部分写入也会回滚。
    const revokeAllSessionsForUser = ctx.repo.revokeAllSessionsForUser.bind(ctx.repo);
    const revokeSpy = vi.spyOn(ctx.repo, "revokeAllSessionsForUser").mockImplementationOnce(async (userId) => {
      await revokeAllSessionsForUser(userId);
      throw new Error("revoke boom");
    });
    await post("/api/account/forgot-password", { email: "hank@example.com" });
    const resetMsg = captured.find((m) => m.text.includes("reset-password"));
    const resetToken = extractToken(resetMsg!, "reset-password");
    const res = await post("/api/account/reset-password", {
      token: resetToken,
      password: "NewPassw0rd!",
    });
    revokeSpy.mockRestore();

    expect(res.statusCode).toBe(500);
    expect(res.json().ok).not.toBe(true);
    expect(res.body).not.toContain("密码已重置");
    const tokenRows = await ctx.repo.raw(
      "SELECT consumed_at FROM auth_tokens WHERE token_hash = ?",
      [createHash("sha256").update(resetToken).digest("hex")],
    );
    expect(tokenRows[0]?.consumed_at).toBeNull();
    expect(await ctx.repo.isSessionRevoked(sidToken, canonical)).toBe(false);
    expect((await signIn("hank@example.com", "OldPassw0rd!")).statusCode).toBe(200);
    expect((await signIn("hank@example.com", "NewPassw0rd!")).statusCode).toBe(401);
    const rows = await ctx.repo.raw(
      "SELECT action FROM audit_logs WHERE actor = ? AND action = ?",
      [rawId, "account.password_reset_sessions_revoke_failed"],
    );
    expect(rows.length).toBeGreaterThan(0);

    // 失败没有烧掉一次性令牌；重试成功后密码与撤销必须同时生效。
    const retried = await post("/api/account/reset-password", {
      token: resetToken,
      password: "NewPassw0rd!",
    });
    expect(retried.statusCode).toBe(200);
    expect(retried.json().sessionsRevoked).toBe(1);
    expect(await ctx.repo.isSessionRevoked(sidToken, canonical)).toBe(true);
    expect((await signIn("hank@example.com", "NewPassw0rd!")).statusCode).toBe(200);
  });

  it("重置密码：令牌一次性", async () => {
    captured.length = 0;
    await post("/api/account/register", {
      username: "frank",
      email: "frank@example.com",
      password: "OldPassw0rd!",
    });
    await post("/api/account/forgot-password", { email: "frank@example.com" });
    const resetMsg = captured.find((m) => m.text.includes("reset-password"));
    const token = extractToken(resetMsg!, "reset-password");
    expect(
      (
        await post("/api/account/reset-password", {
          token,
          password: "NewPassw0rd!",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await post("/api/account/reset-password", {
          token,
          password: "Another1!",
        })
      ).statusCode,
    ).toBe(400);
  });

  it("邮箱状态查询：恒定响应，不泄露账号存在性/验证状态（防枚举 S-6）", async () => {
    // 2026-11-06：email-status 是 public 路由，旧实现返回 registered/verified 两个
    // 布尔，等于把「某邮箱是否注册、是否已验证」做成批量枚举 oracle。改为恒定 { ok: true }。
    const res = await app.inject({
      method: "GET",
      url: "/api/account/email-status?email=bob@example.com",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });

    const unknown = await app.inject({
      method: "GET",
      url: "/api/account/email-status?email=ghost@example.com",
    });
    expect(unknown.statusCode).toBe(200);
    // 存在与不存在邮箱的响应体必须逐字节一致，否则仍是 oracle
    expect(unknown.json()).toEqual(res.json());
    expect(unknown.body).toBe(res.body);
  });

  // 2026-12-12 账号旅程深测：旧节流「有活跃令牌就不重发」让验证邮件丢失的
  // 用户 24 小时内（重置 1 小时内）无论点多少次重发都收不到新邮件，响应还
  // 谎称「已发送」。新口径：60 秒冷却防轰炸，冷却后轮换令牌真重发，
  // 旧链接同时作废（防多条有效链接并存扩大泄露面）。
  it("重发验证：冷却期内不重复发，冷却后轮换令牌真重发且旧链接作废", async () => {
    const email = "resend-rotate@example.com";
    captured.length = 0;
    expect((await post("/api/account/register", {
      username: "resendrotate", email, password: "ResendRotate123!",
    })).statusCode).toBe(201);
    expect(captured).toHaveLength(1);
    const oldToken = extractToken(captured[0], "verify-email");

    // 冷却期内（刚注册）：不发第二封，防邮件轰炸
    expect((await post("/api/account/resend-verification", { email })).statusCode).toBe(200);
    expect(captured).toHaveLength(1);

    // 把令牌创建时间拨回冷却期外，模拟用户稍后再点重发
    await ctx.repo.run(
      "UPDATE auth_tokens SET created_at = created_at - 120000 WHERE purpose = 'email_verification' AND consumed_at IS NULL",
      [],
    );
    expect((await post("/api/account/resend-verification", { email })).statusCode).toBe(200);
    expect(captured).toHaveLength(2);
    const newToken = extractToken(captured[1], "verify-email");
    expect(newToken).not.toBe(oldToken);

    // 旧链接已作废，新链接可完成验证并登录
    expect((await post("/api/account/verify-email", { token: oldToken })).statusCode).toBe(400);
    expect((await post("/api/account/verify-email", { token: newToken })).statusCode).toBe(200);
    expect((await signIn(email, "ResendRotate123!")).statusCode).toBe(200);
  });

  it("忘记密码：冷却后可再次发送重置链接，旧链接作废", async () => {
    const email = "forgot-rotate@example.com";
    captured.length = 0;
    expect((await post("/api/account/register", {
      username: "forgotrotate", email, password: "ForgotRotate123!",
    })).statusCode).toBe(201);
    await verifyEmailFromMail(email);
    captured.length = 0;

    expect((await post("/api/account/forgot-password", { email })).statusCode).toBe(200);
    expect(captured).toHaveLength(1);
    const oldToken = extractToken(captured[0], "reset-password");

    // 冷却期内不重复发
    expect((await post("/api/account/forgot-password", { email })).statusCode).toBe(200);
    expect(captured).toHaveLength(1);

    await ctx.repo.run(
      "UPDATE auth_tokens SET created_at = created_at - 120000 WHERE purpose = 'password_reset' AND consumed_at IS NULL",
      [],
    );
    expect((await post("/api/account/forgot-password", { email })).statusCode).toBe(200);
    expect(captured).toHaveLength(2);
    const newToken = extractToken(captured[1], "reset-password");
    expect(newToken).not.toBe(oldToken);
    expect((await post("/api/account/reset-password", {
      token: oldToken, password: "ForgotRotate456!",
    })).statusCode).toBe(400);
    expect((await post("/api/account/reset-password", {
      token: newToken, password: "ForgotRotate456!",
    })).statusCode).toBe(200);
    expect((await signIn(email, "ForgotRotate456!")).statusCode).toBe(200);
  });
});

describe("未配置邮件发送（isConfigured: () => false）", () => {
  const unconfiguredCaptured: MailMessage[] = [];
  const unconfiguredMail: MailTransport = {
    isConfigured: () => false,
    describe: () => "test://unconfigured",
    sendMail: async (message) => {
      unconfiguredCaptured.push(message);
      return { ok: true, messageId: "test-unconfigured" };
    },
  };
  let unconfiguredCtx: AppContext;
  let unconfiguredApp: Awaited<ReturnType<typeof buildServer>>;
  let unconfiguredDir: string;
  const unconfiguredPost = (path: string, body: unknown) =>
    unconfiguredApp.inject({
      method: "POST",
      url: path,
      payload: body,
      headers: { "content-type": "application/json" },
    });

  beforeAll(async () => {
    unconfiguredDir = mkdtempSync(
      join(tmpdir(), "navhub-account-unconfigured-"),
    );
    unconfiguredCtx = await createContext(
      loadConfig({ ...base, sqlitePath: join(unconfiguredDir, "account.db") }),
    );
    (unconfiguredCtx as { mail: MailTransport }).mail = unconfiguredMail;
    unconfiguredApp = await buildServer(unconfiguredCtx);
    await unconfiguredApp.ready();
  });

  afterAll(async () => {
    await unconfiguredApp.close();
    await unconfiguredCtx.close();
    rmSync(unconfiguredDir, { recursive: true, force: true });
  });

  it("账号-G3 注册三态：未配置邮件（isConfigured=false、sendMail 恒 ok）→ mail_not_configured，不谎报查收", async () => {
    const res = await unconfiguredPost("/api/account/register", {
      username: "reg186", email: "reg186@example.com", password: "Reg186Pass123!",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().emailVerification).toBe("mail_not_configured");
    expect(res.json().message).not.toContain("查收");
    expect(res.json().message).toContain("未配置邮件");
  });

  it("忘记密码：已注册邮箱返回不谎报的文案且 ok: true", async () => {
    const register = await unconfiguredPost("/api/account/register", {
      username: "mallory",
      email: "mallory@example.com",
      password: "Test123!@#456",
      displayName: "mallory",
    });
    expect(register.statusCode).toBe(201);
    const res = await unconfiguredPost("/api/account/forgot-password", {
      email: "mallory@example.com",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ok: true,
      message:
        "若该邮箱已注册，重置链接已生成，但本站未配置邮件发送，无法投递，请联系管理员",
    });
    expect(res.json().message).not.toContain("已发送");
  });

  it("忘记密码：不存在的邮箱返回同一文案", async () => {
    const res = await unconfiguredPost("/api/account/forgot-password", {
      email: "ghost@example.com",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ok: true,
      message:
        "若该邮箱已注册，重置链接已生成，但本站未配置邮件发送，无法投递，请联系管理员",
    });
  });

  it("重发验证：未验证用户返回不谎报的文案", async () => {
    const register = await unconfiguredPost("/api/account/register", {
      username: "nina",
      email: "nina@example.com",
      password: "Test123!@#456",
      displayName: "nina",
    });
    expect(register.statusCode).toBe(201);
    unconfiguredCaptured.length = 0;
    const res = await unconfiguredPost("/api/account/resend-verification", {
      email: "nina@example.com",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ok: true,
      message:
        "若该邮箱已注册且未验证，验证邮件无法发送：本站未配置邮件发送，请联系管理员",
    });
    expect(res.json().message).not.toContain("已发送");
    expect(unconfiguredCaptured).toHaveLength(0);
  });
});

describe("注册邮箱线性校验与旧正则等价（PR #574 CodeQL 第四轮）", () => {
  // 旧实现 oracle：/^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/（多项式回溯，已退役）
  const OLD_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;

  it("合法/非法清单与旧正则零不一致（含对抗串与边界形态）", () => {
    const cases = [
      "alice@example.com", "a@b.co", "a@b.c", "a@b..com", "a@.b.com",
      "a@b.com.", "a@b.c1", "a@b.1c", "a@b.co1", "first.last+tag@sub.domain.example",
      "a@@b.com", "a@b@c.com", "@b.com", "a@", "a@b", "a b@c.com",
      "a@b.com ", "a@b.c\u00a0om", "a@b.c\u3000om", "!@!.", "!@!..ab",
      "a@..ab", "a@b..", "ü@b.com", "a@ü.com", "a@b.COM", "a@1.23",
      "", "ab@cd.ef", "a@b-c.d_e", "a@b.c\ufeffom",
      // 对抗串（CodeQL 报告形态）：新实现线性，旧正则在此长度仍可作 oracle
      "!@!." + "!.".repeat(60) + "ab",
      "!@!." + "!.".repeat(60),
    ];
    for (const c of cases) {
      expect(isValidRegisterEmail(c), JSON.stringify(c)).toBe(OLD_EMAIL_RE.test(c));
    }
  });

  it("对抗串耗时线性：超长输入被长度上限直接拒绝", () => {
    const adversarial = "!@!." + "!.".repeat(50_000);
    const started = performance.now();
    expect(isValidRegisterEmail(adversarial)).toBe(false);
    expect(performance.now() - started).toBeLessThan(100);
  });
});
