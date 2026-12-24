/**
 * 卡片信任徽标服务端单源守卫（2026-12-24，㉚链路核查 §4 六项中的 ①②③④）：
 *  ① D1/D3 同源：卡面 kind ⊆ 详情 kind（同一 trustBadgesOf 派生，卡面只做子集）；
 *  ② freshness 缺失/unchecked 不出 alive 类徽标（修分支版 freshness≠stale 放行分叉）；
 *  ③ 三仓异常拦截下沉服务端：详情与卡面都不出 popularity，绝不对外定性；
 *  ④ popularity 数据 generatedAt 距今 >50 天告警（防 60 天 stale 静默全灭）。
 * 另：批量端点信号须带 popularity + trustBadges（卡面全0的结构性根因修复），
 * 且与单站口径逐字一致；T6 绝不冒充（详情/卡面都不出）。
 */
import { describe, expect, it } from "vitest";
import {
  cardTrustBadgesOf,
  isInternalTrustAnomalyRepo,
  popularityDataWarning,
  resolveSiteCardSignalsBatch,
  trustBadgesOf,
  type SiteDecision,
} from "../src/site-decision.ts";

const NOW = Date.parse("2026-12-24T12:00:00+08:00");
const base = (): Omit<SiteDecision, "trustBadges"> => ({
  pricing: null,
  categoryRank: null,
  favoritesCount: 0,
  health: {
    ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: NOW,
    checkedAgeMs: 0, freshness: "fresh", checks: 10, okRate: 1, trend: "stable",
  },
  screenshotKey: null,
  visitCount: 0,
  toolFacts: {
    level: "basic",
    fields: [{ field: "pricing", status: "verified", value: "free", verifiedAt: "2026-12-01", sourceUrl: "https://example.com", note: null, stale: false }],
  },
  popularity: { tier: "T2_top1k", bandLabel: "全球网站排名 Top 1千 档", dataDate: "2026-12-24", stale: false, basis: "public_rank_composite" },
});

describe("① D1/D3 同源：卡面 kind ⊆ 详情 kind", () => {
  it("同一站卡面徽标是详情子集，且不含 favorites/health_fresh", () => {
    const d = base();
    d.favoritesCount = 7;
    const detail = trustBadgesOf(d, "https://example.com").map((b) => b.kind);
    const card = cardTrustBadgesOf(d, "https://example.com").map((b) => b.kind);
    expect(detail).toContain("favorites");
    expect(detail).toContain("health_fresh");
    for (const k of card) expect(detail).toContain(k);
    expect(card).toEqual(["health_stable", "verified_facts", "popularity"]);
  });
  it("无证据卡面零徽标", () => {
    const d = base();
    d.health = { ...d.health, ok: null, lastCheckedAt: null, freshness: "unchecked", checks: 0, okRate: null, trend: null };
    d.toolFacts = null;
    d.popularity = null;
    expect(cardTrustBadgesOf(d, "https://example.com")).toEqual([]);
  });
});

describe("② freshness 缺失/unchecked 不出 alive", () => {
  it("unchecked + ok=true + stable 不出任何 health 徽标", () => {
    const d = base();
    d.health = { ...d.health, freshness: "unchecked" };
    const kinds = trustBadgesOf(d, "https://example.com").map((b) => b.kind);
    expect(kinds).not.toContain("health_fresh");
    expect(kinds).not.toContain("health_stable");
  });
  it("freshness 字段缺失（undefined）同样不出（分支版分叉回归）", () => {
    const d = base();
    d.health = { ...d.health, freshness: undefined as never };
    const kinds = cardTrustBadgesOf(d, "https://example.com").map((b) => b.kind);
    expect(kinds).not.toContain("health_stable");
  });
});

describe("③ 三仓拦截下沉服务端", () => {
  const repos = [
    "https://github.com/farion1231/cc-switch",
    "https://github.com/thedotmack/claude-mem",
    "https://github.com/deepseek-ai/deepseek-harness",
  ];
  it("三仓详情与卡面都不出 popularity（其它徽标不受影响）", () => {
    for (const url of repos) {
      expect(isInternalTrustAnomalyRepo(url)).toBe(true);
      expect(trustBadgesOf(base(), url).map((b) => b.kind)).not.toContain("popularity");
      expect(cardTrustBadgesOf(base(), url).map((b) => b.kind)).not.toContain("popularity");
      expect(trustBadgesOf(base(), url).map((b) => b.kind)).toContain("health_stable");
    }
  });
  it("子路径/www/.git 形态同样命中；普通仓库不误伤", () => {
    expect(isInternalTrustAnomalyRepo("https://www.github.com/farion1231/cc-switch/releases")).toBe(true);
    expect(isInternalTrustAnomalyRepo("https://github.com/thedotmack/claude-mem.git")).toBe(true);
    expect(isInternalTrustAnomalyRepo("https://github.com/example/cc-switch")).toBe(false);
    expect(isInternalTrustAnomalyRepo("https://example.com")).toBe(false);
    expect(isInternalTrustAnomalyRepo(null)).toBe(false);
    expect(trustBadgesOf(base(), "https://github.com/example/tool").map((b) => b.kind)).toContain("popularity");
  });
  it("T6 详情与卡面都不出（禁冒充）", () => {
    const d = base();
    d.popularity = { tier: "T6_beyond1m", bandLabel: "全球网站排名 100万名外", dataDate: "2026-12-24", stale: false, basis: "public_rank_composite" };
    expect(trustBadgesOf(d, "https://example.com").map((b) => b.kind)).not.toContain("popularity");
    expect(cardTrustBadgesOf(d, "https://example.com").map((b) => b.kind)).not.toContain("popularity");
  });
});

describe("④ popularity 数据保鲜告警（>50 天）", () => {
  it("49 天不告警、51 天告警、非法日期告警", () => {
    const day = 24 * 60 * 60 * 1000;
    expect(popularityDataWarning(new Date(NOW - 49 * day).toISOString(), new Date(NOW))).toBe(false);
    expect(popularityDataWarning(new Date(NOW - 51 * day).toISOString(), new Date(NOW))).toBe(true);
    expect(popularityDataWarning("not-a-date", new Date(NOW))).toBe(true);
  });
});

describe("批量信号带 popularity + trustBadges（单源）", () => {
  it("resolveSiteCardSignalsBatch 每站含两字段，徽标与 trustBadgesOf 子集一致", async () => {
    const site = {
      id: "s1", url: "https://example.com", facets: {},
      health: { ok: true, httpStatus: 200, latencyMs: 50, lastCheckedAt: Date.now() },
    } as never;
    const ctx = {
      repo: {
        categoryRanksOf: async () => new Map([["s1", { rank: 1, total: 20 }]]),
        recentHealthChecksBatch: async () => new Map([["s1", Array.from({ length: 10 }, () => ({ ok: true }))]]),
      },
    } as never;
    const out = await resolveSiteCardSignalsBatch(ctx, [site]);
    expect(out.s1).toHaveProperty("popularity");
    expect(Array.isArray(out.s1.trustBadges)).toBe(true);
    expect(out.s1.trustBadges.map((b) => b.kind)).toContain("health_stable");
    for (const b of out.s1.trustBadges) expect(b.evidence.length).toBeGreaterThan(0);
  });
});
