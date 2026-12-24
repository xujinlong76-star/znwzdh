/**
 * P0 · better-auth 引入验证（ADR-0012 §4「P0 引入」）。
 *
 * ADR 把迁移拆成 P0→P3，P0 的验收判据是「依赖树出现 better-auth + 最小登录能跑通」，
 * 且**不接任何现有路由**。本文件就是那条判据的可执行形态：
 *
 *   1. 依赖真的能从这里 resolve（不是只写进 package.json 没人装）；
 *   2. 内存适配器下「创建用户 → 登录 → 拿到 session」三步通——证明新栈在本仓的
 *      Next 16 / React 19 / Node 24 组合里能实例化，不存在版本墙；
 *   3. 会话对象带 session.id（后续 P2 要把 session-governance 的治理字段挂在它上面，
 *      拿不到 id 就无从挂起）。
 *
 * 刻意不做的事：不连真实数据库、不注册路由、不碰 next-auth。P0 只证明「能落地」，
 * 真正的替换在 P2。用内存适配器既避免测试期写库，也避免和现有 auth 的任何耦合。
 */
import { describe, expect, it } from "vitest";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";

const SECRET = "p0-minimal-verify-secret-0123456789abcdef";
const EMAIL = "p0-probe@navhub.local";
const PASSWORD = "P0-minimal-pass-123";

/** 每个用例一份干净实例：内存库是对象，复用会让「创建用户」在第二个用例里变成重复注册 */
function makeAuth() {
  const db: Record<string, unknown[]> = { user: [], session: [], account: [], verification: [] };
  const auth = betterAuth({
    database: memoryAdapter(db),
    secret: SECRET,
    baseURL: "http://localhost:3999",
    emailAndPassword: { enabled: true, requireEmailVerification: false },
  });
  return { auth, db };
}

function cookieOf(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  // 只取第一段 name=value：后面的 Path/SameSite 等属性不需要，带上反而会被服务端忽略
  return raw.split(";")[0];
}

describe("better-auth P0 引入：依赖可解析", () => {
  it("能导入 betterAuth 与内存适配器（不是只写在 package.json 里）", () => {
    expect(typeof betterAuth).toBe("function");
    expect(typeof memoryAdapter).toBe("function");
  });

  it("实例化后上下文可用，四张核心表已注册", async () => {
    const { auth } = makeAuth();
    const ctx = await auth.$context;
    expect(ctx).toBeTruthy();
    expect(Object.keys(ctx.tables ?? {}).sort()).toEqual(["account", "session", "user", "verification"]);
  });
});

describe("better-auth P0 引入：最小登录流三步", () => {
  it("① 创建用户 → ② 登录 → ③ 拿到 session", async () => {
    const { auth } = makeAuth();

    // ① 创建用户
    const signUp = await auth.api.signUpEmail({
      body: { email: EMAIL, password: PASSWORD, name: "P0 Probe" },
      asResponse: true,
    });
    expect(signUp.status).toBe(200);
    const signUpBody = await signUp.json();
    expect(signUpBody?.user?.email).toBe(EMAIL);

    // ② 登录（密码正确应发放会话 cookie）
    const signIn = await auth.api.signInEmail({
      body: { email: EMAIL, password: PASSWORD },
      asResponse: true,
    });
    expect(signIn.status).toBe(200);
    const cookie = cookieOf(signIn);
    expect(cookie).toContain("session");

    // ③ 带着 cookie 取会话：拿到用户 + session.id
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
    expect(session?.user?.email).toBe(EMAIL);
    expect(session?.session?.id).toBeTruthy();
  }, 30_000);

  it("密码错误时登录失败，不发放可用会话（fail-closed）", async () => {
    const { auth } = makeAuth();

    await auth.api.signUpEmail({
      body: { email: EMAIL, password: PASSWORD, name: "P0 Probe" },
      asResponse: true,
    });

    const bad = await auth.api.signInEmail({
      body: { email: EMAIL, password: "wrong-password-000" },
      asResponse: true,
    });
    expect(bad.status).toBeGreaterThanOrEqual(400);

    // 失败响应不能带出可用的 session（否则等于认证绕过，与 ADR §6 fail-closed 红线冲突）
    const cookie = cookieOf(bad);
    const session = cookie
      ? await auth.api.getSession({ headers: new Headers({ cookie }) })
      : null;
    expect(session).toBeNull();
  }, 30_000);

  it("无 cookie 时取会话返回 null（未登录不得拿到会话）", async () => {
    const { auth } = makeAuth();
    const session = await auth.api.getSession({ headers: new Headers() });
    expect(session).toBeNull();
  });
});
