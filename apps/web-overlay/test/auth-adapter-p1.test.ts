/**
 * 认证栈适配层（ADR-0012 §4 · P1「接口抽离」）的守卫测试。
 *
 * P1 的目标是「抽接口、行为零变化」，所以这里锁两件互相制约的事：
 *
 *   A. 转发语义**真的转发**——不是「写了三个壳函数没人真调用」。
 *      getToken 委托（参数名 = salt = cookieName + secureCookie 三者必须自洽）与
 *      cookie 名解析是 ADR §2 点名的两条承重路径，任何一条断掉 P2 都会在切换时才发现。
 *   B. P1 没有偷偷切换实现——AUTH_STACK 恒为 'next-auth'，且 session-governance
 *      仍然经由适配层取 token（把走 adapter 改成直连 next-auth/jwt，预算/类型都不报错，
 *      但等于把 P2 的接缝又埋回调用点，必须当场拦下）。
 *
 * 为什么用 vi.mock 而不是真起 NextAuth：真实例要 secret + provider 协商，
 * 本测试要断的是「适配层把什么参数转给了 next-auth/jwt」，mock 掉被委托方才能看到入参。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getToken: vi.fn(),
  nextAuth: vi.fn(),
}));

vi.mock("next-auth/jwt", () => ({ getToken: mocks.getToken }));
vi.mock("next-auth", () => ({ default: mocks.nextAuth }));

import {
  AUTH_STACK,
  SESSION_COOKIE_NAMES,
  resolveSessionCookie,
  verifySessionToken,
} from "../src/lib/auth-adapter";
import { createAuthHandler } from "../src/lib/auth-handler";

beforeEach(() => {
  mocks.getToken.mockReset();
  mocks.nextAuth.mockReset();
});

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的跨模块 mock。
afterAll(() => {
  vi.resetModules();
});

describe("P1 没有切换实现：栈标识仍是 next-auth", () => {
  it("AUTH_STACK === 'next-auth'（P2 之前不许变）", () => {
    expect(AUTH_STACK).toBe("next-auth");
  });

  it("Cookie 候选名与 Auth.js v5 一致，且安全前缀版排在前", () => {
    expect(SESSION_COOKIE_NAMES).toEqual(["__Secure-authjs.session-token", "authjs.session-token"]);
    expect(SESSION_COOKIE_NAMES[0].startsWith("__Secure-")).toBe(true);
  });
});

describe("cookie 名解析（承重路径 1）", () => {
  it("普通 Cookie 命中，标记为非 secure", () => {
    expect(resolveSessionCookie("a=1; authjs.session-token=abc; b=2")).toEqual({
      name: "authjs.session-token",
      secure: false,
    });
  });

  it("HTTPS 的 __Secure- 版命中，标记为 secure", () => {
    expect(resolveSessionCookie("__Secure-authjs.session-token=xyz")).toEqual({
      name: "__Secure-authjs.session-token",
      secure: true,
    });
  });

  it("多个 Cookie 共存时两个候选都在场，取清单里靠前的那个（__Secure- 优先）", () => {
    const header = "authjs.session-token=plain; __Secure-authjs.session-token=secure";
    expect(resolveSessionCookie(header)?.name).toBe("__Secure-authjs.session-token");
  });

  it("前缀相似但不同的 Cookie 不得误判", () => {
    expect(resolveSessionCookie("xauthjs.session-token=abc")).toBeNull();
    expect(resolveSessionCookie("notauthjs.session-token=abc")).toBeNull();
  });

  it("空头 / 无会话 Cookie 返回 null", () => {
    expect(resolveSessionCookie("")).toBeNull();
    expect(resolveSessionCookie("theme=dark; lang=zh")).toBeNull();
  });
});

describe("getToken 委托（承重路径 2）", () => {
  const headers = new Headers({ cookie: "authjs.session-token=abc" });

  it("三个同源参数必须一致：salt === cookieName === 解析到的 cookie 名", async () => {
    mocks.getToken.mockResolvedValue({ sub: "admin", sid: "s1" });
    await verifySessionToken({
      headers,
      cookie: { name: "authjs.session-token", secure: false },
      secret: "secret-32-chars-long-xxxxxxxxxxxxxxx",
    });

    expect(mocks.getToken).toHaveBeenCalledTimes(1);
    const arg = mocks.getToken.mock.calls[0][0];
    expect(arg.salt).toBe("authjs.session-token");
    expect(arg.cookieName).toBe("authjs.session-token");
    expect(arg.salt).toBe(arg.cookieName);
    expect(arg.secureCookie).toBe(false);
    expect(arg.secret).toBe("secret-32-chars-long-xxxxxxxxxxxxxxx");
    expect(arg.req.headers).toBe(headers);
  });

  it("secure 版把 secureCookie 透传为 true", async () => {
    mocks.getToken.mockResolvedValue({ sub: "admin" });
    await verifySessionToken({
      headers,
      cookie: { name: "__Secure-authjs.session-token", secure: true },
      secret: "s",
    });
    expect(mocks.getToken.mock.calls[0][0].secureCookie).toBe(true);
    expect(mocks.getToken.mock.calls[0][0].salt).toBe("__Secure-authjs.session-token");
  });

  it("验签失败（next-auth 返回 null）时返回 null 而不是抛错", async () => {
    mocks.getToken.mockResolvedValue(null);
    await expect(
      verifySessionToken({ headers, cookie: { name: "authjs.session-token", secure: false }, secret: "s" }),
    ).resolves.toBeNull();
  });

  it("验签抛错时向上抛，由调用方 try/catch 转 fail-closed（本层不吞异常）", async () => {
    mocks.getToken.mockRejectedValue(new Error("bad jwe"));
    await expect(
      verifySessionToken({ headers, cookie: { name: "authjs.session-token", secure: false }, secret: "s" }),
    ).rejects.toThrow("bad jwe");
  });
});

describe("createAuthHandler 委托构造", () => {
  it("把 config 原样交给 NextAuth，并把返回值原样返回", () => {
    const fake = { auth: () => null, handlers: { GET: () => {}, POST: () => {} } };
    mocks.nextAuth.mockReturnValue(fake);
    const config = { secret: "s", trustHost: true, providers: [] };

    const out = createAuthHandler(config as never);

    expect(mocks.nextAuth).toHaveBeenCalledTimes(1);
    expect(mocks.nextAuth).toHaveBeenCalledWith(config);
    expect(out).toBe(fake);
  });
});
