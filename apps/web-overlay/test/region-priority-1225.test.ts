import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sortCategoryItemsByMode } from "../src/components/navigation-category-section-meta";
import { searchApiPath, searchHref } from "../src/lib/search-page";
import { resolveRegionRankContext } from "../src/lib/site-locale/site-locale-rank";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..", "..");
const readOverlay = (rel: string) => readFileSync(resolve(REPO, "apps/web-overlay", rel), "utf8");

describe("单9 · 首页 / 分类 / 搜索 / /en 地区优先接入守卫", () => {
  it("首页 sortCategoryItemsByMode：CN 上下文下本国(.cn)优先于 unknown 与异国(.jp)，不破坏置顶与旧无参口径", () => {
    const cnCtx = resolveRegionRankContext({ manual: "CN", lang: "zh" });
    const items = [
      { id: "jp", href: "https://a.jp" },
      { id: "unk", href: "https://b.com" },
      { id: "cn", href: "https://c.cn" },
      { id: "pin", href: "https://d.jp" },
    ];
    expect(sortCategoryItemsByMode(items, ["pin"], "default").map((i) => i.id)).toEqual([
      "pin", "jp", "unk", "cn",
    ]);
    expect(sortCategoryItemsByMode(items, ["pin"], "default", {}, 0, cnCtx).map((i) => i.id)).toEqual([
      "pin", "cn", "unk", "jp",
    ]);
    expect(sortCategoryItemsByMode(items, ["pin"], "adaptive", {}, 0, cnCtx).map((i) => i.id)).toEqual([
      "pin", "cn", "unk", "jp",
    ]);
  });

  it("首页 / 分类 / 搜索均已接线地区信号且不破旧契约", () => {
    const section = readOverlay("src/components/navigation-category-section.tsx");
    expect(section).toContain("resolveRegionRankContext");
    expect(section).toContain("activeRegionCtx");

    const catLib = readOverlay("src/lib/server/categories.ts");
    expect(catLib).toContain("opts?: { region?: string | null; lang?: 'zh' | 'en' | null }");

    const catBoard = readOverlay("src/app/category/[slug]/category-board.tsx");
    expect(catBoard).toContain("{ region: 'CN', lang: 'zh' }");
    expect(catBoard).toContain("data-region-kind=");
    expect(catBoard).toContain("rankSitesByRegion(");

    const searchRes = readOverlay("src/app/search/search-results.tsx");
    expect(searchRes).toContain("region: '地区优先'");
    expect(searchRes).toContain("国际 · EN");

    const searchPage = readOverlay("src/app/search/page.tsx");
    expect(searchPage).toContain("normalizeSearchRegion");
  });

  it("searchHref / searchApiPath 支持 region & lang，不传时输出完全不变", () => {
    expect(searchHref({ q: "ai" })).toBe("/search?q=ai");
    expect(searchHref({ q: "ai", lang: "en", region: "GLOBAL" })).toContain("lang=en");
    expect(searchHref({ q: "ai", lang: "en", region: "GLOBAL" })).toContain("region=GLOBAL");

    const baseParams = new URLSearchParams(searchApiPath("ai", 1).split("?")[1]);
    expect(baseParams.has("region")).toBe(false);
    expect(baseParams.has("lang")).toBe(false);

    const intlParams = new URLSearchParams(
      searchApiPath("ai", 1, null, { region: "GLOBAL", lang: "en" }).split("?")[1],
    );
    expect(intlParams.get("region")).toBe("GLOBAL");
    expect(intlParams.get("lang")).toBe("en");
  });

  it("/en 英文入口挂接真实国际优先推荐岛，零假数据且保留原有 SEO/JSON-LD 口径", () => {
    const enPage = readOverlay("src/app/en/page.tsx");
    expect(enPage).toContain("EnInternationalHighlights");
    expect(enPage).not.toContain("/en/site");
    expect(enPage).not.toContain("aggregateRating");

    const highlights = readOverlay("src/components/en-international-highlights.tsx");
    expect(highlights).toContain("region=GLOBAL&lang=en");
    expect(highlights).toContain("searchHref");
    expect(highlights).not.toContain("aggregateRating");
  });
});
