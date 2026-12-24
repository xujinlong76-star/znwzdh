/**
 * /api/auth-nh/session 自解会话模式（前端升级 §6.2 /admin 单跳化）。
 *
 * 背景：Web 侧三处会话读取（proxy /admin 守卫、readServerSession、
 * readRemoteSession）此前串行两跳——先 /api/auth/get-session 验 cookie 取
 * user.id，再带 X-Navhub-Subject 调本端点。subject 由同一 cookie 的验签
 * 结果导出，等式恒真，第一跳是纯浪费。
 *
 * 自解模式语义（不弱化防串号）：
 *  - 带 X-Navhub-Subject → 旧严格路径不变：subject 必须与 cookie 验签出的
 *    user.id 常量时间相等（网关注入 subject 的调用方，如 session-governance，
 *    其 subject 来自独立来源，绑定校验保留）。
 *  - 不带 subject → 端点在进程内以 better-auth getSession 验 cookie
 *    （与第一跳完全相同的验签），身份只来自验签结果，绝不接受客户端
 *    断言的身份；治理校验（sid / passwordVersion / 字段完整性）照跑。
 *  - 无 cookie / 验签失败 / 篡改 cookie → 401 fail-closed，与旧路径一致。
 *
 * 本文件在自解模式落地前应红（无 subject + 有效 cookie 恒 401），落地后绿。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createContext, loadConfig, type AppContext } from "@navhub/api";
import { createAuthHttpHandler, type AuthHttpHandler } from "../src/routes/auth-better.ts";

let dir: string;
let ctx: AppContext;
let server: Server;
let base: string;
let handler: AuthHttpHandler;

const USER_A = { username: "Hop A", email: "hop-a@example.com", password: "Hop-A-Pass-123456" };
const USER_B = { username: "Hop B", email: "hop-b@example.com", password: "Hop-B-Pass-123456" };
let idA = "";
let idB = "";
let cookieA = "";
let cookieB = "";

async function signIn(email: string, password: string): Promise<string> {
  const res = await fetch(base + "/api/auth/sign-in/email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(200);
  const cookies = res.headers.getSetCookie().map((c) => c.split(";")[0]);
  expect(cookies.length).toBeGreaterThan(0);
  return cookies.join("; ");
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-auth-selfresolve-"));
  ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "auth.db"),
    embedding: { model: "x", endpoint: "x", dtype: "q8", cacheDir: join(dir, "m"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
    fetch: { timeoutMs: 1200, maxBytes: 131072, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest" },
  }));
  handler = await createAuthHttpHandler(ctx);
  for (const u of [USER_A, USER_B]) {
    // PR #574 入参分离后签名为 (username, email, password) 三个独立字符串
    const created = await ctx.repo.createUserWithPassword(u.username, u.email, u.password);
    expect(created.ok).toBe(true);
    const id = (created as { user: { id: string } }).user.id;
    expect(await ctx.repo.setUserEmailVerified(id)).toBe(true);
    if (u === USER_A) idA = id; else idB = id;
  }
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
  cookieA = await signIn(USER_A.email, USER_A.password);
  cookieB = await signIn(USER_B.email, USER_B.password);
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("自解模式（无 subject 头）", () => {
  it("有效 cookie + 无 subject → 200，治理字段齐全且 userId 为 cookie 本人", async () => {
    const res = await fetch(base + "/api/auth-nh/session", { headers: { cookie: cookieA } });
    expect(res.status).toBe(200);
    const gov = (await res.json()) as Record<string, unknown>;
    expect(gov.userId).toBe(idA);
    expect(gov.email).toBe(USER_A.email);
    expect(typeof gov.sid).toBe("string");
    expect((gov.sid as string).length).toBeGreaterThan(0);
    expect(typeof gov.passwordVersion).toBe("number");
  });

  it("防串号：A 的 cookie 自解只得 A，B 的 cookie 自解只得 B", async () => {
    const resB = await fetch(base + "/api/auth-nh/session", { headers: { cookie: cookieB } });
    expect(resB.status).toBe(200);
    const govB = (await resB.json()) as Record<string, unknown>;
    expect(govB.userId).toBe(idB);
    expect(govB.userId).not.toBe(idA);
  });

  it("无 cookie + 无 subject → 401", async () => {
    const res = await fetch(base + "/api/auth-nh/session");
    expect(res.status).toBe(401);
  });

  it("篡改 cookie（翻转 token 尾部）→ 401", async () => {
    const tampered = cookieA.replace(/.$/, (c) => (c === "a" ? "b" : "a"));
    expect(tampered).not.toBe(cookieA);
    const res = await fetch(base + "/api/auth-nh/session", { headers: { cookie: tampered } });
    expect(res.status).toBe(401);
  });
});

describe("严格模式（带 subject 头）不变", () => {
  it("cookie A + subject=A → 200", async () => {
    const res = await fetch(base + "/api/auth-nh/session", {
      headers: { cookie: cookieA, "x-navhub-subject": idA },
    });
    expect(res.status).toBe(200);
  });

  it("串号：cookie A + subject=B → 401", async () => {
    const res = await fetch(base + "/api/auth-nh/session", {
      headers: { cookie: cookieA, "x-navhub-subject": idB },
    });
    expect(res.status).toBe(401);
  });

  it("无 cookie + subject → 401（subject 不能单独换身份）", async () => {
    const res = await fetch(base + "/api/auth-nh/session", {
      headers: { "x-navhub-subject": idA },
    });
    expect(res.status).toBe(401);
  });
});

describe("账号-G2/G4 auth-nh 字段与镜像自愈（PR1）", () => {
  it("G2-c auth-nh 会话响应含 emailVerified 字段（已验证用户为 true）", async () => {
    const res = await fetch(base + "/api/auth-nh/session", { headers: { cookie: cookieA } });
    expect(res.status).toBe(200);
    const gov = (await res.json()) as Record<string, unknown>;
    expect(gov.emailVerified).toBe(true);
  });

  it("G4-a users 行缺失 → GET auth-nh 后补行且 email_verified 与 provider 一致；二次不重复", async () => {
    await ctx.repo.run("DELETE FROM users WHERE id = ?", [idB]);
    const before = await ctx.repo.raw("SELECT id FROM users WHERE id = ?", [idB]);
    expect(before).toHaveLength(0);
    const res = await fetch(base + "/api/auth-nh/session", { headers: { cookie: cookieB } });
    expect(res.status).toBe(200);
    const rows = await ctx.repo.raw("SELECT id, email_verified FROM users WHERE id = ?", [idB]);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].email_verified)).toBe(1);
    const again = await fetch(base + "/api/auth-nh/session", { headers: { cookie: cookieB } });
    expect(again.status).toBe(200);
    expect(await ctx.repo.raw("SELECT id FROM users WHERE id = ?", [idB])).toHaveLength(1);
  });

  it("G4-b 镜像补行抛错 → 会话仍 200 且审计 account.oauth_mirror_failed（target 不含邮箱明文）", async () => {
    await ctx.repo.run("DELETE FROM users WHERE id = ?", [idB]);
    const repoAny = ctx.repo as unknown as Record<string, unknown>;
    repoAny.upsertOauthUser = async () => { throw new Error("mirror down 186"); };
    try {
      const res = await fetch(base + "/api/auth-nh/session", { headers: { cookie: cookieB } });
      expect(res.status).toBe(200);
    } finally {
      delete repoAny.upsertOauthUser;
    }
    const audits = await ctx.repo.raw(
      "SELECT target FROM audit_logs WHERE action = 'account.oauth_mirror_failed' ORDER BY id DESC LIMIT 1",
      [],
    );
    expect(audits).toHaveLength(1);
    expect(String(audits[0].target ?? "")).not.toContain(USER_B.email);
    // 恢复自愈，避免后续用例受缺行影响
    const healed = await fetch(base + "/api/auth-nh/session", { headers: { cookie: cookieB } });
    expect(healed.status).toBe(200);
    expect(await ctx.repo.raw("SELECT id FROM users WHERE id = ?", [idB])).toHaveLength(1);
  });
});
