/**
 * DS1204-D 守卫：Web 侧读治理会话必须带 X-Navhub-Subject 头。
 *
 * 背景（2026-12-04 深扫实测）：api 的 GET /api/auth-nh/session 要求
 * X-Navhub-Subject 与会话 user.id 一致（防串号，ADR-0012 §3 层 2），
 * 缺头恒 401。proxy.ts 的 fetchAdminUser、auth-server-session 的
 * readServerSession、lib/auth 的 readRemoteSession 三处都只转发 cookie
 * 不带 subject，于是 /admin 对所有已登录用户恒重定向登录页、
 * verifyAdminSession 恒 401——管理员界面全员不可达。
 *
 * 修复口径：先经 better-auth get-session 验 cookie 取 user.id，
 * 再带 x-navhub-subject 读 auth-nh/session；任一步失败仍 fail-closed。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: mocks.cookies }));

import { readServerSession } from "../src/lib/auth-server-session";

function mockCookieJar(cookie: string) {
  mocks.cookies.mockResolvedValue({
    getAll: () =>
      cookie
        ? cookie.split("; ").map((kv) => {
            const i = kv.indexOf("=");
            return { name: kv.slice(0, i), value: kv.slice(i + 1) };
          })
        : [],
  });
}

function jsonRes(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

beforeEach(() => {
  mocks.cookies.mockReset();
  mocks.fetch.mockReset();
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("readServerSession 带 X-Navhub-Subject", () => {
  it("先 get-session 取 user.id，再带 subject 读 auth-nh/session 并返回会话", async () => {
    mockCookieJar("better-auth.session_token=tok");
    mocks.fetch
      .mockResolvedValueOnce(jsonRes(200, { session: { id: "s1" }, user: { id: "user-42", email: "a@b.c", name: "A" } }))
      .mockResolvedValueOnce(jsonRes(200, { userId: "user-42", email: "a@b.c", name: "A" }));

    const session = await readServerSession();

    expect(session?.user.id).toBe("user-42");
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("/api/auth/get-session");
    expect(String(mocks.fetch.mock.calls[1][0])).toContain("/api/auth-nh/session");
    const headers = mocks.fetch.mock.calls[1][1].headers as Record<string, string>;
    expect(headers["x-navhub-subject"]).toBe("user-42");
  });

  it("get-session 无用户时 fail-closed：不打 auth-nh/session、返回 null", async () => {
    mockCookieJar("better-auth.session_token=tok");
    mocks.fetch.mockResolvedValueOnce(jsonRes(200, null));

    const session = await readServerSession();

    expect(session).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("auth-nh/session 401 时仍 fail-closed 返回 null", async () => {
    mockCookieJar("better-auth.session_token=tok");
    mocks.fetch
      .mockResolvedValueOnce(jsonRes(200, { user: { id: "user-42" } }))
      .mockResolvedValueOnce(jsonRes(401, { error: "未授权" }));

    expect(await readServerSession()).toBeNull();
  });

  it("透传 auth-nh/session 的 provider，canonical 身份不误加 github: 前缀（DS1204-A8）", async () => {
    mockCookieJar("better-auth.session_token=tok");
    mocks.fetch
      .mockResolvedValueOnce(jsonRes(200, { user: { id: "baUser1" } }))
      .mockResolvedValueOnce(jsonRes(200, { userId: "baUser1", email: "a@b.c", name: "A", provider: "credential" }));

    const session = await readServerSession();

    expect(session?.user.provider).toBe("credential");
    const { canonicalUserId } = await import("../src/lib/me-identity");
    expect(canonicalUserId(session?.user)).toBe("credentials:baUser1");
  });
});

describe("三处 auth-nh/session 调用方都带 subject 头（源码守卫）", () => {
  const files = ["src/proxy.ts", "src/lib/auth-server-session.ts", "src/lib/auth.ts"];
  for (const f of files) {
    it(`${f} 含 x-navhub-subject`, () => {
      const src = readFileSync(fileURLToPath(new URL("../" + f, import.meta.url)), "utf8");
      expect(src).toContain("/api/auth-nh/session");
      expect(src).toContain("x-navhub-subject");
      expect(src).toContain("/api/auth/get-session");
    });
  }
});
