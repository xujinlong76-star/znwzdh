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
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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

describe("A8 访问历史：全仓出站锚点扫描（第 35 轮 N5 升级）", () => {
  // 白名单：无收录 siteId 的出站面（热榜/视频/考试官方入口/作者链接等）与
  // 非用户访问面（管理台、体检工具、预览）。snippet 限定到具体锚点形态，
  // 同文件其余锚点仍须接线。新增白名单必须写明理由。
  const WHITELIST: Array<{ file: string; snippet?: string; reason: string }> = [
    { file: "src/app/admin/", reason: "管理台面：管理员点击不进用户访问历史" },
    { file: "src/app/brief/brief-timeline.tsx", reason: "简报热榜外链无收录 siteId" },
    { file: "src/app/brief/brief-watch.tsx", reason: "短剧播放链接，追剧面有自身记录" },
    { file: "src/app/brief/page.tsx", reason: "简报热榜与来源主页链接无收录 siteId" },
    { file: "src/components/home-brief-strip.tsx", reason: "简报精选外链无收录 siteId" },
    { file: "src/app/me/watchlist/page.tsx", reason: "短剧播放链接，追剧面有自身记录" },
    { file: "src/app/exam/guokao-checklist/page.tsx", reason: "国考官方入口固定 URL，无收录 siteId" },
    { file: "src/app/exam/my-exam-tracker.tsx", reason: "考试日历节点官方入口，无收录 siteId" },
    { file: "src/components/guangdong-zikao-signup-card.tsx", reason: "自考官方入口固定 URL" },
    { file: "src/components/guokao-admission-reminder.tsx", reason: "国考官方入口固定 URL" },
    { file: "src/components/home-today-zone.tsx", reason: "考试日历节点与短剧播放链接，无收录 siteId" },
    { file: "src/app/marketplace/[slug]/detail-tab-panels.tsx", reason: "插件截图与插件声明站点预览，无收录 siteId" },
    { file: "src/app/marketplace/[slug]/plugin-detail-view.tsx", reason: "作者捐赠链接" },
    { file: "src/app/marketplace/author/[key]/author-plugins-view.tsx", reason: "作者主页与社交链接" },
    { file: "src/app/search/search-results.tsx", snippet: "engine.url", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/app/videos/v/[id]/page.tsx", reason: "视频来源链接，视频面有自身播放记录" },
    { file: "src/components/architecture-recipe-card.tsx", reason: "AI 配方工具无收录 siteId" },
    { file: "src/components/ai/site-health-audit-modal.tsx", reason: "AI 建议 URL 无收录 siteId" },
    { file: "src/components/drama-content.tsx", snippet: "drama.externalUrl", reason: "短剧播放链接" },
    { file: "src/components/drama-content.tsx", snippet: "entry.playUrl", reason: "短剧播放链接" },
    { file: "src/components/drama-rankings-section.tsx", reason: "短剧播放链接" },
    { file: "src/components/home-drama-cinema.tsx", snippet: "e.playUrl", reason: "短剧播放链接" },
    { file: "src/components/modular/modules/iframe-widget.tsx", reason: "用户自定义 iframe URL" },
    { file: "src/components/modular/modules/rss-feed-widget.tsx", reason: "RSS 文章链接无收录 siteId" },
    { file: "src/components/plugins/plugin-url-health-panel.tsx", reason: "体检工具面：wayback 与插件声明 URL 核查，非用户访问" },
    { file: "src/components/plugins/studio-sandbox-panel.tsx", reason: "插件工作室预览面" },
    { file: "src/components/reader/site-archive-reader-modal.tsx", reason: "存档快照链接" },
    { file: "src/components/site-card.tsx", reason: "overlay onClick 由调用方经 overlayProps 传入，调用方逐个接线（下方另有断言）" },
    { file: "src/components/site-detail-view.tsx", snippet: "video.href", reason: "视频链接，视频面有自身播放记录" },
    { file: "src/components/submission-form.tsx", reason: "GitHub issue 链接" },
    { file: "src/components/user-center/submission-feedback-view.tsx", reason: "用户投稿 URL，尚未收录" },
    { file: "src/components/video-mini-player.tsx", reason: "视频播放源链接" },
    { file: "src/components/video-player-page.tsx", reason: "视频播放源链接" },
  ];

  function listTsx(dir: string, acc: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) listTsx(p, acc);
      else if (p.endsWith(".tsx")) acc.push(p);
    }
    return acc;
  }

  it("每个带 safeHref 出站锚点要么上报、要么在白名单内", () => {
    const violations: string[] = [];
    for (const abs of listTsx(join(ROOT, "src"))) {
      const rel = abs.slice(ROOT.length + 1).replace(/\\/g, "/");
      const text = readFileSync(abs, "utf8");
      const fileReports = /reportClick|recordOfflineVisit|reportVisit/.test(text);
      for (const m of text.matchAll(/<a\s[^>]*?>/gs)) {
        const tag = m[0];
        if (!tag.includes("safeHref(") || !/target=/.test(tag)) continue;
        const whitelisted = WHITELIST.some(
          (w) => rel.startsWith(w.file) && (!w.snippet || tag.includes(w.snippet)),
        );
        if (whitelisted) continue;
        const compliant = /onClick=/.test(tag) && fileReports;
        if (!compliant) {
          const line = text.slice(0, m.index).split("\n").length;
          violations.push(`${rel}:${line}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("SiteCard overlay 调用方逐个接线：标签板与导航卡都传上报 onClick", () => {
    const tagBoard = src("src/components/tag-results-board.tsx");
    expect(tagBoard).toContain("overlayProps");
    expect(tagBoard).toContain("reportClick");
    const navCard = src("src/components/navigation-card.tsx");
    expect(navCard).toContain("handleLinkClick");
  });

  it("公开分享页出站走 SiteOutboundLink", () => {
    expect(src("src/app/pub/[slug]/page.tsx")).toContain("SiteOutboundLink");
    expect(src("src/app/pub/compare/[slug]/page.tsx")).toContain("SiteOutboundLink");
  });
});
