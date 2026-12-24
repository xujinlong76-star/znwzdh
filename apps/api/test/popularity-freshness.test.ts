/**
 * popularity 数据保鲜接线守卫（线248 提交3，承线226 D6）。
 * 全部注入 now（日历型断言禁入 PR CI）：49天无/恰50天无/50天+1ms warning/
 * 60天+1ms stale/非法日期 warning 不静默；ageDays=floor 锁；前缀行稳定。
 * 跨面口径：同站同刻卡面 kind ⊆ 详情 kind 且同 kind label/evidence 一致；
 * stale 三面文案在 web 侧守卫（site-signals/site-health-state/a11）。
 */
import { describe, expect, it } from "vitest";
import {
  cardTrustBadgesOf,
  popularityDataFreshness,
  popularityDataWarning,
  popularityWarningLine,
  trustBadgesOf,
  type SiteDecision,
} from "../src/site-decision.ts";

const DAY = 24 * 60 * 60 * 1000;
const GEN = "2026-12-24T17:30:00+08:00";
const GEN_MS = Date.parse(GEN);

describe("popularityWarningLine 阈值（> 语义，注入 now）", () => {
  it("49 天无行、恰 50 天无行", () => {
    expect(popularityWarningLine(GEN, new Date(GEN_MS + 49 * DAY))).toBeNull();
    expect(popularityWarningLine(GEN, new Date(GEN_MS + 50 * DAY))).toBeNull();
    expect(popularityDataWarning(GEN, new Date(GEN_MS + 50 * DAY))).toBe(false);
  });
  it("50 天+1ms warning 前缀行，ageDays=floor", () => {
    const line = popularityWarningLine(GEN, new Date(GEN_MS + 50 * DAY + 1));
    expect(line).toBe(
      `popularity-data-warning: generatedAt=${GEN} ageDays=50（超50天须重建，60天后徽标熄灭）`,
    );
    const line51 = popularityWarningLine(GEN, new Date(GEN_MS + 51 * DAY + 12 * 60 * 60 * 1000));
    expect(line51).toContain("ageDays=51");
  });
  it("恰 60 天仍 warning、60 天+1ms stale 单行（替代 warning，互斥）", () => {
    expect(popularityWarningLine(GEN, new Date(GEN_MS + 60 * DAY))).toMatch(/^popularity-data-warning:/);
    const stale = popularityWarningLine(GEN, new Date(GEN_MS + 60 * DAY + 1));
    expect(stale).toMatch(/^popularity-data-stale:/);
    expect(stale).toContain("ageDays=60");
    expect(stale).not.toContain("popularity-data-warning:");
  });
  it("非法/缺失日期 warning 不静默", () => {
    expect(popularityWarningLine("not-a-date", new Date(GEN_MS))).toMatch(/^popularity-data-warning:/);
    expect(popularityWarningLine(null, new Date(GEN_MS))).toMatch(/^popularity-data-warning:/);
    expect(popularityDataWarning("not-a-date", new Date(GEN_MS))).toBe(true);
  });
});

describe("popularityDataFreshness 访问器（仓内数据文件 + 注入 now）", () => {
  it("龄<50 天：warning=false、stale=false、generatedAt 为数据文件值", () => {
    const f = popularityDataFreshness(new Date(GEN_MS + 10 * DAY));
    expect(f.generatedAt).toBe(GEN);
    expect(f.ageDays).toBe(10);
    expect(f.warning).toBe(false);
    expect(f.stale).toBe(false);
  });
  it("龄>50 天 warning、>60 天 stale，ageDays floor", () => {
    const w = popularityDataFreshness(new Date(GEN_MS + 55 * DAY + 1000));
    expect(w).toMatchObject({ ageDays: 55, warning: true, stale: false });
    const s = popularityDataFreshness(new Date(GEN_MS + 61 * DAY));
    expect(s).toMatchObject({ ageDays: 61, warning: true, stale: true });
  });
});

describe("跨面口径：卡面 kind ⊆ 详情 kind 且同 kind label/evidence 一致", () => {
  it("同站同刻子集关系成立", () => {
    const now = GEN_MS;
    const d: Omit<SiteDecision, "trustBadges"> = {
      pricing: null,
      categoryRank: null,
      favoritesCount: 3,
      health: {
        ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: now,
        checkedAgeMs: 0, freshness: "fresh", checks: 10, okRate: 1, trend: "stable",
      },
      screenshotKey: null,
      visitCount: 0,
      toolFacts: {
        level: "basic",
        fields: [{ field: "pricing", status: "verified", value: "free", verifiedAt: "2026-12-01", sourceUrl: "https://example.com", note: null, stale: false }],
      },
      popularity: { tier: "T2_top1k", bandLabel: "全球网站排名 Top 1千 档", dataDate: "2026-12-24", stale: false, basis: "public_rank_composite" },
    };
    const detail = trustBadgesOf(d, "https://example.com/");
    const card = cardTrustBadgesOf(d, "https://example.com/");
    for (const b of card) {
      const match = detail.find((x) => x.kind === b.kind);
      expect(match, b.kind).toBeDefined();
      expect(match!.label).toBe(b.label);
      expect(match!.evidence).toBe(b.evidence);
    }
    expect(card.map((b) => b.kind)).toEqual(["health_stable", "verified_facts", "popularity"]);
  });
});
