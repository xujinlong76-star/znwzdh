/**
 * 安全审计第二轮 W1 回归测试（2026-12-05，R77/R78/R80/R86/R87/R88）。
 *
 * 真 node:http server（better-auth 原生端点 POST 可用；Fastify 挂载的 hijack
 * 路径有 F1 缺陷，POST /api/auth/* 在 Fastify 层先 400，故原生端点走 node:http）
 * + 真 Fastify 服务（DELETE /api/me 经 app.inject，F1 不影响该路由）。
 * 临时 SQLite 库（放 node_modules/.cache，/tmp 常满，见 R1 测试文件同款处理）。
 *
 * 约定：
 *  - 各用例用不同邮箱隔离（R43/R86 的按哈希限流是进程内 Map，同一文件内
 *    用例仍需隔离；beforeEach 额外清掉限流状态防顺序依赖）。
 *  - 原生注册后须先把 ba user 行标为已验证（R87/R46：requireEmailVerification
 *    下未验证登录 403；测试库专属 SQL，生产走邮件流程）。
 *  - get-session 对失效会话的库内行为是 200 + body null（不是 401）；
 *    401 只出现在治理端点 /api/auth-nh/session。R78 用例按此实测行为断言，
 *    任务文本里的“get-session 须 401”指“会话已失效”，见用例内注释。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { createAuthHttpHandler, type AuthHttpHandler } from "../src/routes/auth-better.ts";
import {
  createAuthLogger,
  redactEmailFromLogMessage,
  resetLoginFailureStateForTests,
} from "../src/auth-better.ts";
import { signIdentity } from "../src/identity-signature.ts";
import { hashPassword as legacyHashPassword, verifyPassword as legacyVerifyPassword } from "@navhub/core";

const TMP_ROOT = join(process.cwd(), "node_modules", ".cache", "w1-r2-test");
if (!existsSync(TMP_ROOT)) mkdirSync(TMP_ROOT, { recursive: true });

const SECRET = "r2-w1-sovereignty-secret-0123456789";
const dir = mkdtempSync(join(TMP_ROOT, "navhub-secfix-r2-w1-"));

let ctx: AppContext;
let authServer: Server;
let authBase: string;
let handler: AuthHttpHandler;
let app: FastifyInstance;

const baseOverrides = {
  mode: "lite" as const,
  embedding: {
    model: "Xenova/bge-small-zh-v1.5",
    endpoint: "https://hf-mirror.com",
    dtype: "q8" as const,
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({ ...baseOverrides, sqlitePath: join(dir, "w1-r2.db"), identitySecret: SECRET }),
  );
  handler = await createAuthHttpHandler(ctx);
  authServer = createServer((req, res) => {
    void handler.handle(req, res).then((consumed) => {
      if (!consumed && !res.writableEnded) {
        res.writeHead(404);
        res.end("not found");
      }
    });
  });
  await new Promise<void>((r) => authServer.listen(0, "127.0.0.1", r));
  authBase = "http://127.0.0.1:" + (authServer.address() as AddressInfo).port;
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await new Promise<void>((r) => authServer.close(() => r()));
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  resetLoginFailureStateForTests();
});

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(authBase + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function cookiesOf(res: Response): string[] {
  return res.headers.getSetCookie().map((c) => c.split(";")[0]);
}

async function signUp(email: string, password: string, name = "R2 W1") {
  const res = await post("/api/auth/sign-up/email", { email, password, name });
  expect(res.status, "原生注册应 200").toBe(200);
  return res;
}

async function verifyEmail(email: string) {
  await ctx.repo.run('UPDATE "user" SET email_verified = 1 WHERE email = ?', [email]);
}

async function signIn(email: string, password: string) {
  const res = await post("/api/auth/sign-in/email", { email, password });
  return { res, cookies: cookiesOf(res), status: res.status };
}

async function getSession(cookies: string[]) {
  const res = await fetch(authBase + "/api/auth/get-session", {
    headers: { cookie: cookies.join("; ") },
  });
  return { res, body: (await res.json()) as { session?: unknown; user?: { id?: string } } | null };
}

async function governance(cookies: string[], subject?: string) {
  const headers: Record<string, string> = { cookie: cookies.join("; ") };
  if (subject !== undefined) headers["x-navhub-subject"] = subject;
  const res = await fetch(authBase + "/api/auth-nh/session", { headers });
  return { res, body: (await res.json()) as Record<string, unknown> };
}

async function userIdOf(cookies: string[]): Promise<string> {
  const { body } = await getSession(cookies);
  const id = body?.user?.id;
  expect(typeof id, "get-session 应返回 user.id").toBe("string");
  return id as string;
}

const signed = (identity: string) => ({
  "x-navhub-user-id": identity,
  "x-navhub-identity-signature": signIdentity(SECRET, identity),
});

describe("R77 会话读取不再强制 X-Navhub-Subject", () => {
  const EMAIL = "r77-user@example.com";
  const PASSWORD = "R77-Pass-12345678";

  it("无 subject 也 200（只验 cookie 的退化契约）", async () => {
    await signUp(EMAIL, PASSWORD);
    await verifyEmail(EMAIL);
    const { cookies, status } = await signIn(EMAIL, PASSWORD);
    expect(status).toBe(200);
    const { res, body } = await governance(cookies);
    expect(res.status).toBe(200);
    expect(body.userId).toBe(await userIdOf(cookies));
    expect(body.email).toBe(EMAIL);
    // sid 是 R03 的契约（本分支未合入 R03 时为 null），本项只断言 200 + 身份字段
  });

  it("有正确 subject 也 200", async () => {
    const { cookies, status } = await signIn(EMAIL, PASSWORD);
    expect(status).toBe(200);
    const userId = await userIdOf(cookies);
    const { res, body } = await governance(cookies, userId);
    expect(res.status).toBe(200);
    expect(body.userId).toBe(userId);
  });

  it("subject 错误仍 401（提供 subject 时比对不变）", async () => {
    const { cookies } = await signIn(EMAIL, PASSWORD);
    const { res } = await governance(cookies, "attacker-subject");
    expect(res.status).toBe(401);
  });

  it("无 cookie 仍 401", async () => {
    const { res } = await governance([]);
    expect(res.status).toBe(401);
  });
});

describe("R78 注销真删 better-auth 四表", () => {
  const EMAIL = "r78-user@example.com";
  const PASSWORD = "R78-Pass-12345678";

  it("原生注册→登录→注销→原会话失效、原口令无法再登录", async () => {
    await signUp(EMAIL, PASSWORD);
    await verifyEmail(EMAIL);
    const { cookies, status } = await signIn(EMAIL, PASSWORD);
    expect(status).toBe(200);
    const userId = await userIdOf(cookies);

    const del = await app.inject({
      method: "DELETE",
      url: "/api/me",
      headers: signed("github:" + userId),
      payload: { confirm: "DELETE" },
    });
    expect(del.statusCode).toBe(200);
    const deleted = del.json() as {
      ok: boolean;
      deleted: { baSessions: number; baAccounts: number; baUserRow: number; baVerification: number };
    };
    expect(deleted.ok).toBe(true);
    expect(deleted.deleted.baSessions).toBeGreaterThanOrEqual(1);
    expect(deleted.deleted.baAccounts).toBe(1);
    expect(deleted.deleted.baUserRow).toBe(1);

    // DB 直查：四表无残留
    const leftSessions = await ctx.repo.raw("SELECT COUNT(*) AS c FROM session WHERE user_id = ?", [userId]);
    const leftAccounts = await ctx.repo.raw("SELECT COUNT(*) AS c FROM account WHERE user_id = ?", [userId]);
    const leftUsers = await ctx.repo.raw('SELECT COUNT(*) AS c FROM "user" WHERE id = ?', [userId]);
    expect(Number(leftSessions[0]?.c ?? 0)).toBe(0);
    expect(Number(leftAccounts[0]?.c ?? 0)).toBe(0);
    expect(Number(leftUsers[0]?.c ?? 0)).toBe(0);

    // 原会话调 get-session：库行为是 200 + body null（会话已不存在），不是 401；
    // 401 只出现在治理端点——两者都断言，口径见文件头注释。
    const after = await getSession(cookies);
    expect(after.res.status).toBe(200);
    expect(after.body).toBeNull();
    const gov = await governance(cookies, userId);
    expect(gov.res.status).toBe(401);

    // 原口令重新登录须 401
    const relogin = await signIn(EMAIL, PASSWORD);
    expect(relogin.status).toBe(401);
  });
});

describe("R80 原生改密反向同步 + 默认吊销其他会话", () => {
  const EMAIL = "r80-user@example.com";
  const PASSWORD = "R80-Old-Pass-123456";
  const NEW_PASSWORD = "R80-New-Pass-123456";

  it("改密后 users.password_hash 与双表 password_version 同升、旧口令失效", async () => {
    await signUp(EMAIL, PASSWORD);
    await verifyEmail(EMAIL);
    const { cookies, status } = await signIn(EMAIL, PASSWORD);
    expect(status).toBe(200);
    const userId = await userIdOf(cookies);
    // 播种同 id 的 users 行（R45 同步后的形态：两表同 id，users 侧为 legacy 哈希）
    const legacyHash = await legacyHashPassword(PASSWORD);
    await ctx.repo.run(
      "INSERT INTO users (id, username, password_hash, role, email, source, created_at) VALUES (?,?,?,?,?,?,?)",
      [userId, "r80-user", legacyHash, "user", EMAIL, "local", Date.now()],
    );
    const beforeUsers = await ctx.repo.raw("SELECT password_version FROM users WHERE id = ?", [userId]);
    const beforeBa = await ctx.repo.raw('SELECT password_version FROM "user" WHERE id = ?', [userId]);
    expect(Number(beforeUsers[0]?.password_version ?? -1)).toBe(0);
    expect(Number(beforeBa[0]?.password_version ?? -1)).toBe(0);

    const changed = await post(
      "/api/auth/change-password",
      { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      { cookie: cookies.join("; ") },
    );
    expect(changed.status).toBe(200);

    const afterUsers = await ctx.repo.raw("SELECT password_hash, password_version FROM users WHERE id = ?", [userId]);
    const afterBa = await ctx.repo.raw('SELECT password_version FROM "user" WHERE id = ?', [userId]);
    expect(Number(afterUsers[0]?.password_version ?? -1)).toBe(1);
    expect(Number(afterBa[0]?.password_version ?? -1)).toBe(1);
    expect(await legacyVerifyPassword(NEW_PASSWORD, String(afterUsers[0]?.password_hash ?? ""))).toBe(true);
    expect(await legacyVerifyPassword(PASSWORD, String(afterUsers[0]?.password_hash ?? ""))).toBe(false);

    expect((await signIn(EMAIL, PASSWORD)).status).toBe(401);
    expect((await signIn(EMAIL, NEW_PASSWORD)).status).toBe(200);
  });

  it("默认吊销其他会话：新会话带 sid，旧会话全部失效", async () => {
    const EMAIL2 = "r80-revoke@example.com";
    const OLD2 = "R80-Old2-Pass-12345";
    const NEW2 = "R80-New2-Pass-12345";
    await signUp(EMAIL2, OLD2);
    await verifyEmail(EMAIL2);
    const first = await signIn(EMAIL2, OLD2);
    expect(first.status).toBe(200);
    const second = await signIn(EMAIL2, OLD2);
    expect(second.status).toBe(200);

    // 不传 revokeOtherSessions：默认应吊销其他会话并签发新会话
    const changed = await post(
      "/api/auth/change-password",
      { currentPassword: OLD2, newPassword: NEW2 },
      { cookie: first.cookies.join("; ") },
    );
    expect(changed.status).toBe(200);
    const changedBody = (await changed.json()) as { token?: unknown };
    expect(typeof changedBody.token).toBe("string");
    const newCookies = cookiesOf(changed);
    expect(newCookies.length).toBeGreaterThan(0);

    // 另一设备与旧当前会话均失效
    expect((await getSession(second.cookies)).body).toBeNull();
    expect((await getSession(first.cookies)).body).toBeNull();
    // 新会话有效，且治理端点返回非空 sid（本次改密新建的行已补 sid/issuedAt）
    const fresh = await getSession(newCookies);
    expect(fresh.body?.session).toBeTruthy();
    const userId = await userIdOf(newCookies);
    const gov = await governance(newCookies, userId);
    expect(gov.res.status).toBe(200);
    expect(typeof gov.body.sid).toBe("string");
    expect((gov.body.sid as string).length).toBeGreaterThan(0);
    expect(typeof gov.body.issuedAt).toBe("number");
  });

  it("显式 revokeOtherSessions=false 时保留其他会话", async () => {
    const EMAIL3 = "r80-keep@example.com";
    const OLD3 = "R80-Old3-Pass-12345";
    const NEW3 = "R80-New3-Pass-12345";
    await signUp(EMAIL3, OLD3);
    await verifyEmail(EMAIL3);
    const first = await signIn(EMAIL3, OLD3);
    const second = await signIn(EMAIL3, OLD3);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);

    const changed = await post(
      "/api/auth/change-password",
      { currentPassword: OLD3, newPassword: NEW3, revokeOtherSessions: false },
      { cookie: first.cookies.join("; ") },
    );
    expect(changed.status).toBe(200);
    const changedBody = (await changed.json()) as { token?: unknown };
    expect(changedBody.token).toBeNull();
    // 两边会话都还有效（只改了口令，未吊销）
    expect((await getSession(first.cookies)).body?.session).toBeTruthy();
    expect((await getSession(second.cookies)).body?.session).toBeTruthy();
    expect((await signIn(EMAIL3, NEW3)).status).toBe(200);
  });
});

describe("R86 verify-password 纳入按账号限流", () => {
  const EMAIL = "r86-user@example.com";
  const PASSWORD = "R86-Pass-12345678";

  it("失败 5 次锁 15 分钟：第 6 次（正确口令也）429，登录同受锁", async () => {
    await signUp(EMAIL, PASSWORD);
    await verifyEmail(EMAIL);
    const { cookies, status } = await signIn(EMAIL, PASSWORD);
    expect(status).toBe(200);

    for (let i = 0; i < 5; i++) {
      const res = await post(
        "/api/auth/verify-password",
        { password: "wrong-password" },
        { cookie: cookies.join("; ") },
      );
      expect(res.status, `第 ${i + 1} 次错口令应 400`).toBe(400);
    }
    // 第 6 次：正确口令也被锁
    const locked = await post(
      "/api/auth/verify-password",
      { password: PASSWORD },
      { cookie: cookies.join("; ") },
    );
    expect(locked.status).toBe(429);
    // 同一账号的登录也被同一把锁拦住（同一哈希分桶）
    const loginLocked = await signIn(EMAIL, PASSWORD);
    expect(loginLocked.status).toBe(429);

    // 清掉限流状态后恢复（真实 15 分钟窗口不等待，用测试复位口）
    resetLoginFailureStateForTests();
    expect((await signIn(EMAIL, PASSWORD)).status).toBe(200);
  });

  it("正确口令验证通过且不计失败", async () => {
    const EMAIL2 = "r86-ok@example.com";
    await signUp(EMAIL2, PASSWORD);
    await verifyEmail(EMAIL2);
    const { cookies, status } = await signIn(EMAIL2, PASSWORD);
    expect(status).toBe(200);
    const res = await post(
      "/api/auth/verify-password",
      { password: PASSWORD },
      { cookie: cookies.join("; ") },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status?: unknown };
    expect(body.status).toBe(true);
  });
});

describe("R87 原生注册不再 422 枚举已注册邮箱", () => {
  const EMAIL = "r87-user@example.com";
  const PASSWORD = "R87-Pass-12345678";

  it("已注册邮箱再注册 → 200 通用响应（非 422），且不建第二行", async () => {
    await signUp(EMAIL, PASSWORD);
    await verifyEmail(EMAIL);
    const realId = await userIdOf((await signIn(EMAIL, PASSWORD)).cookies);

    const dup = await post("/api/auth/sign-up/email", {
      email: EMAIL,
      password: "R87-Other-Pass-999",
      name: "Duplicate",
    });
    expect(dup.status).toBe(200);
    const body = (await dup.json()) as { token?: unknown; user?: { id?: string; email?: string } };
    expect(body.token).toBeNull();
    expect(body.user?.email).toBe(EMAIL);
    // 合成用户：id 与真实用户不同，不签发会话
    expect(body.user?.id).not.toBe(realId);
    const rows = await ctx.repo.raw('SELECT COUNT(*) AS c FROM "user" WHERE email = ?', [EMAIL]);
    expect(Number(rows[0]?.c ?? 0)).toBe(1);
    // 该邮箱仍能用原口令登录（重复注册未改动原账号）
    expect((await signIn(EMAIL, PASSWORD)).status).toBe(200);
  });

  it("日志脱敏：重复注册日志不含邮箱明文", () => {
    const message = "Sign-up attempt for existing email: r87-user@example.com";
    const redacted = redactEmailFromLogMessage(message);
    expect(redacted).toBe("Sign-up attempt for existing email: [redacted-email]");
    expect(redacted).not.toContain("r87-user@example.com");

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    createAuthLogger().log("info", message);
    // 先读 calls 再 restore：mockRestore 会清空 mock.calls（Jest/Vitest 语义）。
    const printed = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    logSpy.mockRestore();
    expect(printed).toContain("[redacted-email]");
    expect(printed).not.toContain("r87-user@example.com");
  });
});

describe("R88 口令不 trim（服务端行为）", () => {
  it("首尾含空格的口令：原样登录 200，trim 后登录 401", async () => {
    const EMAIL = "r88-user@example.com";
    const PADDED = "  R88-Padded-Pass-1  ";
    await signUp(EMAIL, PADDED);
    await verifyEmail(EMAIL);
    expect((await signIn(EMAIL, PADDED)).status).toBe(200);
    expect((await signIn(EMAIL, PADDED.trim())).status).toBe(401);
  });
});

describe("R81 会话读取不再回显原始 bearer token（api 侧 HTTP 线过滤）", () => {
  const EMAIL = "r81-user@example.com";
  const PASSWORD = "R81-Pass-12345678";

  async function signInWithBody(email: string, password: string) {
    const res = await post("/api/auth/sign-in/email", { email, password });
    const cookies = cookiesOf(res);
    const body = (await res.json()) as { token?: unknown; user?: { id?: string } };
    return { res, cookies, status: res.status, body };
  }

  async function listSessions(cookies: string[]) {
    const res = await fetch(authBase + "/api/auth/list-sessions", {
      headers: { cookie: cookies.join("; ") },
    });
    return { res, body: (await res.json()) as unknown };
  }

  it("get-session：无 token/sid/issuedAt 与 user.passwordVersion，保留展示字段", async () => {
    await signUp(EMAIL, PASSWORD);
    await verifyEmail(EMAIL);
    const login = await signInWithBody(EMAIL, PASSWORD);
    expect(login.status).toBe(200);
    // 本次登录签发的 token（测试内生成的假值，仅用于断言它不出现在读取响应里）
    const issuedToken = login.body.token;
    expect(typeof issuedToken, "登录响应仍应含本次会话 token（库设计，R81 范围外）").toBe("string");

    const { res, body } = await getSession(login.cookies);
    expect(res.status).toBe(200);
    const payload = body as {
      session?: Record<string, unknown>;
      user?: Record<string, unknown>;
    } | null;
    expect(payload).not.toBeNull();
    expect(payload?.session).toBeTruthy();
    // 剥离项：四项治理/凭证字段一律不得出现
    expect(payload?.session).not.toHaveProperty("token");
    expect(payload?.session).not.toHaveProperty("sid");
    expect(payload?.session).not.toHaveProperty("issuedAt");
    expect(payload?.user).not.toHaveProperty("passwordVersion");
    // 保留项：展示字段仍在（设备列表 UI 只需这些）
    expect(typeof payload?.session?.id).toBe("string");
    expect(payload?.session?.expiresAt).toBeTruthy();
    expect(payload?.user?.id).toBe(await userIdOf(login.cookies));
    expect(payload?.user?.email).toBe(EMAIL);
    // 原始 token 值不得以任何形式出现在响应正文里
    expect(JSON.stringify(payload)).not.toContain(String(issuedToken));
  });

  it("list-sessions：每条都不含 token/sid/issuedAt，保留展示字段", async () => {
    const first = await signInWithBody(EMAIL, PASSWORD);
    expect(first.status).toBe(200);
    const second = await signInWithBody(EMAIL, PASSWORD);
    expect(second.status).toBe(200);

    const { res, body } = await listSessions(first.cookies);
    expect(res.status).toBe(200);
    expect(Array.isArray(body)).toBe(true);
    const items = body as Array<Record<string, unknown>>;
    expect(items.length).toBeGreaterThanOrEqual(2);
    for (const item of items) {
      expect(item).not.toHaveProperty("token");
      expect(item).not.toHaveProperty("sid");
      expect(item).not.toHaveProperty("issuedAt");
      expect(typeof item.id).toBe("string");
      expect(item.expiresAt).toBeTruthy();
    }
    const text = JSON.stringify(body);
    expect(text).not.toContain(String(first.body.token));
    expect(text).not.toContain(String(second.body.token));
  });

  it("治理端点不受影响：仍 200 且含 passwordVersion（库内形状未动）", async () => {
    const { cookies, status } = await signIn(EMAIL, PASSWORD);
    expect(status).toBe(200);
    const userId = await userIdOf(cookies);
    const gov = await governance(cookies, userId);
    expect(gov.res.status).toBe(200);
    expect(gov.body.userId).toBe(userId);
    expect(typeof gov.body.passwordVersion).toBe("number");
  });

  it("revoke-other-sessions 仍只吊销其他会话（库内 session.token 未动）", async () => {
    const EMAIL2 = "r81-revoke@example.com";
    const OLD2 = "R81-Old2-Pass-12345";
    await signUp(EMAIL2, OLD2);
    await verifyEmail(EMAIL2);
    const first = await signIn(EMAIL2, OLD2);
    expect(first.status).toBe(200);
    const second = await signIn(EMAIL2, OLD2);
    expect(second.status).toBe(200);

    const revoked = await post(
      "/api/auth/revoke-other-sessions",
      {},
      { cookie: first.cookies.join("; ") },
    );
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as { status?: unknown }).status).toBe(true);

    // 当前会话必须保留（若库内 token 被剥离，过滤条件恒真，当前会话也会被删）
    expect((await getSession(first.cookies)).body?.session).toBeTruthy();
    // 其他会话已失效
    expect((await getSession(second.cookies)).body).toBeNull();
  });

  it("sign-out 仍吊销当前会话", async () => {
    const EMAIL3 = "r81-signout@example.com";
    await signUp(EMAIL3, PASSWORD);
    await verifyEmail(EMAIL3);
    const login = await signIn(EMAIL3, PASSWORD);
    expect(login.status).toBe(200);

    const out = await post("/api/auth/sign-out", {}, { cookie: login.cookies.join("; ") });
    expect(out.status).toBe(200);
    expect(((await out.json()) as { success?: unknown }).success).toBe(true);
    expect((await getSession(login.cookies)).body).toBeNull();
  });

  it("会话刷新时 Set-Cookie 仍透传（过滤只改正文，不丢刷新 cookie）", async () => {
    const EMAIL4 = "r81-refresh@example.com";
    await signUp(EMAIL4, PASSWORD);
    await verifyEmail(EMAIL4);
    const login = await signInWithBody(EMAIL4, PASSWORD);
    expect(login.status).toBe(200);
    const first = await getSession(login.cookies);
    const sessionId = (first.body as { session?: { id?: string } } | null)?.session?.id;
    expect(typeof sessionId).toBe("string");
    // 把 expires_at 拨到“已过 updateAge（1 天）”：expiresIn 7 天，拨到 now+5 天即触发刷新
    await ctx.repo.run("UPDATE session SET expires_at = ? WHERE id = ?", [
      Date.now() + 5 * 24 * 60 * 60 * 1000,
      sessionId as string,
    ]);

    const res = await fetch(authBase + "/api/auth/get-session", {
      headers: { cookie: login.cookies.join("; ") },
    });
    expect(res.status).toBe(200);
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.length).toBeGreaterThanOrEqual(1);
    expect(setCookies.join(";")).toContain("better-auth.session_token");
    const body = (await res.json()) as { session?: Record<string, unknown> } | null;
    expect(body?.session).not.toHaveProperty("token");
    expect(JSON.stringify(body)).not.toContain(String(login.body.token));
  });
});
