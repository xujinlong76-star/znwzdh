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
 *
 * 第 36 轮复核升级（F-N5 守卫系统性漏检）：旧扫描只看含字面 safeHref(
 * 且含 target= 的 <a> 标签，合规判定是 file 级（文件任意处有上报即过），
 * 且标签正则会被 onClick 箭头 `=>` 的 `>` 截断——window.open / 变量
 * 间接 href / 无 target 锚点 / Button onClick 出站全部在视野外，
 * 速览弹窗整文件零上报却守卫全绿。本版改花括号感知标签提取 +
 * handler 级合规判定 + window.open/safeWindowOpen/location 出站扫描 +
 * snippet 级白名单。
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
    expect(comp).toContain("isSafeHttpUrl(safeTarget)"); // 第 39 轮：'#' fallback 不过闸
    // 第 36 轮 F-N5-5：中键打开同样是真实访问，必须 auxclick 上报；
    // target 须尊重用户「外部链接打开方式」偏好而非恒 _blank。
    expect(comp).toContain("onAuxClick");
    expect(comp).toContain("target");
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

describe("A8 访问历史：全仓出站扫描（第 36 轮 F-N5 升级）", () => {
  // 白名单：无收录 siteId 的出站面与非用户访问面。snippet 限定到具体
  // 出站形态（同一文件其余出站仍须接线）；整文件条目只允许管理台目录
  // 与纯工具面。新增白名单必须写明理由。
  const WHITELIST: Array<{ file: string; snippet: string; reason: string }> = [
    { file: "src/app/admin/", snippet: "", reason: "管理台面：管理员点击不进用户访问历史" },
    { file: "src/app/brief/brief-timeline.tsx", snippet: "item.url", reason: "简报热榜外链无收录 siteId" },
    { file: "src/app/brief/brief-watch.tsx", snippet: "playUrl", reason: "短剧播放链接，追剧面有自身记录" },
    { file: "src/app/brief/page.tsx", snippet: "item.url", reason: "简报热榜与来源主页链接无收录 siteId" },
    { file: "src/components/home-brief-strip.tsx", snippet: "item.url", reason: "简报精选外链无收录 siteId" },
    { file: "src/app/me/watchlist/page.tsx", snippet: "playUrl", reason: "短剧播放链接，追剧面有自身记录" },
    { file: "src/app/exam/guokao-checklist/page.tsx", snippet: "safeHref", reason: "国考官方入口固定 URL，无收录 siteId" },
    { file: "src/app/exam/my-exam-tracker.tsx", snippet: "safeHref", reason: "考试日历节点官方入口，无收录 siteId" },
    { file: "src/components/guangdong-zikao-signup-card.tsx", snippet: "safeHref", reason: "自考官方入口固定 URL" },
    { file: "src/components/guokao-admission-reminder.tsx", snippet: "safeHref", reason: "国考官方入口固定 URL" },
    { file: "src/components/home-today-zone.tsx", snippet: "safeHref", reason: "考试日历节点与短剧播放链接，无收录 siteId" },
    { file: "src/app/marketplace/[slug]/detail-tab-panels.tsx", snippet: "safeHref", reason: "插件截图与插件声明站点预览，无收录 siteId" },
    { file: "src/app/marketplace/[slug]/plugin-detail-view.tsx", snippet: "safeHref", reason: "作者捐赠链接" },
    { file: "src/app/marketplace/author/[key]/author-plugins-view.tsx", snippet: "safeHref", reason: "作者主页与社交链接" },
    { file: "src/app/search/search-results.tsx", snippet: "engine.url", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/app/search/search-results-extras.tsx", snippet: "engine.url", reason: "搜索引擎直达链接非收录站点（自 search-results.tsx 拆分）" },
    { file: "src/components/search/search-palette-presentation.tsx", snippet: "engine.url", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/components/search/spotlight-presentation.tsx", snippet: "engine.url", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/components/site-sub-links.tsx", snippet: "popup.link.urlTemplate", reason: "子站官方快捷入口无独立收录 siteId（所属主站已在详情页上报）" },
    { file: "src/app/videos/v/[id]/page.tsx", snippet: "safeHref", reason: "视频来源链接，视频面有自身播放记录" },
    { file: "src/components/architecture-recipe-card.tsx", snippet: "safeHref", reason: "AI 配方工具无收录 siteId" },
    { file: "src/components/ai/site-health-audit-modal.tsx", snippet: "safeHref", reason: "AI 建议 URL 无收录 siteId" },
    { file: "src/components/drama-content.tsx", snippet: "drama.externalUrl", reason: "短剧播放链接" },
    { file: "src/components/drama-content.tsx", snippet: "entry.playUrl", reason: "短剧播放链接" },
    { file: "src/components/drama-rankings-section.tsx", snippet: "playUrl", reason: "短剧播放链接" },
    { file: "src/components/home-drama-cinema.tsx", snippet: "e.playUrl", reason: "短剧播放链接" },
    { file: "src/components/modular/modules/iframe-widget.tsx", snippet: "safeHref", reason: "用户自定义 iframe URL" },
    { file: "src/components/modular/modules/rss-feed-widget.tsx", snippet: "safeHref", reason: "RSS 文章链接无收录 siteId" },
    { file: "src/components/plugins/plugin-url-health/", snippet: "", reason: "体检工具面（main 拆分后子目录）：wayback 与插件声明 URL 核查，非用户访问" },
    { file: "src/components/plugins/studio-sandbox-panel.tsx", snippet: "", reason: "插件工作室预览面" },
    { file: "src/components/reader/site-archive-reader-modal.tsx", snippet: "safeWindowOpen", reason: "存档快照/归档打开，非站点访问" },
    { file: "src/components/site-peek-dialog.tsx", snippet: "rel.targetUrl", reason: "关系目标无 targetSiteId（types/navigation.ts Relation 无该字段）" },
    { file: "src/components/site-peek-dialog.tsx", snippet: "safeWindowOpen(snap)", reason: "历史快照打开，非站点访问" },
    { file: "src/components/site-peek-dialog.tsx", snippet: "safeWindowOpen(pl.url)", reason: "平替预览截图链接，无收录 siteId" },
    { file: "src/components/site-peek-dialog.tsx", snippet: "safeWindowOpen(visualUrl)", reason: "站点截图大图预览" },
    { file: "src/components/site-peek-dialog.tsx", snippet: "safeWindowOpen(previewSrc)", reason: "iframe 预览源在新窗口打开，速览面自身预览" },
    { file: "src/components/site-card.tsx", snippet: "", reason: "overlay onClick 由调用方经 overlayProps 传入，调用方逐个接线（下方另有断言）" },
    { file: "src/components/site-detail-view.tsx", snippet: "video.href", reason: "视频链接，视频面有自身播放记录" },
    { file: "src/components/submission-form.tsx", snippet: "safeHref", reason: "GitHub issue 链接" },
    { file: "src/components/video-mini-player.tsx", snippet: "safeHref", reason: "视频播放源链接" },
    { file: "src/components/video-player-page.tsx", snippet: "safeHref", reason: "视频播放源链接" },
    { file: "src/components/ecosystem-graph.tsx", snippet: "db_", reason: "图谱样本节点无收录 id；动态 db_ 节点剥前缀上报（handler 内判定）" },
    { file: "src/components/graph/knowledge-star-map-modal.tsx", snippet: "site_", reason: "图谱样本节点无收录 id；site_ 节点剥前缀上报（handler 内判定）" },
    { file: "src/app/brief/brief-timeline.tsx", snippet: "pick.url", reason: "简报精选外链无收录 siteId" },
    { file: "src/app/brief/[date]/page.tsx", snippet: "pick.url", reason: "简报详情热榜外链无收录 siteId" },
    { file: "src/app/brief/page.tsx", snippet: "homeUrl", reason: "简报来源主页链接无收录 siteId" },
    { file: "src/components/home-brief-strip.tsx", snippet: "pick.url", reason: "简报精选外链无收录 siteId" },
    { file: "src/components/announcement-bar.tsx", snippet: "href={href}", reason: "公告链接（站内/外部运营链接）无收录 siteId" },
    { file: "src/components/drama-rankings-section.tsx", snippet: "drama.externalUrl", reason: "短剧播放链接" },
    { file: "src/components/growth/GrowthHeroBar.tsx", snippet: "quickLevelUpTask.href", reason: "成长任务站内链接" },
    { file: "src/components/growth/TodayAndTasksView.tsx", snippet: "task.href", reason: "成长任务站内链接" },
    { file: "src/components/growth/TodayAndTasksView.tsx", snippet: "activeOnboarding.href", reason: "新手引导站内链接" },
    { file: "src/components/navigation-card.tsx", snippet: "buildDeadLinkWaybackUrl", reason: "死链历史快照打开，非站点访问" },
    { file: "src/components/overview/OverviewPage.tsx", snippet: "href={safeHref(href)}", reason: "概览卡片站内链接渲染器" },
    { file: "src/components/search/search-palette-presentation.tsx", snippet: "google.com/search", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/components/search/search-palette-presentation.tsx", snippet: "github.com/search", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/components/search/search-palette-presentation.tsx", snippet: "baidu.com/s", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/components/search/search-palette-presentation.tsx", snippet: "bing.com/search", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/components/search/search-palette-presentation.tsx", snippet: "omniCommand.url", reason: "命令面板外部命令链接无收录 siteId" },
    { file: "src/components/search/search-palette-presentation.tsx", snippet: "action.href", reason: "命令面板动作链接无收录 siteId" },
    { file: "src/components/search/spotlight-presentation.tsx", snippet: "google.com/search", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/components/search/spotlight-presentation.tsx", snippet: "github.com/search", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/components/search/spotlight-presentation.tsx", snippet: "baidu.com/s", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/components/search/spotlight-presentation.tsx", snippet: "bing.com/search", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/components/search/spotlight-presentation.tsx", snippet: "externalSearchHref", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/components/site-decision-kit.tsx", snippet: "a.href", reason: "替代链接为站内 /site 详情（调用方构造），非出站" },
    { file: "src/components/site-decision-kit.tsx", snippet: "directAnswer.topHref", reason: "平替直答首选链接为站内 /site 详情（调用方构造），非出站" },
    { file: "src/components/site-decision-kit.tsx", snippet: "r.href", reason: "平替直答次选链接为站内 /site 详情（调用方构造），非出站" },
    { file: "src/components/site-decision-kit.tsx", snippet: "row.sourceUrl", reason: "核验事实官方来源链接（价格/条款页），非收录站点访问，不进访问历史" },
    { file: "src/components/user-center/custom-sites-view.tsx", snippet: "href={href}", reason: "用户自加站点无收录 id" },
    { file: "src/components/user-center/data-safety-card.tsx", snippet: "next.href", reason: "数据安全下一步站内链接" },
    { file: "src/components/user-center/user-center-shell.tsx", snippet: "href={safeHref(href)}", reason: "用户中心站内导航渲染器" },
    { file: "src/components/search/spotlight-results.tsx", snippet: "video.href", reason: "视频播放链接，视频面有自身播放记录" },
    { file: "src/components/search/search-palette-presentation.tsx", snippet: "openFavorite", reason: "收藏出站 handler 在 controller 内 recordOfflineVisit+reportClick 上报（跨文件，扫描器只看本文件）" },
    { file: "src/hooks/use-search-palette-controller.ts", snippet: "omniCmd.url", reason: "命令面板外部命令链接无收录 siteId" },
    { file: "src/hooks/use-spotlight-controller.ts", snippet: "video.href", reason: "视频播放链接，视频面有自身播放记录" },
    { file: "src/components/search/search-engine-switch.tsx", snippet: "externalSearchUrl", reason: "搜索引擎直达链接非收录站点" },
    { file: "src/components/video-card.tsx", snippet: "item.href", reason: "视频播放链接，视频面有自身播放记录" },
    { file: "src/app/me/notifications/page.tsx", snippet: "link", reason: "通知链接无收录 siteId" },
    { file: "src/components/ai/ai-copilot-drawer.tsx", snippet: "href={safe}", reason: "AI 引用链接已写离线最近访问，无收录 siteId 时不编造服务端上报" },
    { file: "src/components/modular/modules/declarative-widget.tsx", snippet: "href={safeHref}", reason: "用户声明式小部件自定义链接无收录 siteId" },
    { file: "src/components/site-detail-view.tsx", snippet: "waybackUrl", reason: "历史快照打开，非站点访问" },
    { file: "src/components/search/search-palette-presentation.tsx", snippet: "liveOmni.url", reason: "命令面板外部命令链接无收录 siteId" },
    { file: "src/components/search/search-palette-presentation.tsx", snippet: "omni.url", reason: "命令面板外部命令链接无收录 siteId" },
    { file: "src/lib/plugins/review-prompt.ts", snippet: "location.assign(url)", reason: "插件评价提示跳转站内评价页" },
    { file: "src/lib/safe-url.ts", snippet: "", reason: "安全 URL 工具本身，非用户访问面" },
    { file: "src/components/modular/modules/github-heatmap-widget.tsx", snippet: "github.com/", reason: "GitHub 主页字面量链接无收录 siteId" },
    { file: "src/app/marketplace/[slug]/plugin-detail-view.tsx", snippet: "plugin.homepage", reason: "插件主页链接无收录 siteId" },
    { file: "src/app/weather/weather-page.tsx", snippet: "open-meteo.com", reason: "天气数据来源字面量链接" },
    { file: "src/components/ai/ai-finder-panel.tsx", snippet: "so.qq.com", reason: "搜索引擎字面量链接" },
    { file: "src/components/footer.tsx", snippet: "beian.miit.gov.cn", reason: "备案号官方链接" },
    { file: "src/components/navigation-toolbar.tsx", snippet: "NavSphere", reason: "上游仓库字面量链接" },
    { file: "src/components/search/search-palette-ai-tab.tsx", snippet: "so.qq.com", reason: "搜索引擎字面量链接" },
  ];

  const REPORT_TOKENS = /reportClick|recordOfflineVisit|reportVisit|reportOutboundVisit|handleLinkClick|handleSiteClick/;

  function listSourceFiles(dir: string, acc: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) listSourceFiles(p, acc);
      else if (p.endsWith(".tsx") || p.endsWith(".ts")) acc.push(p);
    }
    return acc;
  }

  /** 花括号/引号感知的 JSX 标签提取：`=>` 的 `>` 不截断标签。 */
  function extractTags(text: string, tagName: string): Array<{ tag: string; index: number }> {
    const out: Array<{ tag: string; index: number }> = [];
    const re = new RegExp(`<${tagName}(?=[\\s/>])`, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      let i = m.index + tagName.length + 1;
      let depth = 0;
      let quote: string | null = null;
      while (i < text.length) {
        const ch = text[i];
        if (quote) {
          if (ch === "\\") i++;
          else if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
        else if (ch === "{") depth++;
        else if (ch === "}") depth--;
        else if (ch === ">" && depth === 0) break;
        i++;
      }
      out.push({ tag: text.slice(m.index, i + 1), index: m.index });
      re.lastIndex = i + 1;
    }
    return out;
  }

  /** handler 级合规：onClick 处理器文本（或其调用的一层本地函数）含上报调用。 */
  function handlerReports(text: string, handlerExpr: string): boolean {
    if (REPORT_TOKENS.test(handlerExpr)) return true;
    const ids = [...handlerExpr.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)].map((x) => x[1]!);
    // 裸引用 handler（onClick={handleX}）也认
    const bare = handlerExpr.trim();
    if (/^[A-Za-z_$][\w$]*$/.test(bare)) ids.push(bare);
    for (const id of ids) {
      const defRe = new RegExp(`(?:const|let|function)\\s+${id}\\b`);
      const dm = defRe.exec(text);
      if (!dm) continue;
      const braceAt = text.indexOf("{", dm.index);
      if (braceAt < 0 || braceAt - dm.index > 400) continue;
      let depth = 0;
      let end = braceAt;
      for (; end < Math.min(text.length, braceAt + 4000); end++) {
        if (text[end] === "{") depth++;
        else if (text[end] === "}") {
          depth--;
          if (depth === 0) { end++; break; }
        }
      }
      if (REPORT_TOKENS.test(text.slice(braceAt, end))) return true;
    }
    return false;
  }

  function extractHandler(tag: string): string | null {
    const m = /onClick=\{/.exec(tag);
    if (!m) return null;
    let i = m.index + m[0].length;
    let depth = 1;
    const start = i;
    while (i < tag.length && depth > 0) {
      if (tag[i] === "{") depth++;
      else if (tag[i] === "}") depth--;
      i++;
    }
    return tag.slice(start, i - 1);
  }

  /** 出站调用所在的最小包围块（向后找未闭合的 `{`，向前找其闭合）。 */
  function enclosingBlock(text: string, idx: number): string {
    let depth = 0;
    let start = 0;
    for (let i = idx - 1; i >= 0; i--) {
      if (text[i] === "}") depth++;
      else if (text[i] === "{") {
        if (depth === 0) { start = i; break; }
        depth--;
      }
    }
    depth = 0;
    let end = text.length;
    for (let i = start; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") {
        depth--;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    return text.slice(start, end);
  }

  function whitelisted(rel: string, around: string): boolean {
    return WHITELIST.some(
      (w) => rel.startsWith(w.file) && (w.snippet === "" || around.includes(w.snippet)),
    );
  }

  it("每个出站锚点与程序化出站要么 handler 级上报、要么在 snippet 白名单内", () => {
    const violations: string[] = [];
    for (const abs of listSourceFiles(join(ROOT, "src"))) {
      const rel = abs.slice(ROOT.length + 1).replace(/\\/g, "/");
      const text = readFileSync(abs, "utf8");
      const lineOf = (idx: number) => text.slice(0, idx).split("\n").length;

      // ① <a>/<Link> 锚点：href 表达式指向外部地址（safeHref / .url / .href / 任意 href 变量）
      for (const { tag, index, tagName } of [
        ...extractTags(text, "a").map((t) => ({ ...t, tagName: "a" })),
        ...extractTags(text, "Link").map((t) => ({ ...t, tagName: "Link" })),
      ]) {
        const hrefM = /href\s*=\s*\{([^}]*)\}|href\s*=\s*"(https?:[^"]*)"|href\s*=\s*'(https?:[^']*)'/.exec(tag);
        if (!hrefM) continue;
        const expr = hrefM[1] ?? hrefM[2] ?? hrefM[3] ?? "";
        if (/^['"`]\//.test(expr.trim()) || expr.includes("/site/") || expr.includes("`/")) continue;
        // <Link> 是站内导航组件：只有明确外部目标（.url/http/external/
        // target=_blank）才按出站面扫，.href 站内路由不误报。
        const literalExternal = /['"`]https?:/.test(expr) || /^https?:/.test(expr.trim());
        if (tagName === "Link" && !literalExternal && !/\.url\b|https?:|external|targetUrl|siteUrl/.test(expr) && !/target\s*=\s*\{?\s*['"`]_blank/.test(tag) && !/target\s*=\s*\{[^}]*(_blank|target|linkTarget)/.test(tag)) continue;
        const hrefVariable = /^[A-Za-z_$][\w$]*$/.test(expr.trim());
        if (hrefVariable) {
          // 任意 href 变量都进扫描，但先解析其本地赋值：站内路径常量/
          // 内部 action 变量不是出站面；赋值为 .url/.href/safeHref/http
          // 或变量名本身表明外部目标（target/destination/external/siteUrl）
          // 才按出站面要求上报。解析不到赋值且名字不表明外部时不误报。
          const name = expr.trim();
          const assigns = [...text.slice(0, index).matchAll(new RegExp(`(?:const|let|var)\\s+${name}\\s*(?::[^=]+)?=\\s*([^;\\n]+)`, "g"))];
          let assigned = assigns[assigns.length - 1]?.[1] ?? "";
          if (!assigned) {
            // destructured: const { url: link } = site / const { href } = item
            const destructured = new RegExp(`\\{[^}]*\\b(?:url|href)\\s*:\\s*${name}\\b[^}]*\\}\\s*=\\s*([^;\\n]+)`).exec(text.slice(0, index));
            if (destructured) assigned = `destructured.url ${destructured[1] ?? ""}`;
            else if (name === "url" || name === "href") {
              const shorthandDestructured = new RegExp(`\\{[^}]*\\b${name}\\b[^}]*\\}\\s*=\\s*([^;\\n]+)`).exec(text.slice(0, index));
              if (shorthandDestructured) assigned = `destructured.url ${shorthandDestructured[1] ?? ""}`;
            }
          }
          if (/marketplaceSearchHref|['"`]\//.test(assigned)) continue;
          const externalName = /target|destination|external|siteUrl|outbound/i.test(name);
          const externalValue = /\.url\b|\.href\b|safeHref\(|https?:/.test(assigned);
          if (!externalName && !externalValue) continue;
        } else if (!literalExternal && !/safeHref\(|\.url\b|\.href\b|\.link\b|\.website\b|\.homepage\b|\.address\b|\bhref\b|\burl\b|target|destination|external/.test(expr)) continue;
        if (whitelisted(rel, tag)) continue;
        const handler = extractHandler(tag);
        const compliant = handler !== null && handlerReports(text, handler);
        if (!compliant) violations.push(`${rel}:${lineOf(index)} <a href={${expr.slice(0, 60)}}>`);
      }

      // ② 程序化出站：window.open / safeWindowOpen / location.assign
      for (const m of text.matchAll(/(window\.open|safeWindowOpen|window\.location\.assign|location\.assign|window\.location\.href|location\.href)\s*(\(|=)/g)) {
        const idx = m.index ?? 0;
        const callText = text.slice(idx, idx + 160);
        if (!/\.url\b|\.href\b|\.link\b|\.website\b|\.homepage\b|\.address\b|\bhref\b|\burl\b|https?:|targetUrl|selectedNode|previewSrc|snap|visualUrl|pl\.url/.test(callText)) continue;
        if ((/=\s*`\//.test(callText) || /=\s*['"]\//.test(callText)) && !/\$\{[^}]*\.url/.test(callText)) continue; // 站内路径赋值
        if (m[1].endsWith("location.href")) {
          const rhs = callText.slice(callText.indexOf("=") + 1);
          if (!/\.url\b|\.href\b|\.link\b|\.website\b|\burl\b|\bdest\b|\blink\b|destination|outbound|target|external|https?:/.test(rhs)) continue;
        }
        const rawBlock = enclosingBlock(text, idx);
        // 合规窗口封顶：整组件级包围块不能凭远处无关上报过关；
        // 上报须在调用点 ±1200 字符内（同 handler 的真实距离量级）。
        const block = text.slice(Math.max(0, idx - 1200), idx + 1200);
        if (whitelisted(rel, rawBlock.slice(0, 400) + callText + block)) continue;
        if (!REPORT_TOKENS.test(block) && !handlerReports(text, block.slice(0, 200))) {
          violations.push(`${rel}:${lineOf(idx)} ${m[1]}(${callText.slice(m[1].length + 1, m[1].length + 50)}…)`);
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

  it("第 36 轮 F-N5 点名面逐个接线", () => {
    // 速览弹窗：访问主站/双曲平替/快捷操作深链三处上报
    const peek = src("src/components/site-peek-dialog.tsx");
    expect(peek).toContain("reportClick");
    expect(peek).toContain("recordOfflineVisit");
    expect(peek).toContain("alt.site.id");
    // 图谱面：动态节点剥前缀上报
    expect(src("src/components/ecosystem-graph.tsx")).toContain("db_");
    expect(src("src/components/ecosystem-graph.tsx")).toContain("reportClick");
    expect(src("src/components/graph/knowledge-star-map-modal.tsx")).toContain("reportClick");
    // 视频页搜索栏选中上报
    expect(src("src/components/search-bar.tsx")).toContain("itemWithHref.id");
    // 存档阅读器源页面上报
    expect(src("src/components/reader/site-archive-reader-modal.tsx")).toContain("reportClick");
    // 投稿反馈 approved 上报
    expect(src("src/components/user-center/submission-feedback-view.tsx")).toContain("reportClick");
    // 全部打开逐条上报
    expect(src("src/app/pack/page.tsx")).toContain("reportClick");
    // AI 引用写离线最近访问
    expect(src("src/components/ai/ai-copilot-drawer.tsx")).toContain("recordOfflineVisit");
    // hot 写离线最近访问
    expect(src("src/app/hot/hot-view.tsx")).toContain("recordOfflineVisit");
    // favorites-dock 尊重 linkTarget 偏好
    expect(src("src/components/modular/modules/favorites-dock-widget.tsx")).toContain("target={linkTarget}");
  });
});
