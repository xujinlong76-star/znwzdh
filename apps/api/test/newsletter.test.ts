/**
 * 快讯订阅状态机单测（双重确认闭环）。
 * 钉住：未确认不算订阅、令牌一次性/过期失效、已确认不重发、
 * 退订后令牌全失效、非法邮箱拒绝。
 */
import { describe, expect, it } from "vitest";
import {
  CONFIRM_TTL_MS,
  confirmSubscribe,
  normalizeEmail,
  requestSubscribe,
  subscriptionStatus,
  unsubscribe,
  type NewsletterRecord,
  type NewsletterStore,
} from "../src/newsletter.ts";

function memoryStore(): NewsletterStore & { rows: Map<string, NewsletterRecord> } {
  const rows = new Map<string, NewsletterRecord>();
  return {
    rows,
    get: async (key) => rows.get(key) ?? null,
    set: async (key, value) => {
      rows.set(key, value);
    },
  };
}

describe("newsletter double opt-in", () => {
  it("normalizeEmail 规范化与拒绝非法", () => {
    expect(normalizeEmail("  User@Example.COM ")).toBe("user@example.com");
    expect(normalizeEmail("not-an-email")).toBeNull();
    expect(normalizeEmail("")).toBeNull();
    expect(normalizeEmail(42)).toBeNull();
  });

  it("订阅→确认→退订全闭环，令牌一次性", async () => {
    const store = memoryStore();
    const t0 = 1_700_000_000_000;
    const sub = await requestSubscribe(store, "a@example.com", t0);
    expect(sub.sendConfirmMail).toBe(true);
    expect(sub.confirmToken).toBeTruthy();

    const wrong = await confirmSubscribe(store, "a@example.com", "wrong-token-000000", t0);
    expect(wrong.ok).toBe(false);

    const ok = await confirmSubscribe(store, "a@example.com", sub.confirmToken!, t0 + 1000);
    expect(ok.ok).toBe(true);
    expect(ok.unsubscribeToken).toBeTruthy();

    // 确认令牌一次性：重复点击失败
    const again = await confirmSubscribe(store, "a@example.com", sub.confirmToken!, t0 + 2000);
    expect(again.ok).toBe(false);

    // 已确认重复订阅不重发确认信
    const resub = await requestSubscribe(store, "a@example.com", t0 + 3000);
    expect(resub.sendConfirmMail).toBe(false);

    // 退订后退订令牌失效
    expect(await unsubscribe(store, "a@example.com", ok.unsubscribeToken!, t0 + 4000)).toBe(true);
    expect(await unsubscribe(store, "a@example.com", ok.unsubscribeToken!, t0 + 5000)).toBe(false);

    // 退订后可重新订阅走新一轮确认
    const sub2 = await requestSubscribe(store, "a@example.com", t0 + 6000);
    expect(sub2.sendConfirmMail).toBe(true);
    expect(sub2.confirmToken).not.toBe(sub.confirmToken);
  });

  it("确认令牌过期失效", async () => {
    const store = memoryStore();
    const t0 = 1_700_000_000_000;
    const sub = await requestSubscribe(store, "b@example.com", t0);
    const late = await confirmSubscribe(
      store,
      "b@example.com",
      sub.confirmToken!,
      t0 + CONFIRM_TTL_MS + 1,
    );
    expect(late.ok).toBe(false);
  });

  it("状态自查必须凭本人令牌，无令牌/错令牌不泄漏", async () => {
    const store = memoryStore();
    const sub = await requestSubscribe(store, "d@example.com");
    expect(await subscriptionStatus(store, "d@example.com", sub.confirmToken!)).toBe("pending");
    expect(await subscriptionStatus(store, "d@example.com", "wrong-token-000000")).toBeNull();
    expect(await subscriptionStatus(store, "nobody@example.com", sub.confirmToken!)).toBeNull();
    const ok = await confirmSubscribe(store, "d@example.com", sub.confirmToken!);
    expect(await subscriptionStatus(store, "d@example.com", ok.unsubscribeToken!)).toBe("confirmed");
    // 确认令牌已失效，不能再查
    expect(await subscriptionStatus(store, "d@example.com", sub.confirmToken!)).toBeNull();
  });

  it("pending 可凭确认令牌直接退订（拒收确认信）", async () => {
    const store = memoryStore();
    const sub = await requestSubscribe(store, "c@example.com");
    expect(await unsubscribe(store, "c@example.com", sub.confirmToken!)).toBe(true);
  });
});
