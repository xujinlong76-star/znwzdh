import { describe, expect, it } from "vitest";
import {
  classifySiteRegion,
  parseNavRegionCookie,
  rankSitesByRegion,
  rerankSearchHitsByRegion,
  resolveRegionRankContext,
  type RegionSiteSignal,
} from "../src/site-locale-rank.ts";
import type { SearchHit } from "../src/types.ts";

describe("INT-09 site-locale-rank（地区优先 + 全球兜底 + 可解释排序）", () => {
  it("resolveRegionRankContext：手选>Cookie>IP，GLOBAL 与无偏好为 none，/en 走 intl，永不跳转", () => {
    const cn = resolveRegionRankContext({ manual: "CN", lang: "zh" });
    expect(cn.mode).toBe("country");
    expect(cn.country).toBe("CN");
    expect(cn.shouldRedirect).toBe(false);

    const cookie = resolveRegionRankContext({ cookie: "JP", ipSuggestion: "CN" });
    expect(cookie.mode).toBe("country");
    expect(cookie.country).toBe("JP");
    expect(cookie.source).toBe("cookie");

    const global = resolveRegionRankContext({ manual: "GLOBAL", ipSuggestion: "CN" });
    expect(global.mode).toBe("none");
    expect(global.country).toBeNull();
    expect(global.shouldRedirect).toBe(false);

    const en = resolveRegionRankContext({ pathname: "/en" });
    expect(en.mode).toBe("intl");
    expect(en.lang).toBe("en");
    expect(en.shouldRedirect).toBe(false);

    const enGb = resolveRegionRankContext({ manual: "GB", lang: "en" });
    expect(enGb.mode).toBe("intl");
    expect(enGb.country).toBe("GB");
  });

  it("parseNavRegionCookie：只接受合法 ISO-2 或 GLOBAL，脏值返回 null", () => {
    expect(parseNavRegionCookie("foo=1; nav_region=CN; bar=2")).toBe("CN");
    expect(parseNavRegionCookie("nav_region=GLOBAL")).toBe("GLOBAL");
    expect(parseNavRegionCookie("nav_region=cn")).toBeNull();
    expect(parseNavRegionCookie("nav_region=USA")).toBeNull();
    expect(parseNavRegionCookie("other=1")).toBeNull();
    expect(parseNavRegionCookie(undefined)).toBeNull();
  });

  it("证据纪律：泛用 ccTLD (.ai/.io/.co/.app/.dev/.com) 一律保持 unknown，绝不假填国家或语言", () => {
    const cnCtx = resolveRegionRankContext({ manual: "CN", lang: "zh" });
    const enCtx = resolveRegionRankContext({ lang: "en" });
    for (const url of [
      "https://chatgpt.com",
      "https://claude.ai",
      "https://linear.app",
      "https://supabase.io",
      "https://vercel.dev",
      "https://notion.co",
    ]) {
      const c1 = classifySiteRegion({ url }, cnCtx);
      expect(c1.kind, url).toBe("unknown");
      expect(c1.popularityDelta, url).toBe(0);
      expect(c1.evidence, url).toBe("none");

      const c2 = classifySiteRegion({ url }, enCtx);
      expect(c2.kind, url).toBe("unknown");
      expect(c2.popularityDelta, url).toBe(0);
      expect(c2.evidence, url).toBe("none");
    }
  });

  it("CN 模式同热度排序：本国(local) > 全球(global) > 未知(unknown) > 异国(foreign)，零丢失", () => {
    const ctx = resolveRegionRankContext({ manual: "CN", lang: "zh" });
    const items: Array<{ id: string; url: string; popularityScore: number; locale?: RegionSiteSignal["locale"]; facets?: RegionSiteSignal["facets"] }> = [
      { id: "foreign-jp", url: "https://example.jp", popularityScore: 30 },
      { id: "unknown-com", url: "https://example.com", popularityScore: 30 },
      { id: "global-explicit", url: "https://global.example.com", popularityScore: 30, locale: { scope: "global", countries: [] } },
      { id: "local-cn", url: "https://example.cn", popularityScore: 30 },
      { id: "local-explicit", url: "https://brand.example.com", popularityScore: 30, locale: { scope: "regional", countries: ["CN"] } },
      { id: "global-ml", url: "https://ml.example.com", popularityScore: 30, facets: { language: ["multilingual"] } },
    ];
    const ranked = rankSitesByRegion(items, ctx, (s) => ({
      url: s.url,
      popularityScore: s.popularityScore,
      locale: s.locale,
      facets: s.facets,
    }));
    expect(ranked.map((r) => r.id)).toEqual([
      "local-cn",
      "local-explicit",
      "global-explicit",
      "global-ml",
      "unknown-com",
      "foreign-jp",
    ]);
  });

  it("全球知名站兜底 + unknown 不沉底误杀 + popularityPin 绝不被越过", () => {
    const ctx = resolveRegionRankContext({ manual: "CN", lang: "zh" });
    const items = [
      { id: "tiny-jp", url: "https://tiny.jp", popularityScore: 0 },
      { id: "tiny-unknown", url: "https://tiny.com", popularityScore: 0 },
      { id: "tiny-cn", url: "https://tiny.cn", popularityScore: 15 },
      { id: "giant-unknown", url: "https://chatgpt.com", popularityScore: 85 },
      { id: "mid-cn", url: "https://mid.cn", popularityScore: 45 },
      { id: "mid-unknown", url: "https://mid.com", popularityScore: 48 },
      { id: "pinned-foreign", url: "https://official.uk", popularityScore: 0, popularityPin: true },
    ];
    const ranked = rankSitesByRegion(items, ctx, (s) => ({
      url: s.url,
      popularityScore: s.popularityScore,
      popularityPin: s.popularityPin,
    }));
    expect(ranked.map((r) => r.id)).toEqual([
      "pinned-foreign", // pin 永远第一
      "giant-unknown",  // 85+0 > 45+6，知名全球站兜底
      "mid-cn",         // 45+6=51 > 48+0，同档本国优先
      "mid-unknown",    // 48+0
      "tiny-cn",        // 15+6=21
      "tiny-unknown",   // 0+0 > 0-4，unknown 不被异国压底
      "tiny-jp",        // 0-4=-4
    ]);
  });

  it("/en 英文模式：intl(en/multilingual/global) > unknown > local_non_en(zh-only/.cn)，高知名度 unknown 仍兜底", () => {
    const ctx = resolveRegionRankContext({ lang: "en" });
    const items = [
      { id: "zh-only", url: "https://tool.cn", popularityScore: 30, facets: { language: ["zh"] } },
      { id: "unknown-mid", url: "https://tool.com", popularityScore: 30 },
      { id: "en-tagged", url: "https://docs.example.com", popularityScore: 30, facets: { language: ["en"] } },
      { id: "ml-tagged", url: "https://app.example.com", popularityScore: 30, facets: { language: ["multilingual"] } },
      { id: "global-scope", url: "https://world.example.com", popularityScore: 30, locale: { scope: "global", countries: [] } },
      { id: "giant-unknown", url: "https://github.com", popularityScore: 87 },
    ];
    const ranked = rankSitesByRegion(items, ctx, (s) => ({
      url: s.url,
      popularityScore: s.popularityScore,
      locale: s.locale,
      facets: s.facets,
    }));
    expect(ranked.map((r) => r.id)).toEqual([
      "giant-unknown",
      "en-tagged",
      "ml-tagged",
      "global-scope",
      "unknown-mid",
      "zh-only",
    ]);
  });

  it("GLOBAL / none 模式：严格保持输入原序（零重排）", () => {
    const ctx = resolveRegionRankContext({ manual: "GLOBAL" });
    const items = [
      { id: "jp", url: "https://a.jp", popularityScore: 0 },
      { id: "cn", url: "https://b.cn", popularityScore: 0 },
      { id: "unk", url: "https://c.com", popularityScore: 0 },
    ];
    const ranked = rankSitesByRegion(items, ctx, (s) => ({ url: s.url, popularityScore: s.popularityScore }));
    expect(ranked.map((r) => r.id)).toEqual(["jp", "cn", "unk"]);
  });

  it("搜索 rerankSearchHitsByRegion：钉住 exactTitle，有界调整并写入可解释 contributions.region，不丢不增命中", () => {
    const ctx = resolveRegionRankContext({ manual: "CN", lang: "zh" });
    const hits: SearchHit[] = [
      { siteId: "exact-jp", score: 0.015, contributions: { exact: { rank: 1, value: 0.015 } } },
      { siteId: "unk-close", score: 0.022, contributions: { fts: { rank: 1, value: 0.022 } } },
      { siteId: "cn-close", score: 0.021, contributions: { fts: { rank: 2, value: 0.021 } } },
      { siteId: "strong-unk", score: 0.030, contributions: { exact: { rank: 1, value: 0.023 } } },
      { siteId: "jp-close", score: 0.0215, contributions: { fts: { rank: 2, value: 0.0215 } } },
    ];
    const meta = new Map<string, RegionSiteSignal>([
      ["exact-jp", { url: "https://exact.jp" }],
      ["unk-close", { url: "https://unk.com" }],
      ["cn-close", { url: "https://cn.cn" }],
      ["strong-unk", { url: "https://strong.com" }],
      ["jp-close", { url: "https://close.jp" }],
    ]);
    const out = rerankSearchHitsByRegion(hits, meta, ctx, new Set(["exact-jp"]));
    expect(out.hits.map((h) => h.siteId)).toEqual([
      "exact-jp",    // exactTitle 钉首位
      "strong-unk",  // 0.030 强相关不被弱地区加分反超
      "cn-close",    // 0.021 + 0.0025 = 0.0235
      "unk-close",   // 0.022 + 0 = 0.022
      "jp-close",    // 0.0215 - 0.0015 = 0.020
    ]);
    expect(out.applied).toBe(true);
    expect(out.hits.find((h) => h.siteId === "cn-close")?.contributions.region?.value).toBeGreaterThan(0);
    expect(out.hits.find((h) => h.siteId === "jp-close")?.contributions.region?.value).toBeLessThan(0);
    expect(out.hits.find((h) => h.siteId === "unk-close")?.contributions.region).toBeUndefined();
    expect(out.hits).toHaveLength(hits.length);
  });

  it("性能预算：2,000 条站点单次排序 < 50ms", () => {
    const ctx = resolveRegionRankContext({ manual: "CN", lang: "zh" });
    const items = Array.from({ length: 2000 }, (_, i) => ({
      id: `s-${i}`,
      url: i % 10 === 0 ? `https://s${i}.cn` : i % 17 === 0 ? `https://s${i}.jp` : `https://s${i}.com`,
      popularityScore: (i * 13) % 88,
      facets: i % 11 === 0 ? { language: ["multilingual"] } : undefined,
    }));
    const t0 = performance.now();
    const out = rankSitesByRegion(items, ctx, (s) => ({
      url: s.url,
      popularityScore: s.popularityScore,
      facets: s.facets,
    }));
    const elapsed = performance.now() - t0;
    expect(out).toHaveLength(2000);
    expect(elapsed).toBeLessThan(50);
  });
});
