/**
 * 后台管理员守卫行为锁定测试（升级改造方案 P0-1 / P0-3）。
 *
 * 背景：next-auth 5.0.0-beta.32 暴露于 2026-07 两个 CVSS 9.1 漏洞
 * （其一为 fail-open 认证绕过，仅影响 v5 beta 线）。在库级补丁缺位期间，
 * 本仓应用层第二道防线（auth.config.ts 的 authorized 回调 + isAdminIdentity
 * 白名单）必须被测试锁定，任何削弱都让 CI 红灯。
 *
 * 同时锁定 P0-1 的 secret 生产 fail-closed 与 2026-11-30 codefix-auth（S-01/S-03/S-05）：
 *   - 任何运行环境无显式 secret → 模块导入即抛错（开发环境同样必配，回退密钥已删除）；
 *   - next build 期（NEXT_PHASE）豁免，否则 Docker Web 镜像构建必挂；构建期用
 *     一次性随机值占位，不再是仓库内写死的回退值；
 *   - NODE_ENV 未设置或非法值 → 导入即抛错；「未设置」不再等同于开发环境；
 *   - 白名单未配置时仅显式开发环境放行，测试环境同样 fail-closed；
 *   - jwt 回调：sub 缺失时不得默认成 'admin'，缺失即拒发 token。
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
  // NEXT_PHASE 同样每次清掉：build 期豁免一旦泄漏，后续「缺 secret 应抛错」
  // 与「NODE_ENV 非法应抛错」的用例都会被静默豁免。
  delete process.env.NEXT_PHASE;
  // 默认给足 secret：只测守卫矩阵的用例不用每个都写一遍；显式传
  // AUTH_SECRET: undefined（或任一 SECRET_KEYS 键）时表示「一个 secret 都没有」。
  if (!SECRET_KEYS.some((k) => k in overrides)) setEnv("AUTH_SECRET", "s".repeat(40));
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
  delete process.env.NEXT_PHASE;
  vi.resetModules();
});

describe("authSecret fail-closed（P0-1 + S-03：回退密钥已删除，任何环境缺 secret 即拒启）", () => {
  it("开发环境无显式 secret → 导入即抛错（回退密钥已删除，开发同样必配）", async () => {
    await expect(
      loadConfig({ NODE_ENV: "development", AUTH_SECRET: undefined })
    ).rejects.toThrow(/AUTH_SECRET/);
  });

  it("测试环境无显式 secret → 导入即抛错", async () => {
    await expect(loadConfig({ NODE_ENV: "test", AUTH_SECRET: undefined })).rejects.toThrow(
      /AUTH_SECRET/
    );
  });

  it("开发环境设置 NAVHUB_SESSION_SECRET → 优先使用显式值", async () => {
    const mod = await loadConfig({ NODE_ENV: "development", NAVHUB_SESSION_SECRET: "x".repeat(40) });
    expect(mod.authSecret).toBe("x".repeat(40));
  });

  it("生产运行期无任何 secret → 导入即抛错（拒绝带着公开密钥裸奔）", async () => {
    await expect(
      loadConfig({ NODE_ENV: "production", NEXT_PHASE: undefined, AUTH_SECRET: undefined })
    ).rejects.toThrow(/AUTH_SECRET/);
  });

  it("next build 期（NEXT_PHASE）豁免 → 镜像构建不因缺 secret 失败；占位值是一次性随机的", async () => {
    const mod = await loadConfig({
      NODE_ENV: "production",
      NEXT_PHASE: "phase-production-build",
      AUTH_SECRET: undefined,
    });
    expect(mod.authSecret).toMatch(/^build-only-/);
    expect(mod.authSecret.length).toBeGreaterThan(40);
    const again = await loadConfig({
      NODE_ENV: "production",
      NEXT_PHASE: "phase-production-build",
      AUTH_SECRET: undefined,
    });
    expect(again.authSecret).not.toBe(mod.authSecret);
  });

  it("生产运行期有显式 AUTH_SECRET → 正常使用", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", AUTH_SECRET: "s".repeat(40) });
    expect(mod.authSecret).toBe("s".repeat(40));
  });
});

describe("NODE_ENV 启动期校验（S-01：未设置不再等同于开发）", () => {
  it("NODE_ENV 未设置 → 导入即抛错", async () => {
    await expect(loadConfig({ NODE_ENV: undefined })).rejects.toThrow(/NODE_ENV/);
  });

  it("NODE_ENV 非法值 → 导入即抛错", async () => {
    await expect(loadConfig({ NODE_ENV: "staging" })).rejects.toThrow(/NODE_ENV/);
    await expect(loadConfig({ NODE_ENV: "" })).rejects.toThrow(/NODE_ENV/);
  });

  it("NODE_ENV 三值之一 → 正常加载", async () => {
    for (const env of ["production", "development", "test"]) {
      const mod = await loadConfig({ NODE_ENV: env });
      expect(typeof mod.authSecret).toBe("string");
    }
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

  it("白名单命中（大小写不敏感）→ 放行", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "KouDev,dev@example.com" });
    expect(authorizedOf(mod)(asUser({ email: "DEV@example.com" }))).toBe(true);
    expect(authorizedOf(mod)(asUser({ name: "koudev" }))).toBe(true);
  });

  it("白名单已配置但身份不命中 → 拒绝（横向越权防护）", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "koudev" });
    expect(authorizedOf(mod)(asUser({ email: "stranger@example.com" }))).toBe(false);
  });

  it("白名单未配置 + 生产环境 → fail-closed 拒绝", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "" });
    expect(authorizedOf(mod)(asUser({ email: "anyone@example.com" }))).toBe(false);
  });

  it("白名单未配置 + 开发环境 → 放行（本地调试不回归）", async () => {
    const mod = await loadConfig({ NODE_ENV: "development", NAVHUB_ADMIN_IDS: "" });
    expect(authorizedOf(mod)(asUser({ email: "anyone@example.com" }))).toBe(true);
  });

  it("非 /admin 路径 → 一律放行（公开页不受影响）", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "" });
    expect(authorizedOf(mod)({ auth: null, request: { nextUrl: { pathname: "/" } } })).toBe(true);
  });
});

describe("isAdminAccessAllowed（proxy / authorized / verifyAdminSession 的唯一口径）", () => {
  it("未登录 → false；凭证管理员（固定 id 或固定邮箱）→ true", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "koudev" });
    expect(mod.isAdminAccessAllowed(null)).toBe(false);
    expect(mod.isAdminAccessAllowed(undefined)).toBe(false);
    expect(mod.isAdminAccessAllowed({ id: "admin" })).toBe(true);
    expect(mod.isAdminAccessAllowed({ email: "admin@navhub.local" })).toBe(true);
  });

  it("只有 role='admin' 的历史 session → 不放行（role 曾被默认成 admin，不能再据此授权）", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "koudev" });
    expect(mod.isAdminAccessAllowed({ id: "gh-1", email: "stranger@example.com", role: "admin" })).toBe(false);
  });

  it("白名单未配置：生产 fail-closed / 开发放行 / 测试 fail-closed", async () => {
    const prod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "" });
    expect(prod.isAdminAccessAllowed({ id: "gh-1", email: "anyone@example.com" })).toBe(false);
    const dev = await loadConfig({ NODE_ENV: "development", NAVHUB_ADMIN_IDS: "" });
    expect(dev.isAdminAccessAllowed({ id: "gh-1", email: "anyone@example.com" })).toBe(true);
    // S-01：测试环境不再享受开发豁免
    const test = await loadConfig({ NODE_ENV: "test", NAVHUB_ADMIN_IDS: "" });
    expect(test.isAdminAccessAllowed({ id: "gh-1", email: "anyone@example.com" })).toBe(false);
  });

  it("白名单命中（邮箱或登录名，大小写不敏感）→ 放行；未命中 → 拒绝", async () => {
    const mod = await loadConfig({ NODE_ENV: "production", NAVHUB_ADMIN_IDS: "KouDev,dev@example.com" });
    expect(mod.isAdminAccessAllowed({ email: "DEV@example.com" })).toBe(true);
    expect(mod.isAdminAccessAllowed({ name: "koudev" })).toBe(true);
    expect(mod.isAdminAccessAllowed({ email: "stranger@example.com", name: "stranger" })).toBe(false);
  });
});

describe("isAdminIdentity", () => {
  it("空值与未命中 → false", async () => {
    const mod = await loadConfig({ NODE_ENV: "development", NAVHUB_ADMIN_IDS: "koudev" });
    expect(mod.isAdminIdentity(undefined)).toBe(false);
    expect(mod.isAdminIdentity(null)).toBe(false);
    expect(mod.isAdminIdentity("")).toBe(false);
    expect(mod.isAdminIdentity("other")).toBe(false);
  });

  it("命中忽略大小写", async () => {
    const mod = await loadConfig({ NODE_ENV: "development", NAVHUB_ADMIN_IDS: "KouDev" });
    expect(mod.isAdminIdentity("koudev")).toBe(true);
    expect(mod.isAdminIdentity("KOUDEV")).toBe(true);
  });
});

describe("jwt 回调：sub 缺失不得默认成 'admin'（S-05）", () => {
  type JwtArgs = {
    token: Record<string, unknown>;
    user?: Record<string, unknown>;
    account?: Record<string, unknown>;
  };
  type JwtCallback = (args: JwtArgs) => Promise<Record<string, unknown> | null>;

  function jwtOf(mod: AuthConfigModule) {
    return mod.authConfig.callbacks.jwt as unknown as JwtCallback;
  }

  it("user 有 id → sub 取 user.id", async () => {
    const mod = await loadConfig({ NODE_ENV: "development" });
    const token = await jwtOf(mod)({ token: {}, user: { id: "user-1", role: "user" } });
    expect(token).toMatchObject({ sub: "user-1" });
  });

  it("user 无 id 且 token 也无 sub → 返回 null（拒发 token，不默认 admin）", async () => {
    const mod = await loadConfig({ NODE_ENV: "development" });
    await expect(jwtOf(mod)({ token: {}, user: { role: "user" } })).resolves.toBeNull();
  });

  it("既有 token.sub 保留，不被改写成 admin", async () => {
    const mod = await loadConfig({ NODE_ENV: "development" });
    const token = await jwtOf(mod)({ token: { sub: "old-sub" }, user: { role: "user" } });
    expect(token).toMatchObject({ sub: "old-sub" });
  });
});
