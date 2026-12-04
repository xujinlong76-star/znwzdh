/**
 * readServerSession 两步读的 fail-closed 守卫（2026-12-04 399 轮，方案 B）。
 *
 * 背景：治理端点 `GET /api/auth-nh/session` 要求 `x-navhub-subject` 头与 cookie
 * 的会话 user.id 做常量时间比对（ADR-0012 §3 层 2 防串号硬条款，缺头按不匹配
 * fail-closed）。单步读拿不到 subject，恒 401、后台 layout 恒 307。
 * 方案 B 不动 API 侧，Web 侧补一步：
 *   ① 先调 better-auth 原生 `GET /api/auth/get-session` 拿 user.id（声称值）；
 *   ② 再带该 id 调治理端点，API 侧断言照常执行；
 *   ③ Web 侧交叉核对治理端点返回的 userId 必须等于第一步的 id。
 *
 * 必须守住的失败模式（任一漏掉都是放行未授权请求或误放串号会话）：
 *   ① 无 cookie → 不发请求、返回 null；
 *   ② 原生端点非 2xx / 无 user.id → 返回 null，且不调治理端点；
 *   ③ 治理端点非 2xx / 缺 userId → 返回 null；
 *   ④ 两步身份不一致 → 返回 null（Web 侧防串号交叉核对）；
 *   ⑤ 任一步网络异常 / JSON 解析失败 → 返回 null，不抛。
 * 正常路径：两步 200 且身份一致 → 返回会话；第二步请求必须带
 * `x-navhub-subject`（值等于第一步的 user.id）。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: mocks.cookies }));

import { readServerSession } from "../src/lib/auth-server-session";

const COOKIE = "better-auth.session_token=<redacted>";

function mockCookies(cookie: string) {
  mocks.cookies.mockResolvedValue({
    getAll: () => (cookie ? [{ name: "better-auth.session_token", value: "tok-1" }] : []),
  });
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

beforeEach(() => {
  mocks.cookies.mockReset();
  mocks.fetch.mockReset();
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => {
  vi.resetModules();
});

describe("fail-closed ①：无 cookie", () => {
  it("无 cookie → 返回 null 且不发请求", async () => {
    mockCookies("");
    await expect(readServerSession()).resolves.toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});

describe("fail-closed ②：原生端点拿不到身份", () => {
  it("原生端点 401 → 返回 null，且不调治理端点", async () => {
    mockCookies(COOKIE);
    mockTwoSteps({ status: 401, body: { error: "unauthorized" } }, GOV_OK);
    await expect(readServerSession()).resolves.toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("/api/auth/get-session");
  });

  it("原生端点 200 但 user.id 缺失 → 返回 null，且不调治理端点", async () => {
    mockCookies(COOKIE);
    mockTwoSteps({ status: 200, body: { session: { id: "sess-1" }, user: null } }, GOV_OK);
    await expect(readServerSession()).resolves.toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("原生端点 200 但返回 null（无会话）→ 返回 null", async () => {
    mockCookies(COOKIE);
    mockTwoSteps({ status: 200, body: null }, GOV_OK);
    await expect(readServerSession()).resolves.toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("原生端点网络异常 → 返回 null 而不是抛", async () => {
    mockCookies(COOKIE);
    mockTwoSteps(new Error("ECONNREFUSED"), GOV_OK);
    await expect(readServerSession()).resolves.toBeNull();
  });
});

describe("fail-closed ③：治理端点拒绝或缺字段", () => {
  it("治理端点 401 → 返回 null", async () => {
    mockCookies(COOKIE);
    mockTwoSteps(NATIVE_OK, { status: 401, body: { error: "未授权" } });
    await expect(readServerSession()).resolves.toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it("治理端点 200 但缺 userId → 返回 null", async () => {
    mockCookies(COOKIE);
    mockTwoSteps(NATIVE_OK, { status: 200, body: { email: "a@b.c" } });
    await expect(readServerSession()).resolves.toBeNull();
  });

  it("治理端点网络异常 → 返回 null 而不是抛", async () => {
    mockCookies(COOKIE);
    mockTwoSteps(NATIVE_OK, new Error("ECONNREFUSED"));
    await expect(readServerSession()).resolves.toBeNull();
  });
});

describe("fail-closed ④：防串号交叉核对（ADR §3 层 2）", () => {
  it("两步身份不一致 → 返回 null", async () => {
    mockCookies(COOKIE);
    mockTwoSteps(NATIVE_OK, {
      status: 200,
      body: { userId: "someone-else", email: "x@y.z", name: "X" },
    });
    await expect(readServerSession()).resolves.toBeNull();
  });
});

describe("正常路径：两步 200 且身份一致", () => {
  it("返回会话（email/name 透传，image 保持 null）", async () => {
    mockCookies(COOKIE);
    mockTwoSteps(NATIVE_OK, GOV_OK);
    await expect(readServerSession()).resolves.toEqual({
      user: { id: "user-1", email: "admin@navhub.local", name: "Admin", image: null },
    });
  });

  it("第一步走 /api/auth/get-session，第二步走 /api/auth-nh/session", async () => {
    mockCookies(COOKIE);
    mockTwoSteps(NATIVE_OK, GOV_OK);
    await readServerSession();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("/api/auth/get-session");
    expect(String(mocks.fetch.mock.calls[1][0])).toContain("/api/auth-nh/session");
  });

  it("第二步请求带 x-navhub-subject（值等于第一步的 user.id）", async () => {
    mockCookies(COOKIE);
    mockTwoSteps(NATIVE_OK, GOV_OK);
    await readServerSession();
    const secondCall = mocks.fetch.mock.calls[1];
    expect(secondCall[1].headers["x-navhub-subject"]).toBe("user-1");
  });

  it("两步请求都带 cookie 头", async () => {
    mockCookies(COOKIE);
    mockTwoSteps(NATIVE_OK, GOV_OK);
    await readServerSession();
    for (const call of mocks.fetch.mock.calls) {
      expect(String(call[1].headers.cookie)).toContain("better-auth.session_token=tok-1");
    }
  });
});
