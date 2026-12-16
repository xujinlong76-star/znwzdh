/**
 * 登录锁定定向锁号缓解（2026-12-14，A 线 P2-3）：
 * (账号,IP) 桶 5 次/15min 锁该 IP；账号全局 20 次/15min 锁未知 IP；
 * 曾成功 IP 豁免全局桶；无 IP 上下文退回旧全局 5 次口径。
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  isLoginLocked,
  loginLockRemainingSeconds,
  recordLoginFailure,
  recordLoginSuccess,
  resetLoginFailureStateForTests,
} from "../src/auth-better.ts";

const HASH = "saltHex:keyHex-victim";
const ATTACKER = "203.0.113.9";
const VICTIM_HOME = "198.51.100.7";
const T0 = 1_700_000_000_000;

beforeEach(() => resetLoginFailureStateForTests());

describe("定向锁号缓解", () => {
  it("攻击者 IP 错 5 次只锁自己，受害者 IP 不受影响", () => {
    for (let i = 0; i < 5; i++) recordLoginFailure(HASH, ATTACKER, T0 + i);
    expect(isLoginLocked(HASH, ATTACKER, T0 + 10)).toBe(true);
    expect(isLoginLocked(HASH, VICTIM_HOME, T0 + 10)).toBe(false);
    expect(loginLockRemainingSeconds(HASH, ATTACKER, T0 + 10)).toBeGreaterThan(0);
    expect(loginLockRemainingSeconds(HASH, VICTIM_HOME, T0 + 10)).toBe(0);
  });

  it("多 IP 轮换撞库：全局 20 次后未知 IP 锁定，曾成功 IP 豁免", () => {
    recordLoginSuccess(HASH, VICTIM_HOME, T0);
    for (let i = 0; i < 20; i++) recordLoginFailure(HASH, `203.0.113.${i}`, T0 + 100 + i);
    expect(isLoginLocked(HASH, "192.0.2.55", T0 + 200)).toBe(true);
    expect(isLoginLocked(HASH, VICTIM_HOME, T0 + 200)).toBe(false);
  });

  it("曾成功 IP 自己错 5 次仍锁（豁免只对全局桶）", () => {
    recordLoginSuccess(HASH, VICTIM_HOME, T0);
    for (let i = 0; i < 5; i++) recordLoginFailure(HASH, VICTIM_HOME, T0 + 100 + i);
    expect(isLoginLocked(HASH, VICTIM_HOME, T0 + 200)).toBe(true);
  });

  it("成功登录清桶；窗口过期自动解锁", () => {
    for (let i = 0; i < 5; i++) recordLoginFailure(HASH, ATTACKER, T0 + i);
    expect(isLoginLocked(HASH, ATTACKER, T0 + 10)).toBe(true);
    recordLoginSuccess(HASH, ATTACKER, T0 + 20);
    expect(isLoginLocked(HASH, ATTACKER, T0 + 30)).toBe(false);
    for (let i = 0; i < 5; i++) recordLoginFailure(HASH, ATTACKER, T0 + 100 + i);
    expect(isLoginLocked(HASH, ATTACKER, T0 + 100 + 15 * 60 * 1000 + 1)).toBe(false);
  });

  it("无 IP 上下文退回旧口径：全局 5 次锁定", () => {
    for (let i = 0; i < 5; i++) recordLoginFailure(HASH, null, T0 + i);
    expect(isLoginLocked(HASH, null, T0 + 10)).toBe(true);
  });

  it("曾成功 IP 30 天后过期，不再豁免全局桶", () => {
    recordLoginSuccess(HASH, VICTIM_HOME, T0);
    const later = T0 + 31 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < 20; i++) recordLoginFailure(HASH, `203.0.113.${i}`, later + i);
    expect(isLoginLocked(HASH, VICTIM_HOME, later + 100)).toBe(true);
  });
});
