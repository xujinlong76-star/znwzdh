/**
 * Web 侧读治理会话的单跳守卫（§6.2 单跳化后改写）。
 *
 * 原 DS1204-D 守卫断言「先 get-session 取 user.id，再带 X-Navhub-Subject
 * 读 auth-nh/session」——那是双跳时代的修复口径。§6.2 起 api 的
 * GET /api/auth-nh/session 新增自解模式：不带 subject 头时在 api 进程内
 * 以 better-auth getSession 验 cookie（与旧第一跳同一验签），身份只取
 * 验签结果，治理校验照跑。subject 本就由同一 cookie 的验签结果导出，
 * 旧绑定等式恒真，第一跳纯浪费，故三处调用方（proxy 的 /admin 守卫、
 * readServerSession、readRemoteSession）改为只转发 cookie 单跳直达。
 *
 * 本守卫按新行为改写（不删除）：断言 readServerSession 只发一次
 * auth-nh/session 请求、不带 x-navhub-subject、不打 get-session，
 * 且 fail-closed 与 provider 透传（DS1204-A8）语义不变；源码守卫钉死
 * 三处调用方不再出现 subject 头与 get-session 预取，防双跳回潮。
 * 例外不变：session-governance.ts 的 subject 来自独立已建立会话，
 * 其严格绑定校验保留（由 admin-singlehop.test.ts 守卫）。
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

describe("readServerSession 单跳自解", () => {
  it("只发一次 auth-nh/session 请求：转发 cookie、不带 subject、不打 get-session", async () => {
    mockCookieJar("better-auth.session_token=tok");
    mocks.fetch.mockResolvedValueOnce(jsonRes(200, { userId: "user-42", email: "a@b.c", name: "A" }));

    const session = await readServerSession();

    expect(session?.user.id).toBe("user-42");
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("/api/auth-nh/session");
    expect(String(mocks.fetch.mock.calls[0][0])).not.toContain("/api/auth/get-session");
    const headers = mocks.fetch.mock.calls[0][1].headers as Record<string, string>;
    expect(headers.cookie).toContain("better-auth.session_token=tok");
    expect(headers["x-navhub-subject"]).toBeUndefined();
  });

  it("无 cookie 时 fail-closed：不发请求、返回 null", async () => {
    mockCookieJar("");

    const session = await readServerSession();

    expect(session).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("auth-nh/session 401 时仍 fail-closed 返回 null", async () => {
    mockCookieJar("better-auth.session_token=tok");
    mocks.fetch.mockResolvedValueOnce(jsonRes(401, { error: "未授权" }));

    expect(await readServerSession()).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("auth-nh/session 200 但 userId 缺失时 fail-closed 返回 null", async () => {
    mockCookieJar("better-auth.session_token=tok");
    mocks.fetch.mockResolvedValueOnce(jsonRes(200, { email: "a@b.c" }));

    expect(await readServerSession()).toBeNull();
  });

  it("透传 auth-nh/session 的 provider，canonical 身份不误加 github: 前缀（DS1204-A8）", async () => {
    mockCookieJar("better-auth.session_token=tok");
    mocks.fetch.mockResolvedValueOnce(
      jsonRes(200, { userId: "baUser1", email: "a@b.c", name: "A", provider: "credential" }),
    );

    const session = await readServerSession();

    expect(session?.user.provider).toBe("credential");
    const { canonicalUserId } = await import("../src/lib/me-identity");
    expect(canonicalUserId(session?.user)).toBe("credentials:baUser1");
  });
});

describe("三处 auth-nh/session 调用方单跳（源码守卫）", () => {
  const files = ["src/proxy.ts", "src/lib/auth-server-session.ts", "src/lib/auth.ts"];
  for (const f of files) {
    it(`${f} 直达 auth-nh/session 且无 subject 头、无 get-session 预取`, () => {
      const src = readFileSync(fileURLToPath(new URL("../" + f, import.meta.url)), "utf8");
      expect(src).toContain("/api/auth-nh/session");
      expect(src).not.toContain("x-navhub-subject");
      expect(src).not.toContain("/api/auth/get-session");
    });
  }
});
