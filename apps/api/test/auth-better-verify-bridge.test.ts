/**
 * verify 桥（ADR-0012 §4 P2 硬条款）行为锁定——apps/api 侧等价重立。
 * 与前端 apps/web/test/auth-legacy-password.test.ts 的 16 条一一对应，
 * 宿主迁 apps/api 后以本文件为单一真源（Web 侧副本在段二删除）。
 *
 * 额外锁定：sameIdentity 复用 auth.ts secureEqual 的常量时间语义（防串号）。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { hashPassword as legacyHash } from "@navhub/core/password";
import {
  LEGACY_GRACE_MS,
  LEGACY_PREFIX,
  isLegacyExpired,
  loginLockRemainingSeconds,
  loginLockQuotaLimit,
  recordLoginFailure,
  resetLoginFailureStateForTests,
  isLegacyHash,
  readSessionGovernance,
  rehashToModern,
  sameIdentity,
  verifyBridged,
} from "../src/auth-better.ts";

describe("格式判定", () => {
  it("旧格式前缀是 scrypt$", () => {
    expect(LEGACY_PREFIX).toBe("scrypt$");
    expect(isLegacyHash("scrypt$16384$8$1$AAAA$BBBB")).toBe(true);
  });
  it("新格式（saltHex:keyHex）不判为 legacy", () => {
    expect(isLegacyHash("aabbcc:00112233")).toBe(false);
  });
  it("空值/非字符串不判为 legacy", () => {
    expect(isLegacyHash(null)).toBe(false);
    expect(isLegacyHash(undefined)).toBe(false);
    expect(isLegacyHash("")).toBe(false);
  });
});

describe("verifyBridged：旧格式分支", () => {
  it("正确口令通过，且 legacy=true（触发 lazy rehash）", async () => {
    const hash = await legacyHash("Legacy-pass-123456");
    expect(await verifyBridged(hash, "Legacy-pass-123456")).toEqual({ ok: true, legacy: true });
  });
  it("错误口令失败", async () => {
    const hash = await legacyHash("Legacy-pass-123456");
    await expect(verifyBridged(hash, "wrong-pass")).resolves.toEqual({ ok: false, legacy: true });
  });
  it("损坏的旧格式（段数不对）返回 false 而不是抛", async () => {
    await expect(verifyBridged("scrypt$bad", "any")).resolves.toEqual({ ok: false, legacy: true });
  });
});

describe("verifyBridged：新格式分支", () => {
  it("better-auth 格式正确口令通过，legacy=false", async () => {
    const modern = await rehashToModern("Modern-pass-123456");
    expect(isLegacyHash(modern)).toBe(false);
    expect(await verifyBridged(modern, "Modern-pass-123456")).toEqual({ ok: true, legacy: false });
  });
  it("better-auth 格式错误口令失败", async () => {
    const modern = await rehashToModern("Modern-pass-123456");
    await expect(verifyBridged(modern, "nope")).resolves.toEqual({ ok: false, legacy: false });
  });
  it("非法新格式（无冒号）收敛为 false 不抛", async () => {
    await expect(verifyBridged("nocolonhere", "any")).resolves.toEqual({ ok: false, legacy: false });
  });
});

describe("verifyBridged：不双跑（两种格式互不误伤）", () => {
  it("旧格式哈希用新算法校验不会意外通过", async () => {
    const hash = await legacyHash("Shared-pass-123456");
    expect((await verifyBridged(hash, "Shared-pass-123456")).legacy).toBe(true);
  });
  it("新格式哈希用旧算法校验不会意外通过", async () => {
    const modern = await rehashToModern("Shared-pass-123456");
    expect((await verifyBridged(modern, "Shared-pass-123456")).legacy).toBe(false);
  });
});

describe("90 天硬期限", () => {
  const NOW = 1_800_000_000_000;
  it("89.9 天内仍有效", () => {
    expect(isLegacyExpired(NOW - LEGACY_GRACE_MS + 3600_000, NOW)).toBe(false);
  });
  it("超过 90 天判过期", () => {
    expect(isLegacyExpired(NOW - LEGACY_GRACE_MS - 1000, NOW)).toBe(true);
  });
  it("正好 90 天边界：不超过则未过期", () => {
    expect(isLegacyExpired(NOW - LEGACY_GRACE_MS, NOW)).toBe(false);
  });
  it("created_at 不可读时保守判过期（弱哈希不该继续可用）", () => {
    expect(isLegacyExpired(null, NOW)).toBe(true);
    expect(isLegacyExpired(undefined, NOW)).toBe(true);
    expect(isLegacyExpired(Number.NaN, NOW)).toBe(true);
  });
  it("期限常量是 90 天毫秒", () => {
    expect(LEGACY_GRACE_MS).toBe(90 * 24 * 60 * 60 * 1000);
  });
});

describe("防串号：sameIdentity 复用 secureEqual 常量时间比较", () => {
  it("相同身份 true", () => {
    expect(sameIdentity("user-123", "user-123")).toBe(true);
  });
  it("不同身份 false（含长度不等）", () => {
    expect(sameIdentity("user-123", "user-124")).toBe(false);
    expect(sameIdentity("a", "aaaaaaaa")).toBe(false);
  });
  it("非字符串/缺失一律 false", () => {
    expect(sameIdentity(null, "user-123")).toBe(false);
    expect(sameIdentity("user-123", undefined)).toBe(false);
  });
});

describe("readSessionGovernance：30 天绝对上限（SEC-07）", () => {
  const base = (issuedAt: number | null, createdAt: number | null = Date.now() - 1_000) => ({
    user: { id: "u1", email: "a@b.c", name: "A", passwordVersion: 0 },
    session: { sid: "s1", issuedAt, createdAt },
  });
  it("29 天仍有效", () => {
    expect(readSessionGovernance(base(Date.now() - 29 * 86_400_000), "u1")).not.toBeNull();
  });
  it("达到 30 天即失效", () => {
    expect(readSessionGovernance(base(Date.now() - 30 * 86_400_000), "u1")).toBeNull();
  });
  it("旧会话缺 issuedAt 时使用不滑动的 createdAt 计算绝对年龄", () => {
    expect(readSessionGovernance(base(null, Date.now() - 29 * 86_400_000), "u1")).not.toBeNull();
    expect(readSessionGovernance(base(null, Date.now() - 31 * 86_400_000), "u1")).toBeNull();
  });
  it("issuedAt 与 createdAt 都缺失或未来时间异常时 fail-closed", () => {
    expect(readSessionGovernance(base(null, null), "u1")).toBeNull();
    expect(readSessionGovernance(base(Date.now() + 10 * 60_000), "u1")).toBeNull();
  });
});

describe("登录锁定 Retry-After 只计算触发锁定的桶", () => {
  const HASH = "retry-after-regression";
  const T0 = 1_700_000_000_000;

  beforeEach(() => resetLoginFailureStateForTests());

  it("IP 桶触发锁定时，不被较新的未锁定全局桶延长", () => {
    for (let i = 0; i < 5; i++) recordLoginFailure(HASH, "203.0.113.9", T0 + i);
    recordLoginFailure(HASH, "198.51.100.8", T0 + 600_000);
    expect(loginLockRemainingSeconds(HASH, "203.0.113.9", T0 + 610_000)).toBe(290);
    expect(loginLockQuotaLimit(HASH, "203.0.113.9", T0 + 610_000)).toBe(5);
  });

  it("全局桶触发锁定时，不被较新的未锁定 IP 桶延长", () => {
    for (let i = 0; i < 20; i++) recordLoginFailure(HASH, `203.0.113.${i}`, T0 + i);
    recordLoginFailure(HASH, "198.51.100.8", T0 + 600_000);
    expect(loginLockRemainingSeconds(HASH, "198.51.100.8", T0 + 610_000)).toBe(290);
    expect(loginLockQuotaLimit(HASH, "198.51.100.8", T0 + 610_000)).toBe(20);
  });

  it("两个桶都触发锁定时，等待较晚到期的那个桶", () => {
    for (let i = 0; i < 20; i++) recordLoginFailure(HASH, `203.0.113.${i}`, T0 + i);
    for (let i = 0; i < 5; i++) recordLoginFailure(HASH, "198.51.100.8", T0 + 600_000 + i);
    expect(loginLockRemainingSeconds(HASH, "198.51.100.8", T0 + 610_000)).toBe(890);
    expect(loginLockQuotaLimit(HASH, "198.51.100.8", T0 + 610_000)).toBe(5);
  });
});
