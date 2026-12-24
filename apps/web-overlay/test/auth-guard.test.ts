/**
 * 后台管理员守卫行为锁定测试（升级改造方案 P0-1 / P0-3）。
 *
 * 背景：next-auth 5.0.0-beta.32 暴露于 2026-07 两个 CVSS 9.1 漏洞
 * （其一为 fail-open 认证绕过，仅影响 v5 beta 线）。在库级补丁缺位期间，
 * 本仓应用层第二道防线（auth.config.ts 的 authorized 回调 + isAdminIdentity
 * 白名单）必须被测试锁定，任何削弱都让 CI 红灯。
 *
 * 同时锁定 P0-1 的 secret 生产 fail-closed：
 *   - 生产运行期无显式 secret → 模块导入即抛错（拒绝带着公开密钥启动）；
 *   - next build 期（NEXT_PHASE）豁免，否则 Docker Web 镜像构建必挂；
 *   - 开发环境无显式 secret → 一次性随机密钥（R51：写死回退值已删除，
 *     本地 session 不跨进程保留）。
 * 另锁定 R50/R56/R57（2026-12-05 安全审计）：
 *   - 白名单缺省在所有环境一律拒绝，仅 NAVHUB_ALLOW_DEV_ADMIN=1 + 非生产 opt-in；
 *   - 白名单只接受邮箱条目，`name` 回退已删除；
 *   - `id === 'admin'` 固定放行与 JWT `|| 'admin'` 兜底已删除。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SECRET_KEYS = ["AUTH_SECRET", "NEXTAUTH_SECRET", "NAVHUB_SESSION_SECRET"] as const;

type AuthConfigModule = typeof import("../src/lib/auth.config");

let savedNodeEnv: string | undefined;

/** process.env.NODE_ENV 在 @types/node 里是只读字面量类型，测试需要动态改写 */
function setEnv(key: string, value: string) {
  (process.env as Record<string, string | undefined>)[key] = value;
}

function clearSecrets() {
  for (const k of SECRET_KEYS) delete process.env[k];
}

/** 在受控环境下动态加载 auth.config（模块级读取 env，必须 import 前设好） */
async function loadConfig(
  overrides: Record<string, string | undefined> = {}
): Promise<AuthConfigModule> {
  vi.resetModules();
  clearSecrets();
  delete process.env.NAVHUB_ADMIN_IDS;
  delete process.env.NAVHUB_ALLOW_DEV_ADMIN;
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else setEnv(k, v);
  }
  return import("../src/lib/auth.config");
}

type AuthorizedArgs = {
  auth: { user?: { email?: string; name?: string; role?: string; id?: string } } | null;
  request: { nextUrl: { pathname: string } };
};

function authorizedOf(mod: AuthConfigModule) {
  return mod.authConfig.callbacks.authorized as unknown as (a: AuthorizedArgs) => boolean;
}

function asUser(user: { email?: string; name?: string; role?: string; id?: string }) {
  return { auth: { user }, request: { nextUrl: { pathname: "/admin/tokens" } } };
}

beforeEach(() => {
  savedNodeEnv = process.env.NODE_ENV;
});

afterEach(() => {
  if (savedNodeEnv !== undefined) setEnv("NODE_ENV", savedNodeEnv);
  clearSecrets();
  delete process.env.NAVHUB_ADMIN_IDS;
  delete process.env.NAVHUB_ALLOW_DEV_ADMIN;
  vi.resetModules();
});

describe("authSecret 生产 fail-closed（P0-1）", () => {
  it("开发环境无显式 secret → 一次性随机密钥（写死回退值已删除，R51）", async () => {
    const a = await loadConfig({ NODE_ENV: "development" });
    const b = await loadConfig({ NODE_ENV: "development" });
    for (const mod of [a, b]) {
      expect(mod.authSecret).toMatch(/^[0-9a-f]{64}$/);
      expect(mod.authSecret).not.toBe("navhub-session-secret-dev-default-32-chars-long-auth-key");
    }
    // 两次加载各得一把：随机密钥不跨进程复用
    expect(a.authSecret).not.toBe(b.authSecret);
  });

  it("开发环境设置 NAVHUB_SESSION_SECRET → 优先使用显式值", async () => {
    const mod = await loadConfig({ NODE_ENV: "development", NAVHUB_SESSION_SECRET: "x".repeat(40) });
    expect(mod.authSecret).toBe("x".repeat(40));
  });

  it("生产运行期无任何 secret → 导入即抛错（拒绝带着公开密钥裸奔）", async () => {
    await expect(loadConfig({ NODE_ENV: "production", NEXT_PHASE: undefined })).rejects.toThrow(
      /AUTH_SECRET/
    );
  });

  it("next build 期（NEXT_PHASE）豁免 → 镜像构建不因缺 secret 失败（随机密钥）", async () => {
    const mod = await loadConfig({
      NODE_ENV: "production",
      NEXT_PHASE: "phase-production-build",
    });
    expect(mod.authSecret).toMatch(/^[0-9a-f]{64}$/);
  });

  it("生产运行期有显式 AUTH_SECRET → 正常使用", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", AUTH_SECRET: "s".repeat(40) });
    expect(mod.authSecret).toBe("s".repeat(40));
  });
});

describe("authorized 回调：/admin 守卫矩阵", () => {
  it("未登录访问 /admin → 拒绝", async () => {
    const mod = await loadConfig({ NODE_ENV: "development" });
    expect(authorizedOf(mod)({ auth: null, request: { nextUrl: { pathname: "/admin" } } })).toBe(false);
  });

  it("本地管理员身份（admin@navhub.local）→ 放行", async () => {
    const mod = await loadConfig({ NODE_ENV: "development" });
    expect(
      authorizedOf(mod)(asUser({ email: "admin@navhub.local", id: "admin", role: "admin" }))
    ).toBe(true);
  });

  it("白名单命中（仅邮箱，大小写不敏感）→ 放行；登录名条目已忽略（R56）", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "KouDev,dev@example.com" });
    expect(authorizedOf(mod)(asUser({ email: "DEV@example.com" }))).toBe(true);
    // "KouDev" 是非邮箱条目，白名单解析时已丢弃，name 回退也已删除
    expect(authorizedOf(mod)(asUser({ name: "koudev" }))).toBe(false);
  });

  it("白名单已配置但身份不命中 → 拒绝（横向越权防护）", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "admin@example.com" });
    expect(authorizedOf(mod)(asUser({ email: "stranger@example.com" }))).toBe(false);
  });

  it("白名单未配置 + 生产环境 → fail-closed 拒绝", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "" });
    expect(authorizedOf(mod)(asUser({ email: "anyone@example.com" }))).toBe(false);
  });

  it("白名单未配置 + 开发环境 → 默认拒绝（R50：非生产放行已删除）", async () => {
    const mod = await loadConfig({ NODE_ENV: "development", NAVHUB_ADMIN_IDS: "" });
    expect(authorizedOf(mod)(asUser({ email: "anyone@example.com" }))).toBe(false);
  });

  it("白名单未配置 + 开发环境 + NAVHUB_ALLOW_DEV_ADMIN=1 → opt-in 放行", async () => {
    const mod = await loadConfig({
      NODE_ENV: "development",
      NAVHUB_ADMIN_IDS: "",
      NAVHUB_ALLOW_DEV_ADMIN: "1",
    });
    expect(authorizedOf(mod)(asUser({ email: "anyone@example.com" }))).toBe(true);
  });

  it("白名单未配置 + 生产环境 + NAVHUB_ALLOW_DEV_ADMIN=1 → 开关被忽略仍拒绝", async () => {
    const mod = await loadConfig({
      NODE_ENV: "production",
      NAVHUB_ADMIN_IDS: "",
      NAVHUB_ALLOW_DEV_ADMIN: "1",
    });
    expect(authorizedOf(mod)(asUser({ email: "anyone@example.com" }))).toBe(false);
  });

  it("非 /admin 路径 → 一律放行（公开页不受影响）", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "" });
    expect(authorizedOf(mod)({ auth: null, request: { nextUrl: { pathname: "/" } } })).toBe(true);
  });
});

describe("isAdminAccessAllowed（proxy / authorized / verifyAdminSession 的唯一口径）", () => {
  it("未登录 → false；固定邮箱管理员 → true；固定 id 不再放行（R57）", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "admin@example.com" });
    expect(mod.isAdminAccessAllowed(null)).toBe(false);
    expect(mod.isAdminAccessAllowed(undefined)).toBe(false);
    expect(mod.isAdminAccessAllowed({ id: "admin" })).toBe(false);
    expect(mod.isAdminAccessAllowed({ email: "admin@navhub.local" })).toBe(true);
  });

  it("只有 role='admin' 的历史 session → 不放行（role 曾被默认成 admin，不能再据此授权）", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "admin@example.com" });
    expect(mod.isAdminAccessAllowed({ id: "gh-1", email: "stranger@example.com", role: "admin" })).toBe(false);
  });

  it("白名单未配置：生产与非生产一律拒绝（R50），仅 dev opt-in 放行", async () => {
    const prod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "" });
    expect(prod.isAdminAccessAllowed({ id: "gh-1", email: "anyone@example.com" })).toBe(false);
    const dev = await loadConfig({ NODE_ENV: "development", NAVHUB_ADMIN_IDS: "" });
    expect(dev.isAdminAccessAllowed({ id: "gh-1", email: "anyone@example.com" })).toBe(false);
    const devOptIn = await loadConfig({
      NODE_ENV: "development",
      NAVHUB_ADMIN_IDS: "",
      NAVHUB_ALLOW_DEV_ADMIN: "1",
    });
    expect(devOptIn.isAdminAccessAllowed({ id: "gh-1", email: "anyone@example.com" })).toBe(true);
  });

  it("白名单命中（仅邮箱，大小写不敏感）→ 放行；name 回退已删除（R56）", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "KouDev,dev@example.com" });
    expect(mod.isAdminAccessAllowed({ email: "DEV@example.com" })).toBe(true);
    expect(mod.isAdminAccessAllowed({ name: "koudev" })).toBe(false);
    expect(mod.isAdminAccessAllowed({ email: "stranger@example.com", name: "stranger" })).toBe(false);
  });
});

describe("isAdminIdentity", () => {
  it("空值与未命中 → false", async () => {
    const mod = await loadConfig({ NODE_ENV: "development", NAVHUB_ADMIN_IDS: "admin@example.com" });
    expect(mod.isAdminIdentity(undefined)).toBe(false);
    expect(mod.isAdminIdentity(null)).toBe(false);
    expect(mod.isAdminIdentity("")).toBe(false);
    expect(mod.isAdminIdentity("other")).toBe(false);
  });

  it("命中忽略大小写；非邮箱条目进不了白名单（R56）", async () => {
    const mod = await loadConfig({ NODE_ENV: "development", NAVHUB_ADMIN_IDS: "KouDev,Admin@Example.com" });
    expect(mod.isAdminIdentity("koudev")).toBe(false);
    expect(mod.isAdminIdentity("admin@example.com")).toBe(true);
    expect(mod.isAdminIdentity("ADMIN@EXAMPLE.COM")).toBe(true);
  });
});

describe("jwt 回调（R57）：无 id 用户不得变成 sub='admin'", () => {
  type JwtArgs = {
    token: { sub?: string; sid?: string };
    user?: { id?: string; email?: string | null } | null;
    account?: { provider?: string } | null;
  };
  async function runJwt(mod: AuthConfigModule, args: JwtArgs) {
    const jwt = mod.authConfig.callbacks.jwt as unknown as (a: JwtArgs) => Promise<{ sub?: string }>;
    return jwt(args);
  }

  it("user.id 为空 → sub 不落到 'admin'", async () => {
    const mod = await loadConfig({ NODE_ENV: "development" });
    const token = await runJwt(mod, { token: {}, user: { email: "x@example.com" }, account: null });
    expect(token.sub).not.toBe("admin");
    expect(token.sub).toBeUndefined();
  });

  it("user.id 存在 → sub 取 user.id", async () => {
    const mod = await loadConfig({ NODE_ENV: "development" });
    const token = await runJwt(mod, { token: {}, user: { id: "gh-123", email: "x@example.com" }, account: null });
    expect(token.sub).toBe("gh-123");
  });
});
