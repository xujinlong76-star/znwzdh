/**
 * signInWithPassword 的管理员邮箱映射（2026-12-04 P0 回归）。
 *
 * P2 前 next-auth 的 authorize 把 'admin' 合成 `{ id: 'admin', email: 'admin@navhub.local' }`；
 * P2 换 better-auth 后 signIn.email 要求合法邮箱，直接传 'admin' 会被服务端的
 * z.email() 拒绝（INVALID_EMAIL）。映射只认裸简写，其它标识原样透传。
 * 纯函数测试：不触网、不碰 better-auth 客户端实例。
 */
import { describe, expect, it } from "vitest";
import { DEV_ADMIN_EMAIL, resolveSignInEmail } from "../src/lib/auth-client";

describe("resolveSignInEmail", () => {
  it("'admin' → admin@navhub.local", () => {
    expect(resolveSignInEmail("admin")).toBe(DEV_ADMIN_EMAIL);
    expect(DEV_ADMIN_EMAIL).toBe("admin@navhub.local");
  });

  it("大小写与首尾空白不影响简写判定", () => {
    expect(resolveSignInEmail("Admin")).toBe(DEV_ADMIN_EMAIL);
    expect(resolveSignInEmail("  admin  ")).toBe(DEV_ADMIN_EMAIL);
    expect(resolveSignInEmail("ADMIN")).toBe(DEV_ADMIN_EMAIL);
  });

  it("真实邮箱与其它标识原样透传（只 trim）", () => {
    expect(resolveSignInEmail("user@example.com")).toBe("user@example.com");
    expect(resolveSignInEmail("  user@example.com ")).toBe("user@example.com");
    expect(resolveSignInEmail("admin2")).toBe("admin2");
    expect(resolveSignInEmail("admin@navhub.local")).toBe("admin@navhub.local");
  });

  it("空标识原样返回空串（不伪造管理员身份）", () => {
    expect(resolveSignInEmail("")).toBe("");
    expect(resolveSignInEmail("   ")).toBe("");
  });
});
