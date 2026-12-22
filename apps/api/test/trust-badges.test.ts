import { describe, expect, it } from "vitest";
import { trustBadgesOf, type SiteDecision } from "../src/site-decision.ts";
const base = (): Omit<SiteDecision, "trustBadges"> => ({
  pricing: null, categoryRank: null, favoritesCount: 0,
  health: { ok: null, httpStatus: null, latencyMs: null, lastCheckedAt: null, checkedAgeMs: null, freshness: "unchecked", checks: 0, okRate: null, trend: null },
  screenshotKey: null, visitCount: 0, toolFacts: null, popularity: null,
});
describe("trustBadgesOf 真数据链", () => {
  it("全0/无证据不出徽标（禁止凑数）", () => { expect(trustBadgesOf(base())).toEqual([]); });
  it("过期巡检+过期知名度+pending事实不出徽标", () => {
    const d = base();
    d.health = { ...d.health, ok: true, lastCheckedAt: 1, freshness: "stale" };
    d.popularity = { tier: "T3_top10k", bandLabel: "全球网站排名 Top 1万 档", dataDate: "2026-01-01", stale: true, basis: "public_rank_composite" };
    d.toolFacts = { level: "unverified", fields: [{ field: "pricing", status: "pending", value: null, verifiedAt: null, sourceUrl: null, note: null, stale: false }] };
    expect(trustBadgesOf(d)).toEqual([]);
  });
  it("真实信号逐枚派生带证据", () => {
    const d = base(); const now = Date.now();
    d.health = { ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: now, checkedAgeMs: 0, freshness: "fresh", checks: 5, okRate: 1, trend: "stable" };
    d.favoritesCount = 3;
    d.popularity = { tier: "T3_top10k", bandLabel: "全球网站排名 Top 1万 档", dataDate: "2026-12-01", stale: false, basis: "public_rank_composite" };
    const kinds = trustBadgesOf(d).map((b) => b.kind);
    expect(kinds).toEqual(["health_fresh", "health_stable", "popularity", "favorites"]);
    expect(trustBadgesOf(d).every((b) => b.evidence.length > 0)).toBe(true);
  });
  it("popularity stale 不出徽标（强排名过期同样不出）", () => {
    const d = base();
    d.popularity = { tier: "T1_top100", bandLabel: "全球网站排名 Top 100 档", dataDate: "2026-01-01", stale: true, basis: "public_rank_composite" };
    expect(trustBadgesOf(d)).toEqual([]);
  });
  it("T6 100万名外不出 popularity 徽标（弱排名不凑信任徽标）", () => {
    const d = base();
    d.popularity = { tier: "T6_beyond1m", bandLabel: "全球网站排名 100万名外", dataDate: "2026-12-01", stale: false, basis: "public_rank_composite" };
    expect(trustBadgesOf(d)).toEqual([]);
  });
  it("verified 但 stale 不出 verified_facts", () => {
    const d = base();
    d.toolFacts = { level: "basic", fields: [{ field: "pricing", status: "verified", value: "free", verifiedAt: "2026-01-01", sourceUrl: "https://example.com", note: null, stale: true }] };
    expect(trustBadgesOf(d)).toEqual([]);
  });
  it("verified 但无 verifiedAt 不出 verified_facts（纵深防御）", () => {
    const d = base();
    d.toolFacts = { level: "basic", fields: [{ field: "pricing", status: "verified", value: "free", verifiedAt: null, sourceUrl: null, note: null, stale: false }] };
    expect(trustBadgesOf(d)).toEqual([]);
  });
  it("stale+stable 不出 health_stable（陈旧巡检不冒充稳定）", () => {
    const d = base();
    d.health = { ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: 1, checkedAgeMs: 999999999, freshness: "stale", checks: 30, okRate: 1, trend: "stable" };
    expect(trustBadgesOf(d)).toEqual([]);
  });
  it("down+stable 不出 health_stable（当前已宕不与稳定徽标并列）", () => {
    const d = base(); const now = Date.now();
    d.health = { ok: false, httpStatus: 503, latencyMs: 100, lastCheckedAt: now, checkedAgeMs: 0, freshness: "fresh", checks: 30, okRate: 0.97, trend: "stable" };
    expect(trustBadgesOf(d)).toEqual([]);
  });
});
