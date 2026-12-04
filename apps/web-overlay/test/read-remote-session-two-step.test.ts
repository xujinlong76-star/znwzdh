/**
 * verifyAdminSession / readRemoteSession 两步读的 fail-closed 守卫
 * （2026-12-04 400 轮 W5，方案 B；与 399 轮 readServerSession / proxy.ts 同构）。
 *
 * 背景：治理端点 `GET /api/auth-nh/session` 要求 `x-navhub-subject` 头与 cookie
 * 的会话 user.id 做常量时间比对（ADR-0012 §3 层 2 防串号硬条款，缺头按不匹配
 * fail-closed）。readRemoteSession 原来单步调治理端点、不带 subject 头 → 恒 401 →
 * verifyAdminSession 恒 401 → 34 条管理 API 路由（28 个 route.ts 文件、56 个
 * handler）在无签名网关部署上全灭。方案 B 不动 API 侧，Web 侧补一步：
 *   ① 先调 better-auth 原生 `GET /api/auth/get-session` 拿 user.id（声称值）；
 *   ② 再带该 id 调治理端点，API 侧断言照常执行；
 *   ③ Web 侧交叉核对治理端点返回的 userId 必须等于第一步的 id。
 *
 * 必须守住的失败模式（任一漏掉都是放行未授权请求或误放串号会话）：
 *   ① 无 cookie → 401、不发请求；
 *   ② 原生端点非 2xx / 无 user.id → 401，且不调治理端点；
 *   ③ 治理端点非 2xx / 缺 userId → 401；
 *   ④ 两步身份不一致 → 401（Web 侧防串号交叉核对）；
 *   ⑤ 任一步网络异常 / JSON 解析失败 → 401，不抛；
 *   ⑥ 治理端点无 sid → 401（无法核对吊销）；
 *   ⑦ 已吊销 → 401；⑧ 非白名单用户 → 403。
 * 正常路径：两步 200 且身份一致、白名单命中、未吊销 → ok:true；第二步请求必须带
 * `x-navhub-subject`（值等于第一步的 user.id）。
 *
 * 白名单口径说明：本文件固定 NAVHUB_ADMIN_IDS 为一个无关邮箱（非空），使放行只能
 * 来自 `admin@navhub.local` 固定管理员邮箱规则，而非「未配置白名单 + 非生产放行」
 * 的开发豁免——豁免本身由 admin-guard.test.ts 锁定，这里不重复测。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  hubSessionRevoked: vi.fn(async () => false),
  fetch: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("../src/lib/server/hub", () => ({
  hubSessionRevoked: mocks.hubSessionRevoked,
}));

const COOKIE = "better-auth.session_token=<redacted>";

function setEnv(key: string, value: string | undefined) {
  if (value === undefined) delete (process.env as Record<string, string | undefined>)[key];
  else (process.env as Record<string, string | undefined>)[key] = value;
}

/** 白名单在模块级读取，必须在首次 import auth.ts 前设好；每次重载保证口径新鲜。 */
async function loadAuth() {
  vi.resetModules();
  setEnv("NAVHUB_ADMIN_IDS", "someone-else@example.com");
  setEnv("NODE_ENV", "test");
  return import("../src/lib/auth");
}

type AuthModule = Awaited<ReturnType<typeof loadAuth>>;

interface StepResponse {
  status: number;
  body: unknown;
}

/** 按 URL 分流两步的 mock：原生端点与治理端点各一套返回。 */
function mockTwoSteps(native: StepResponse | Error, governance: StepResponse | Error) {
  mocks.fetch.mockImplementation(async (url: unknown) => {
    const u = String(url);
    const step = u.includes("/api/auth/get-session")
      ? native
      : u.includes("/api/auth-nh/session")
        ? governance
        : null;
    if (step === null) throw new Error("unexpected fetch url: " + u);
    if (step instanceof Error) throw step;
    return {
      ok: step.status >= 200 && step.status < 300,
      status: step.status,
      json: async () => step.body,
    };
  });
}

const NATIVE_OK = { status: 200, body: { session: { id: "sess-1" }, user: { id: "user-1" } } };
const GOV_OK: StepResponse = {
  status: 200,
  body: {
    userId: "user-1",
    email: "admin@navhub.local",
    name: "Admin",
    sid: "sid-1",
    issuedAt: 1,
    passwordVersion: 0,
  },
};

function mockHeaders(cookie: string) {
  mocks.headers.mockResolvedValue({
    get: (name: string) => (name === "cookie" ? cookie : null),
  });
}

let auth: AuthModule;

beforeEach(async () => {
  mocks.headers.mockReset();
  mocks.fetch.mockReset();
  mocks.hubSessionRevoked.mockReset();
  mocks.hubSessionRevoked.mockResolvedValue(false);
  vi.stubGlobal("fetch", mocks.fetch);
  auth = await loadAuth();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => {
  vi.resetModules();
  setEnv("NAVHUB_ADMIN_IDS", undefined);
});

describe("fail-closed ①：无 cookie", () => {
  it("无 cookie → 401 且不发请求", async () => {
    mockHeaders("");
    const r = await auth.verifyAdminSession();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(401);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});

describe("fail-closed ②：原生端点拿不到身份", () => {
  it("原生端点 401 → 401，且不调治理端点", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps({ status: 401, body: { error: "unauthorized" } }, GOV_OK);
    const r = await auth.verifyAdminSession();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(401);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("/api/auth/get-session");
  });

  it("原生端点 200 但 user.id 缺失 → 401，且不调治理端点", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps({ status: 200, body: { session: { id: "sess-1" }, user: null } }, GOV_OK);
    const r = await auth.verifyAdminSession();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(401);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("原生端点 200 但返回 null（无会话）→ 401", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps({ status: 200, body: null }, GOV_OK);
    const r = await auth.verifyAdminSession();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(401);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("原生端点网络异常 → 401 而不是抛", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps(new Error("ECONNREFUSED"), GOV_OK);
    await expect(auth.verifyAdminSession()).resolves.toMatchObject({ ok: false, status: 401 });
  });
});

describe("fail-closed ③：治理端点拒绝或缺字段", () => {
  it("治理端点 401 → 401", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps(NATIVE_OK, { status: 401, body: { error: "未授权" } });
    const r = await auth.verifyAdminSession();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(401);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it("治理端点 200 但缺 userId → 401", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps(NATIVE_OK, { status: 200, body: { email: "a@b.c", sid: "sid-1" } });
    const r = await auth.verifyAdminSession();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(401);
  });

  it("治理端点网络异常 → 401 而不是抛", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps(NATIVE_OK, new Error("ECONNREFUSED"));
    await expect(auth.verifyAdminSession()).resolves.toMatchObject({ ok: false, status: 401 });
  });

  it("治理端点 200 但无 sid → 401（无法核对吊销）", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps(NATIVE_OK, {
      status: 200,
      body: { userId: "user-1", email: "admin@navhub.local", name: "Admin", issuedAt: 1, passwordVersion: 0 },
    });
    const r = await auth.verifyAdminSession();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(401);
  });
});

describe("fail-closed ④：防串号交叉核对（ADR §3 层 2）", () => {
  it("两步身份不一致 → 401", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps(NATIVE_OK, {
      status: 200,
      body: {
        userId: "someone-else",
        email: "admin@navhub.local",
        name: "Admin",
        sid: "sid-1",
        issuedAt: 1,
        passwordVersion: 0,
      },
    });
    const r = await auth.verifyAdminSession();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(401);
  });
});

describe("fail-closed ⑦⑧：吊销与白名单仍在两步读之后执行", () => {
  it("已吊销 → 401", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps(NATIVE_OK, GOV_OK);
    mocks.hubSessionRevoked.mockResolvedValueOnce(true);
    const r = await auth.verifyAdminSession();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(401);
  });

  it("非白名单用户 → 403（白名单判定未被两步读绕过）", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps(
      { status: 200, body: { session: { id: "sess-2" }, user: { id: "user-2" } } },
      {
        status: 200,
        body: {
          userId: "user-2",
          email: "stranger@example.com",
          name: "stranger",
          sid: "sid-2",
          issuedAt: 1,
          passwordVersion: 0,
        },
      },
    );
    const r = await auth.verifyAdminSession();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(403);
  });
});

describe("正常路径：两步 200 且身份一致、白名单命中、未吊销", () => {
  it("返回 ok:true，会话用户即治理端点返回的用户", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps(NATIVE_OK, GOV_OK);
    const r = await auth.verifyAdminSession();
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.user.id).toBe("user-1");
      expect(r.user.email).toBe("admin@navhub.local");
      expect(r.session.user.id).toBe("user-1");
    }
    expect(mocks.hubSessionRevoked).toHaveBeenCalledTimes(1);
  });

  it("第一步走 /api/auth/get-session，第二步走 /api/auth-nh/session", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps(NATIVE_OK, GOV_OK);
    await auth.verifyAdminSession();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("/api/auth/get-session");
    expect(String(mocks.fetch.mock.calls[1][0])).toContain("/api/auth-nh/session");
  });

  it("第二步请求带 x-navhub-subject（值等于第一步的 user.id）——缺它 API 侧恒 401", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps(NATIVE_OK, GOV_OK);
    await auth.verifyAdminSession();
    const secondCall = mocks.fetch.mock.calls[1];
    expect(secondCall[1].headers["x-navhub-subject"]).toBe("user-1");
    // 第一步绝不能带 subject（那时还不知道 user.id）。
    expect("x-navhub-subject" in (mocks.fetch.mock.calls[0][1].headers as object)).toBe(false);
  });

  it("两步请求都带 cookie 头", async () => {
    mockHeaders(COOKIE);
    mockTwoSteps(NATIVE_OK, GOV_OK);
    await auth.verifyAdminSession();
    for (const call of mocks.fetch.mock.calls) {
      expect(call[1].headers.cookie).toBe(COOKIE);
    }
  });
});
