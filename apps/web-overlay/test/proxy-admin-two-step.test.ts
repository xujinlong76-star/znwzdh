/**
 * proxy 中间件 /admin 守卫的两步读 fail-closed 守卫（2026-12-04 399 轮，方案 B）。
 *
 * 背景：中间件 `fetchAdminUser` 与 `readServerSession` 同构，也直接调治理端点
 * `GET /api/auth-nh/session`；但它原来同样不带 `x-navhub-subject` 头，在无签名
 * 网关的部署上恒 401，/admin 全站 307。2026-12-04 E2E trace 实锤：登录 POST 200
 * 后 `/admin/tokens?_rsc` 仍 307，且 Location 带 callbackUrl——该 307 来自本
 * 中间件（`guardAdmin` 的 redirect 格式），而非 layout；只修 readServerSession
 * 救不了 E2E。本文件锁定中间件同样走两步读：
 *   ① 先调 better-auth 原生 `GET /api/auth/get-session` 拿 user.id；
 *   ② 再带该 id 调治理端点，API 侧断言照常执行；
 *   ③ 交叉核对治理端点 userId 必须等于第一步的 id。
 * 任一步失败 → 307 回登录页（fail-closed），绝不放行。
 *
 * 不测 AccessDenied 分支：白名单口径由 auth-guard.test.ts 锁定；且测试环境
 * ADMIN_IDS 为空时非生产环境任何登录用户都放行，该分支需 env 受控动态导入
 * 才能稳定断言，与本文件的两步读主题无关。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
}));

vi.mock("next/server", () => {
  class NextResponse extends Response {
    static redirect(url: string | URL) {
      return new NextResponse(null, { status: 307, headers: { Location: String(url) } });
    }
    static next() {
      return new NextResponse(null, { status: 200, headers: { "x-middleware-next": "1" } });
    }
  }
  return { NextResponse };
});

import proxy, { config } from "../src/proxy";

const COOKIE = "better-auth.session_token=<redacted>";

function fakeReq(pathname: string, cookie: string) {
  return {
    url: `http://localhost:3200${pathname}`,
    nextUrl: { pathname },
    headers: new Headers(cookie ? { cookie } : {}),
    cookies: { get: () => undefined },
  } as never;
}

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
const GOV_OK = {
  status: 200,
  body: { userId: "user-1", email: "admin@navhub.local", name: "Admin" },
};

function locationOf(res: Response): string {
  return res.headers.get("Location") ?? "";
}

beforeEach(() => {
  mocks.fetch.mockReset();
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => {
  vi.resetModules();
});

describe("非 /admin 路径不进守卫", () => {
  it("/me 直接放行，不发请求", async () => {
    const res = (await proxy(fakeReq("/me", COOKIE))) as Response;
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});

describe("fail-closed ①：无 cookie", () => {
  it("无 cookie → 307 回登录页（带 callbackUrl），不发请求", async () => {
    const res = (await proxy(fakeReq("/admin/tokens", ""))) as Response;
    expect(res.status).toBe(307);
    expect(locationOf(res)).toContain("/auth/signin?callbackUrl=");
    expect(locationOf(res)).toContain(encodeURIComponent("http://localhost:3200/admin/tokens"));
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});

describe("fail-closed ②：原生端点拿不到身份", () => {
  it("原生端点 401 → 307 回登录页，且不调治理端点", async () => {
    mockTwoSteps({ status: 401, body: { error: "unauthorized" } }, GOV_OK);
    const res = (await proxy(fakeReq("/admin/tokens", COOKIE))) as Response;
    expect(res.status).toBe(307);
    expect(locationOf(res)).toContain("/auth/signin?callbackUrl=");
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("/api/auth/get-session");
  });

  it("原生端点 200 但 user.id 缺失 → 307 回登录页，且不调治理端点", async () => {
    mockTwoSteps({ status: 200, body: { session: { id: "sess-1" }, user: null } }, GOV_OK);
    const res = (await proxy(fakeReq("/admin/tokens", COOKIE))) as Response;
    expect(res.status).toBe(307);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("原生端点网络异常 → 307 回登录页而不是抛", async () => {
    mockTwoSteps(new Error("ECONNREFUSED"), GOV_OK);
    const res = (await proxy(fakeReq("/admin/tokens", COOKIE))) as Response;
    expect(res.status).toBe(307);
  });
});

describe("fail-closed ③：治理端点拒绝或缺字段", () => {
  it("治理端点 401 → 307 回登录页", async () => {
    mockTwoSteps(NATIVE_OK, { status: 401, body: { error: "未授权" } });
    const res = (await proxy(fakeReq("/admin/tokens", COOKIE))) as Response;
    expect(res.status).toBe(307);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it("治理端点 200 但缺 userId → 307 回登录页", async () => {
    mockTwoSteps(NATIVE_OK, { status: 200, body: { email: "a@b.c" } });
    const res = (await proxy(fakeReq("/admin/tokens", COOKIE))) as Response;
    expect(res.status).toBe(307);
  });
});

describe("fail-closed ④：防串号交叉核对（ADR §3 层 2）", () => {
  it("两步身份不一致 → 307 回登录页", async () => {
    mockTwoSteps(NATIVE_OK, {
      status: 200,
      body: { userId: "someone-else", email: "admin@navhub.local", name: "Admin" },
    });
    const res = (await proxy(fakeReq("/admin/tokens", COOKIE))) as Response;
    expect(res.status).toBe(307);
  });
});

describe("正常路径：两步 200 且身份一致（管理员）", () => {
  it("放行（next），不重定向", async () => {
    mockTwoSteps(NATIVE_OK, GOV_OK);
    const res = (await proxy(fakeReq("/admin/tokens", COOKIE))) as Response;
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(locationOf(res)).toBe("");
  });

  it("第一步走 /api/auth/get-session，第二步走 /api/auth-nh/session 且带 subject 头", async () => {
    mockTwoSteps(NATIVE_OK, GOV_OK);
    await proxy(fakeReq("/admin/tokens", COOKIE));
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("/api/auth/get-session");
    expect(String(mocks.fetch.mock.calls[1][0])).toContain("/api/auth-nh/session");
    expect(mocks.fetch.mock.calls[1][1].headers["x-navhub-subject"]).toBe("user-1");
  });

  it("两步请求都带 cookie 头", async () => {
    mockTwoSteps(NATIVE_OK, GOV_OK);
    await proxy(fakeReq("/admin/tokens", COOKIE));
    for (const call of mocks.fetch.mock.calls) {
      expect(String(call[1].headers.cookie)).toContain("better-auth.session_token=");
    }
  });
});

describe("matcher 口径", () => {
  it("matcher 覆盖 /admin/:path*", () => {
    expect(config.matcher).toContain("/admin/:path*");
  });
});
