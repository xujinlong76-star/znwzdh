/**
 * 登出失败不能误报成功（线44 auth 核查 ISSUES-1，2026-12-25）。
 *
 * better-auth client 以返回的 { error } 字段报失败、不抛异常（同文件
 * toAttemptResult 即按此收敛登录结果）。signOutCurrent 此前只 catch 抛错、
 * 不查 res.error：服务端 sign-out 回 4xx/5xx 时仍返回 { ok: true }，
 * AdminLayoutClient「登出未完成不跳转」的防线（D-04）被绕过，用户以为
 * 已登出而服务端会话可能仍在。
 *
 * 这里守住三条：{ error } 必须报失败（带 status）、成功仍报成功、
 * 网络抛错仍报失败（R54 既有语义不回退）。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const SIGN_OUT = vi.hoisted(() => ({
  impl: async (): Promise<unknown> => ({ data: { success: true }, error: null }),
}));

vi.mock("better-auth/react", () => ({
  createAuthClient: () => ({
    signOut: () => SIGN_OUT.impl(),
    signIn: { email: async () => ({ data: null, error: null }), social: async () => undefined },
    getSession: async () => ({ data: null, error: null }),
    useSession: () => ({ data: null, isPending: false }),
  }),
}));

import { signOutCurrent } from "@/lib/auth-client";

afterAll(() => {
  // mock 卫生：跨模块 vi.mock 的文件在 isolate:false 下会污染同 worker 后续文件
  vi.resetModules();
});

describe("signOutCurrent 登出结果如实上报", () => {
  beforeEach(() => {
    SIGN_OUT.impl = async () => ({ data: { success: true }, error: null });
  });

  it("better-auth 返回 { error }（服务端 5xx）时报失败，不误报成功", async () => {
    SIGN_OUT.impl = async () => ({
      data: null,
      error: { message: "Internal Server Error", code: "INTERNAL", status: 500 },
    });
    const result = await signOutCurrent();
    expect(result.ok).toBe(false);
    expect(result.status).toBe(500);
    expect(result.error).toContain("Internal Server Error");
  });

  it("better-auth 返回 { error }（服务端 4xx）时报失败并保留 status", async () => {
    SIGN_OUT.impl = async () => ({
      data: null,
      error: { message: "Unauthorized", status: 401 },
    });
    const result = await signOutCurrent();
    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
  });

  it("登出成功（error 为 null）时报成功", async () => {
    const result = await signOutCurrent();
    expect(result.ok).toBe(true);
  });

  it("网络层抛错时仍报失败（R54 既有语义）", async () => {
    SIGN_OUT.impl = async () => {
      throw new Error("network down");
    };
    const result = await signOutCurrent();
    expect(result.ok).toBe(false);
    expect(result.status).toBe(0);
  });
});
