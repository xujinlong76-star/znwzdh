/**
 * P2 之后 web 侧认证读取的 fail-closed 守卫。
 *
 * 背景：治理字段不再从本进程解 JWE 得到，而是经 HTTP 问 apps/api 的
 * `GET /api/auth-nh/session`（ADR-0012 §4）。这条路有三个必须守住的失败模式——
 * 任何一个漏掉都是**放行未授权请求**：
 *   ① 无 cookie → 不打端点、直接返回 {}（省一跳且语义不变）
 *   ② 端点非 2xx（401 无会话 / 验签失败 / 字段缺失 / 串号）→ 返回 {}
 *   ③ 端点返回的 userId 与 auth() 给的用户不一致 → 返回 {}（防串号红线，ADR §3 层 2）
 * 另外：网络异常/超时也必须收敛成 {}，不能抛到调用方变成 500。
 *
 * 这个文件取代了已删除的 auth-adapter-p1.test.ts 中与「会话侧 fail-closed」重叠的部分；
 * 那组断言的被测对象（P1 的 auth-adapter 接口层）已随 P2 删除。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: mocks.headers }));

import { readRequestSessionGovernance } from "../src/lib/session-governance";

/** 一个形状最小的已登录会话 */
const SESSION = { user: { id: "user-1" } } as never;

function mockHeaders(cookie: string) {
  mocks.headers.mockResolvedValue(new Headers(cookie ? { cookie } : {}));
}

function mockFetchJson(status: number, body: unknown) {
  mocks.fetch.mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
}

beforeEach(() => {
  mocks.headers.mockReset();
  mocks.fetch.mockReset();
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => {
  vi.resetModules();
});

describe("fail-closed ①：无 cookie / 无会话", () => {
  it("session 为 null → 返回 {} 且不发请求", async () => {
    await expect(readRequestSessionGovernance(null)).resolves.toEqual({});
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("session 缺 user.id → 返回 {} 且不发请求", async () => {
    await expect(readRequestSessionGovernance({ user: {} } as never)).resolves.toEqual({});
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("没有 cookie 头 → 返回 {} 且不发请求（不打端点）", async () => {
    mockHeaders("");
    await expect(readRequestSessionGovernance(SESSION)).resolves.toEqual({});
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});

describe("fail-closed ②：端点拒绝或异常", () => {
  it("端点 401 → 返回 {}", async () => {
    mockHeaders("better-auth.session_token=x");
    mockFetchJson(401, { error: "未授权" });
    await expect(readRequestSessionGovernance(SESSION)).resolves.toEqual({});
  });

  it("端点 500 → 返回 {}", async () => {
    mockHeaders("better-auth.session_token=x");
    mockFetchJson(500, {});
    await expect(readRequestSessionGovernance(SESSION)).resolves.toEqual({});
  });

  it("网络异常（fetch reject）→ 返回 {} 而不是抛", async () => {
    mockHeaders("better-auth.session_token=x");
    mocks.fetch.mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(readRequestSessionGovernance(SESSION)).resolves.toEqual({});
  });

  it("JSON 解析失败 → 返回 {}", async () => {
    mockHeaders("better-auth.session_token=x");
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => { throw new Error("bad json") } });
    await expect(readRequestSessionGovernance(SESSION)).resolves.toEqual({});
  });

  it("端点返回但缺 sid → 返回 {}（字段缺失按无法核验处理）", async () => {
    mockHeaders("better-auth.session_token=x");
    mockFetchJson(200, { userId: "user-1", sid: null, issuedAt: 1, passwordVersion: 0 });
    await expect(readRequestSessionGovernance(SESSION)).resolves.toEqual({});
  });
});

describe("fail-closed ③：防串号红线（原 token.sub !== session.user.id 的等价物）", () => {
  it("端点 userId 与 auth() 用户不一致 → 返回 {}", async () => {
    mockHeaders("better-auth.session_token=x");
    mockFetchJson(200, { userId: "someone-else", sid: "sid-1", issuedAt: 1, passwordVersion: 0 });
    await expect(readRequestSessionGovernance(SESSION)).resolves.toEqual({});
  });

  it("端点缺 userId → 返回 {}", async () => {
    mockHeaders("better-auth.session_token=x");
    mockFetchJson(200, { sid: "sid-1", issuedAt: 1, passwordVersion: 0 });
    await expect(readRequestSessionGovernance(SESSION)).resolves.toEqual({});
  });
});

describe("正常路径：字段完整且身份一致", () => {
  it("返回三个治理字段", async () => {
    mockHeaders("better-auth.session_token=x");
    mockFetchJson(200, { userId: "user-1", sid: "sid-1", issuedAt: 123, passwordVersion: 7 });
    await expect(readRequestSessionGovernance(SESSION)).resolves.toEqual({
      sid: "sid-1",
      issuedAt: 123,
      passwordVersion: 7,
    });
  });

  it("请求带 x-navhub-subject（api 侧据此做常量时间比对）", async () => {
    mockHeaders("better-auth.session_token=x");
    mockFetchJson(200, { userId: "user-1", sid: "sid-1", issuedAt: 1, passwordVersion: 0 });
    await readRequestSessionGovernance(SESSION);
    const call = mocks.fetch.mock.calls[0];
    expect(call[1].headers["x-navhub-subject"]).toBe("user-1");
  });

  it("端点地址走 /api/auth-nh/session", async () => {
    mockHeaders("better-auth.session_token=x");
    mockFetchJson(200, { userId: "user-1", sid: "sid-1", issuedAt: 1, passwordVersion: 0 });
    await readRequestSessionGovernance(SESSION);
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("/api/auth-nh/session");
  });
});
