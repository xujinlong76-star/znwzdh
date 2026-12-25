/**
 * 单38 详情信任证据链（后端与核心纯函数）先红守卫。
 *
 * 覆盖：
 * 1. trustBadgesOf 拦截三处 star 异常增速仓库、broken 状态、401/403/429 反爬与 404/5xx；
 * 2. trustBadgesOf 要求 verified 具备 https sourceUrl 与真实日历日期 verifiedAt；
 * 3. popularityOf 对 manual 校核条目返回 sourceKind='manual'，对 T0 返回 'no_evidence'；
 * 4. isSiteHealthy 对未巡检/缺时间戳/403 一律返回 false；
 * 5. extractDecisionAttributes 优先尊重显式 facets（含 unknown/proxy_required/en），不以单点延迟/裸免费/开箱即用误推。
 */
import { describe, expect, it } from "vitest";
import { extractDecisionAttributes, isSiteHealthy, type Site } from "@navhub/core";
import { popularityOf, trustBadgesOf, type SiteDecision } from "../src/site-decision.ts";

const NOW = Date.parse("2026-12-25T04:00:00Z");

const baseDecision = (): Omit<SiteDecision, "trustBadges"> => ({
  pricing: null,
  categoryRank: null,
  favoritesCount: 0,
  health: {
    ok: true,
    httpStatus: 200,
    latencyMs: 120,
    lastCheckedAt: NOW - 3600_000,
    checkedAgeMs: 3600_000,
    freshness: "fresh",
    checks: 10,
    okRate: 1,
    trend: "stable",
  },
  screenshotKey: null,
  visitCount: 0,
  toolFacts: null,
  popularity: {
    tier: "T3_top10k",
    bandLabel: "全球网站排名 Top 1万 档",
    dataDate: "2026-12-24",
    stale: false,
    basis: "public_rank_composite",
  },
});

const mkSite = (over: Partial<Site>): Site => ({
  id: "s1",
  title: "Example",
  url: "https://example.com",
  categoryId: "c1",
  description: "",
  tags: [],
  status: "active",
  enabled: true,
  sort: 1,
  weight: 1,
  featured: false,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

describe("单38 后端 trustBadgesOf 与 popularityOf 证据链守卫", () => {
  it("异常仓库不发 popularity 徽标，broken 态不发健康徽标，401/403/429/404/5xx 不发健康徽标", () => {
    const fn = trustBadgesOf as (
      d: Omit<SiteDecision, "trustBadges">,
      meta?: { url?: string | null; status?: string | null },
    ) => ReturnType<typeof trustBadgesOf>;

    for (const url of [
      "https://github.com/farion1231/cc-switch",
      "https://github.com/thedotmack/claude-mem",
      "https://github.com/deepseek-ai/deepseek-harness",
    ]) {
      const badges = fn(baseDecision(), { url, status: "active" });
      expect(badges.some((b) => b.kind === "popularity"), url).toBe(false);
    }

    const broken = fn(baseDecision(), { url: "https://dead.example.com", status: "broken" });
    expect(broken.some((b) => b.kind === "health_fresh" || b.kind === "health_stable")).toBe(false);

    for (const httpStatus of [401, 403, 429, 404, 410, 500, 503]) {
      const d = baseDecision();
      d.health = { ...d.health, ok: true, httpStatus };
      const badges = fn(d, { url: "https://example.com", status: "active" });
      expect(
        badges.some((b) => b.kind === "health_fresh" || b.kind === "health_stable"),
        `httpStatus=${httpStatus}`,
      ).toBe(false);
    }
  });

  it("verified 缺 https sourceUrl 或为非法日历日期（2026-02-31）时不出 verified_facts", () => {
    const d = baseDecision();
    d.health = { ...d.health, ok: null, lastCheckedAt: null, freshness: "unchecked" };
    d.popularity = null;
    d.toolFacts = {
      level: "basic",
      fields: [
        { field: "freeQuota", status: "verified", value: "free", verifiedAt: "2026-02-31", sourceUrl: "https://example.com", note: null, stale: false },
        { field: "pricingModel", status: "verified", value: "free", verifiedAt: "2026-12-20", sourceUrl: "http://insecure.example.com", note: null, stale: false },
      ],
    };
    expect(trustBadgesOf(d)).toEqual([]);
  });

  it("popularityOf 区分 composite / manual / no_evidence 来源等级", () => {
    const manual = popularityOf(
      { id: "48472524-31da-425b-a0f5-f47450e1dcb7", url: "https://www.12306.cn" },
      new Date("2026-12-25T04:00:00Z"),
    ) as (ReturnType<typeof popularityOf> & { sourceKind?: string }) | null;
    expect(manual).not.toBeNull();
    expect(manual?.sourceKind).toBe("manual");

    const noEv = popularityOf(
      { id: "161f8d2c-2e06-4987-ac67-7c87d91676e8", url: "https://www.ycsenior.com/" },
      new Date("2026-12-25T04:00:00Z"),
    ) as (ReturnType<typeof popularityOf> & { sourceKind?: string }) | null;
    expect(noEv?.sourceKind).toBe("no_evidence");
  });
});

describe("单38 core isSiteHealthy 与 extractDecisionAttributes 诚实推导守卫", () => {
  it("isSiteHealthy 对未巡检/缺时间戳/403 反爬一律判 false", () => {
    expect(isSiteHealthy(mkSite({}))).toBe(false);
    expect(isSiteHealthy(mkSite({ health: { ok: true, lastCheckedAt: null, httpStatus: 200, latencyMs: 50 } }))).toBe(false);
    expect(isSiteHealthy(mkSite({ health: { ok: true, lastCheckedAt: NOW, httpStatus: 403, latencyMs: 50 } }))).toBe(false);
    expect(isSiteHealthy(mkSite({ health: { ok: true, lastCheckedAt: NOW, httpStatus: 200, latencyMs: 50 } }))).toBe(true);
  });

  it("extractDecisionAttributes 显式 facets 优先，拒绝单点延迟推国内直连及弱词误推免费/免登录", () => {
    const unknownWithWeakText = extractDecisionAttributes(
      mkSite({
        title: "英文工具中文译名",
        url: "https://overseas-unknown.example.com",
        description: "无付费墙，支持 RSS 订阅，开箱即用，免费使用试用版",
        tags: ["免费"],
        facets: {
          pricing: ["unknown"],
          access: ["proxy_required"],
          language: ["en"],
        },
        health: { ok: true, lastCheckedAt: NOW, httpStatus: 200, latencyMs: 120 },
      }),
    );
    expect(unknownWithWeakText.pricing).toBe("unknown");
    expect(unknownWithWeakText.cnDirect).toBe(false);
    expect(unknownWithWeakText.zhNative).toBe(false);
    expect(unknownWithWeakText.noLogin).toBe(false);

    const fastForeignNoFacet = extractDecisionAttributes(
      mkSite({
        title: "Fast Tool",
        url: "https://foreign-tool.example.dev",
        description: "开箱即用，零门槛，支持订阅邮件通知，无付费墙",
        health: { ok: true, lastCheckedAt: NOW, httpStatus: 200, latencyMs: 120 },
      }),
    );
    expect(fastForeignNoFacet.cnDirect).toBe(false);
    expect(fastForeignNoFacet.pricing).toBe("unknown");
    expect(fastForeignNoFacet.noLogin).toBe(false);

    const explicitFacets = extractDecisionAttributes(
      mkSite({
        title: "Tool",
        url: "https://tool.example.org",
        facets: {
          pricing: ["freemium"],
          access: ["cn_direct"],
          feature: ["no_login"],
          language: ["zh"],
        },
      }),
    );
    expect(explicitFacets.pricing).toBe("freemium");
    expect(explicitFacets.cnDirect).toBe(true);
    expect(explicitFacets.noLogin).toBe(true);
    expect(explicitFacets.zhNative).toBe(true);
  });
});
