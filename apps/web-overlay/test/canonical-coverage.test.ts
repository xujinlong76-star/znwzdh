import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * canonical 覆盖守卫（2026-10-21）。
 *
 * 收录型页面必须自指 canonical，否则同一个内容会被 query/分页/别名拆成
 * 多个 URL 竞争同一关键词。这里锁住「谁负责写 canonical」与写法：
 *   - 动态页 canonical 必须由**运行时参数**拼出来，不能是写死的字面量；
 *   - 分页页 canonical 自指（第 2 页不回指第 1 页），与 noindex 口径一致；
 *   - canonical 只写相对路径，origin 统一交给 metadataBase（避免硬编码域名）。
 *
 * 首页 canonical 由 /page.tsx 的 generateMetadata 提供（'/'），单独校验。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

const SELF_CANONICAL = [
  // 2026-12-18 深测 N2：/privacy、/terms 此前只有 title/description，
  // 无 canonical/og:url（/about 同型问题在 fix/about-seo-meta-1217 单独修）。
  { file: "src/app/privacy/page.tsx", snippet: "canonical: '/privacy'" },
  { file: "src/app/terms/page.tsx", snippet: "canonical: '/terms'" },
  { file: "src/app/hot/page.tsx", snippet: "canonical: '/hot'" },
  // /search 虽 noindex，canonical 自指收敛 q/page/tag 参数变体（2026-12-26 补守卫，此前清单漏列）。
  { file: "src/app/search/page.tsx", snippet: "canonical: '/search'" },
  { file: "src/app/category/page.tsx", snippet: "canonical: '/category'" },
  { file: "src/app/collections/layout.tsx", snippet: "canonical: '/collections'" },
  { file: "src/app/tags/page.tsx", snippet: "canonical: '/tags'" },
  // 静态信息页（2026-12-17 fixall 补齐）：about/privacy/terms/drama/weather
  // 此前无 canonical/og:url，裸域与 www 双 200 时会被拆成两个 URL 竞争。
  { file: "src/app/about/page.tsx", snippet: "canonical: '/about'" },
  { file: "src/app/privacy/page.tsx", snippet: "canonical: '/privacy'" },
  { file: "src/app/terms/page.tsx", snippet: "canonical: '/terms'" },
  { file: "src/app/drama/page.tsx", snippet: "canonical: '/drama'" },
  { file: "src/app/weather/page.tsx", snippet: "canonical: '/weather'" },
  { file: "src/app/sites/page.tsx", snippet: "const canonical = sitesPageHref(1)" },
  { file: "src/app/tags/[slug]/page.tsx", snippet: "const canonical = `/tags/${encodeURIComponent(canonicalSlug)}`" },
  {
    file: "src/app/collections/[slug]/page.tsx",
    snippet: "const canonical = `/collections/${encodeURIComponent(safeSlug)}`",
  },
  {
    file: "src/app/category/[slug]/page.tsx",
    snippet: "const canonical = categoryHref(data.category ?? safeRef, 1)",
  },
  {
    file: "src/app/category/[slug]/p/[n]/page.tsx",
    snippet: "const canonical = categoryHref(urlKey, n)",
  },
  {
    file: "src/app/marketplace/page.tsx",
    // F-2 星标是 per-identity 视图，不进 canonical（也不被索引），只保留通用筛选。
    snippet: "const canonical = `/marketplace${buildMarketplaceQuery({ ...state, starred: false })}`",
  },
];

describe("收录型页面的 canonical", () => {
  it.each(SELF_CANONICAL)("$file 输出 $snippet", ({ file, snippet }) => {
    const src = overlayFile(file);
    // 引号风格不构成语义差异（drama 页用双引号），归一后比对。
    expect(src.replace(/"/g, "'")).toContain(snippet);
    expect(src).toMatch(/alternates:\s*\{\s*canonical/);
  });

  it("canonical 一律相对路径（origin 交给 metadataBase，禁止写死域名）", () => {
    for (const { file } of SELF_CANONICAL) {
      const src = overlayFile(file);
      const matches = src.match(/canonical[^\n]{0,120}/g) ?? [];
      for (const line of matches) {
        expect(line, `${file} 的 canonical 不应包含硬编码域名：${line}`).not.toMatch(/https?:\/\//);
      }
    }
  });

  it("分页 ≥2 页自指 canonical，且与 noindex,follow 同口径", () => {
    // 站点目录分页同样从 `?page=N` 迁到 `/sites/p/{n}`（读 searchParams 会触发
    // DYNAMIC_SERVER_USAGE），第 1 页只保留裸 `/sites` 一个 canonical。
    const sitesPaged = overlayFile("src/app/sites/p/[n]/page.tsx");
    expect(sitesPaged).toContain("robots: { index: false, follow: true }");
    expect(sitesPaged).toContain("const canonical = sitesPageHref(page)");
    // 页码夹在 [2, totalPages] 之外只会是 1（→ 308 到 /sites）或超末页（→ 308 到末页），
    // 归一规则必须元信息与页面本体共用同一个函数，否则 canonical 与落地 URL 分叉。
    expect(sitesPaged).toContain("sitesNormalizedPage(requested, data.totalPages)");
    // 全站审计 2026-12-28 D-1：取数失败/截断时 totalPages 是降级值，
    // 超末页 308 必须带降级守卫，否则故障期把真实深分页永久重定向
    // 回第 1 页（旧代码无守卫，此断言在旧代码上必红）。
    expect(sitesPaged).toContain("!data.failed && !data.truncated");
    expect(sitesPaged).toContain("data.failed || data.truncated ? requested : normalized");
    const sitesShared = overlayFile("src/app/sites/sites-directory.tsx");
    expect(sitesShared).toMatch(/sitesNormalizedPage[\s\S]{0,200}Math\.min\(Math\.max\(1, requested\), totalPages\)/);
    // sitesPageHref 的第 1 页形态只能是裸 /sites，`?page=1` 是重复 URL
    expect(sitesShared).toContain("return page > 1 ? `/sites/p/${page}` : '/sites'");

    // 分类第 N 页（`/category/{slug}/p/{n}`）：canonical 自指，不是回第 1 页
    const category = overlayFile("src/app/category/[slug]/p/[n]/page.tsx");
    expect(category).toContain("const canonical = categoryHref(urlKey, n)");
    expect(category).toContain("robots: { index: false, follow: true }");
    // 少写第二个参数 = canonical 指回第 1 页，后续页会被判重复内容
    expect(category).not.toMatch(/canonical\s*=\s*categoryHref\([^,)]+\)/);
    // 第 1 页的 canonical 也必须显式写页码 1，不能省略参数留给人猜
    const first = overlayFile("src/app/category/[slug]/page.tsx");
    expect(first).toContain("const canonical = categoryHref(data.category ?? safeRef, 1)");
  });

  it("/privacy、/terms 的 og:url 经 pageShareMetadata 工厂产出（不手写 openGraph）", () => {
    for (const [file, url] of [
      ["src/app/privacy/page.tsx", "/privacy"],
      ["src/app/terms/page.tsx", "/terms"],
    ] as const) {
      const src = overlayFile(file);
      expect(src, `${file} 应经 pageShareMetadata 产出 og:url`).toMatch(
        new RegExp(`pageShareMetadata\\(\\{\\s*url: '${url}'`),
      );
      expect(src, `${file} 不应手写 openGraph 整体替换根布局字段`).not.toMatch(/openGraph\s*:/);
    }
  });

  it("首页 canonical 为 '/'（唯一允许的根路径）", () => {
    const home = overlayFile("src/app/page.tsx");
    expect(home).toContain("canonical: '/'");
  });

  it("/vm/[mode] 首页变体透传首页 canonical/og/twitter，不与首页竞争", () => {
    const vm = overlayFile("src/app/vm/[mode]/page.tsx");
    expect(vm).toContain("alternates: base.alternates");
    expect(vm).toContain("openGraph: base.openGraph");
    expect(vm).toContain("twitter: base.twitter");
  });
});
