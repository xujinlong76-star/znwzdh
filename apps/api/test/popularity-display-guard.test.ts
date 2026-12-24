import { describe, expect, it } from "vitest";
import {
  POPULARITY_BAND_LABELS,
  POPULARITY_STALE_MS,
  popularityBandOf,
  trustBadgesOf,
  type SiteDecision,
  type SitePopularity,
} from "../src/site-decision.ts";

/**
 * 150 D2 知名度展示守卫（守卫2 档位文案 + 守卫3 禁编造）。
 * stale 判据与 113 P3 守卫9 共用口径：数据年龄 >60 天即 stale、徽标熄灭；
 * 本单只钉判据语义（锚点日期由 popularityBandOf 入参决定），
 * effectiveDataDate 锚点接线归 P3/D1，不在此重复实现。
 * 生成器侧 score/evidence/禁用源校验归 190 P2，展示侧在此做纵深防御。
 */
const FROZEN_LABELS: Record<string, string> = {
  T1_top100: "全球网站排名 Top 100 档",
  T2_top1k: "全球网站排名 Top 1千 档",
  T3_top10k: "全球网站排名 Top 1万 档",
  T4_top100k: "全球网站排名 Top 10万 档",
  T5_top1m: "全球网站排名 Top 100万 档",
  T6_beyond1m: "全球网站排名 100万名外",
  T0_no_evidence: "暂无公开排名证据",
};
const BADGE_TIERS = ["T1_top100", "T2_top1k", "T3_top10k", "T4_top100k", "T5_top1m"];
// 精确名次 / 访问量 / 评分星级等编造宣称模式（档位文案与徽标均不得含）
const FABRICATED = /第\s*\d+\s*名|月访问|访问量|流量|aggregateRating|ratingValue|reviewCount|★|☆|\d+(\.\d+)?\s*分|官方认证|权威排名/;

const base = (): Omit<SiteDecision, "trustBadges"> => ({
  pricing: null, categoryRank: null, favoritesCount: 0,
  health: { ok: null, httpStatus: null, latencyMs: null, lastCheckedAt: null, checkedAgeMs: null, freshness: "unchecked", checks: 0, okRate: null, trend: null },
  screenshotKey: null, visitCount: 0, toolFacts: null, popularity: null,
});
const pop = (over: Partial<SitePopularity>): SitePopularity => ({
  tier: "T3_top10k", bandLabel: FROZEN_LABELS.T3_top10k, dataDate: "2026-12-01",
  stale: false, basis: "public_rank_composite", ...over,
});
const badgesFor = (p: SitePopularity | null) => {
  const d = base(); d.popularity = p; return trustBadgesOf(d);
};

describe("守卫2 档位文案冻结（150 §2.1）", () => {
  it("bandLabel 集合恰为 7 条冻结文案", () => {
    expect(POPULARITY_BAND_LABELS).toEqual(FROZEN_LABELS);
  });
  it("冻结文案不含精确名次/访问量/评分模式", () => {
    for (const label of Object.values(FROZEN_LABELS)) expect(label).not.toMatch(FABRICATED);
  });
  it("T1–T5 新鲜出徽标，label=冻结文案、evidence 只带 dataDate", () => {
    for (const tier of BADGE_TIERS) {
      const badges = badgesFor(pop({ tier, bandLabel: FROZEN_LABELS[tier] }));
      expect(badges).toEqual([{ kind: "popularity", label: FROZEN_LABELS[tier], evidence: "dataDate=2026-12-01" }]);
    }
  });
  it("T6/T0/未知 tier 不出徽标（无证据不凑信任徽标）", () => {
    for (const tier of ["T6_beyond1m", "T0_no_evidence", "T9_unknown", ""]) {
      expect(badgesFor(pop({ tier, bandLabel: FROZEN_LABELS[tier] ?? "全球网站排名 Top 100 档" }))).toEqual([]);
    }
    expect(badgesFor(null)).toEqual([]);
  });
  it("编造文案不出徽标：精确名次/访问量/星级 label 即使 tier=T1 也拒", () => {
    for (const bandLabel of ["全球第3名", "月访问量 1亿", "★★★★★ 4.9分", "官方认证权威排名"]) {
      expect(badgesFor(pop({ tier: "T1_top100", bandLabel }))).toEqual([]);
    }
  });
  it("tier 与文案错位不出徽标（T1 配 T5 文案）", () => {
    expect(badgesFor(pop({ tier: "T1_top100", bandLabel: FROZEN_LABELS.T5_top1m }))).toEqual([]);
  });
  it("无合法 dataDate 不出徽标（150 §2.2 无日期不出徽标）", () => {
    for (const dataDate of ["", "not-a-date", "2026-13-40", "2026/12/01"]) {
      expect(badgesFor(pop({ dataDate }))).toEqual([]);
    }
  });
});

describe("守卫3 禁编造（150 §2.4）", () => {
  it("popularityBandOf 输出恰 5 键，无 score/评分/星级字段", () => {
    for (const tier of Object.keys(FROZEN_LABELS)) {
      const p = popularityBandOf(tier, "2026-12-01T00:00:00Z", new Date("2026-12-10T00:00:00Z"))!;
      expect(Object.keys(p).sort()).toEqual(["bandLabel", "basis", "dataDate", "stale", "tier"]);
      expect(JSON.stringify(p)).not.toMatch(FABRICATED);
      expect(p.basis).toBe("public_rank_composite");
    }
  });
  it("T0 如实展示「暂无公开排名证据」且无徽标，不美化不藏", () => {
    const p = popularityBandOf("T0_no_evidence", "2026-12-01T00:00:00Z", new Date("2026-12-10T00:00:00Z"))!;
    expect(p.bandLabel).toBe("暂无公开排名证据");
    expect(badgesFor(p)).toEqual([]);
  });
  it("收藏徽标与知名度分开：T0+收藏只出 favorites，无综合评分", () => {
    const d = base(); d.favoritesCount = 9; d.popularity = pop({ tier: "T0_no_evidence", bandLabel: FROZEN_LABELS.T0_no_evidence });
    const badges = trustBadgesOf(d);
    expect(badges.map((b) => b.kind)).toEqual(["favorites"]);
    expect(JSON.stringify(badges)).not.toMatch(FABRICATED);
  });
  it("basis 非 public_rank_composite 不出徽标（来源口径纵深防御）", () => {
    expect(badgesFor(pop({ basis: "alexa_estimate" as SitePopularity["basis"] }))).toEqual([]);
  });
});

describe("stale 判据与 P3 守卫9 共用口径（150 §2.2）", () => {
  const anchor = "2026-12-01T00:00:00Z";
  it("年龄恰 60 天不 stale、60 天+1ms stale（阈值不放宽）", () => {
    const t0 = Date.parse(anchor);
    expect(POPULARITY_STALE_MS).toBe(60 * 24 * 60 * 60 * 1000);
    expect(popularityBandOf("T1_top100", anchor, new Date(t0 + POPULARITY_STALE_MS))!.stale).toBe(false);
    expect(popularityBandOf("T1_top100", anchor, new Date(t0 + POPULARITY_STALE_MS + 1))!.stale).toBe(true);
  });
  it("stale 时 T1–T5 徽标全熄，档位仍保留供详情降级标注", () => {
    const now = new Date(Date.parse(anchor) + POPULARITY_STALE_MS + 1);
    for (const tier of BADGE_TIERS) {
      const p = popularityBandOf(tier, anchor, now)!;
      expect(p.stale).toBe(true);
      expect(p.bandLabel).toBe(FROZEN_LABELS[tier]);
      expect(badgesFor(p)).toEqual([]);
    }
  });
});
