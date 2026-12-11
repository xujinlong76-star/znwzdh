/**
 * A8 复测守卫：访问历史记录面必须覆盖主要出站旅程。
 *
 * 2026-12-12 收官复测实证：登录用户在 /sites 点「新窗口直达」外链图标、
 * 经目录进 /site 详情再点「立即直达官方主站」，/api/me/visits 恒为 0——
 * 目录网格、分类板、站点详情、合集详情、场景页、搜索页六个面的出站
 * 锚点都没有 reportClick/recordOfflineVisit，只有首页卡片/hot/搜索
 * 浮层等面在报。访问历史因此对最主要的浏览路径恒空。
 *
 * 口径：出站到收录站点的用户点击必须经 SiteOutboundLink（或同等
 * reportClick+recordOfflineVisit 调用）上报；服务端组件用该客户端
 * 组件承载。管理台面不在此列（管理员点击不进用户历史/CTR）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

const ROOT = overlayRoot();
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

describe("A8 访问历史：出站点击上报组件", () => {
  it("SiteOutboundLink 同时写本机最近访问与服务端点击事件", () => {
    const comp = src("src/components/site-outbound-link.tsx");
    expect(comp).toContain("'use client'");
    expect(comp).toContain("recordOfflineVisit");
    expect(comp).toContain("reportClick");
    expect(comp).toContain("getIdentity()");
    // 无 siteId 时不编造上报（外部替代链接等无收录 id 的出站不进历史）
    expect(comp).toContain("if (!siteId) return");
  });
});

describe("A8 访问历史：六个出站面接线", () => {
  const surfaces: Array<[string, string]> = [
    ["站点目录网格", "src/components/sites-directory-filterable-grid.tsx"],
    ["分类板", "src/app/category/[slug]/category-board.tsx"],
    ["合集详情", "src/app/collections/[slug]/collection-detail-view.tsx"],
    ["场景详情", "src/app/scenes/[id]/page.tsx"],
    ["搜索结果", "src/app/search/search-results.tsx"],
  ];

  for (const [name, rel] of surfaces) {
    it(`${name}（${rel}）的出站锚点经 SiteOutboundLink 上报`, () => {
      const text = src(rel);
      expect(text).toContain("SiteOutboundLink");
      // 不得残留裸出站锚点：safeHref(site.url) 只许出现在 SiteOutboundLink 的 href 里
      const bareAnchors = [...text.matchAll(/<a\s[^>]*href=\{safeHref\(site\.url\)\}/gs)];
      expect(bareAnchors).toHaveLength(0);
    });
  }

  it("站点详情主出站与替代链接上报（替代链接仅 targetSiteId 存在时报）", () => {
    const text = src("src/components/site-detail-view.tsx");
    expect(text).toContain("SiteOutboundLink");
    expect(text).toContain("alt.targetSiteId");
    expect(text).toContain("reportClick");
  });
});
