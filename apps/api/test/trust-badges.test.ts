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
    d.popularity = { tier: "T0_no_evidence", bandLabel: "暂无公开排名证据", dataDate: "2026-01-01", stale: false, basis: "public_rank_composite" };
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
});
