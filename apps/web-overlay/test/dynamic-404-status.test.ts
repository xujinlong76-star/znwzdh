/**
 * A-03：公开动态详情页的真 404 / 真跳转状态码（v2：proxy 存在性闸）。
 *
 * 现网实测（2026-12-11 切片 A）：/site/不存在、/category/不存在、
 * /sites/p/0、/p/abc、分类越界页均返回 HTTP 200（notFound UI 已渲染但
 * 状态码是 200，软 404）。根因是 Cache Components（PPR）下静态壳先流式
 * 刷出 200，页面体在动态洞里抛 notFound() 已改不了状态码。
 *
 * v1 方案（页面级 connection() + instant=false）已被本地生产栈实测证伪
 * （2026-12-11 build4/build5 两轮状态码矩阵）：connection 版与
 * instant-only 版无效路径全 200——壳在页面判定前已刷出；只有 Googlebot
 * 因阻塞式元数据在「generateMetadata 抛 notFound」的页拿到 404，
 * 普通客户端仍是软 404。connection() 还会把路由打回 PPR resume 流式壳。
 *
 * v2 修复口径：真状态码由 proxy 存在性闸承担（lib/detail-gate.ts，
 * 渲染前判定：hub 确认 miss 才 404，故障/超时 fail-open 放行降级渲染，
 * 与页面 probe 的 miss/failed 纪律同口径）；页面保留 instant=false
 * 阻塞渲染（元数据与跳转正确、页面级 notFound 作 noindex 兜底），
 * 且禁止再加 connection()。判定逻辑的单元证据在 detail-gate.test.ts，
 * 状态码本身由本地生产栈状态码矩阵实测（提交信息记录）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const hit = candidates.find(
    (p) => p.replace(/\\/g, "/").endsWith("/web-overlay") && existsSync(join(p, "src", "app")),
  );
  if (!hit) throw new Error("无法定位 overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

function overlayFile(rel: string): string {
  return readFileSync(join(overlayRoot(), rel), "utf8");
}

/** 剥注释，避免注释里解释 connection() 的文字误判 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const DETAIL_PAGES = [
  "src/app/site/[id]/page.tsx",
  "src/app/category/[slug]/page.tsx",
  "src/app/category/[slug]/p/[n]/page.tsx",
  "src/app/sites/p/[n]/page.tsx",
  "src/app/collections/[slug]/page.tsx",
  "src/app/marketplace/[slug]/page.tsx",
  "src/app/marketplace/[slug]/preview/page.tsx",
  "src/app/marketplace/author/[key]/page.tsx",
  "src/app/pub/[slug]/page.tsx",
  "src/app/pub/compare/[slug]/page.tsx",
  "src/app/scenes/[id]/page.tsx",
  "src/app/tags/[slug]/page.tsx",
  "src/app/videos/v/[id]/page.tsx",
] as const;

function sliceBetween(code: string, startMarker: string, endMarker?: string): string {
  const start = code.indexOf(startMarker);
  if (start < 0) return "";
  if (!endMarker) return code.slice(start);
  const end = code.indexOf(endMarker, start + startMarker.length);
  return end < 0 ? code.slice(start) : code.slice(start, end);
}

function firstIndexOfAny(haystack: string, needles: readonly string[]): number {
  let best = -1;
  for (const n of needles) {
    const i = haystack.indexOf(n);
    if (i >= 0 && (best < 0 || i < best)) best = i;
  }
  return best;
}

describe("A-03 v2：详情页阻塞渲染（instant=false、无 connection）", () => {
  for (const rel of DETAIL_PAGES) {
    it(`${rel} 声明 instant=false 且不调用 connection()`, () => {
      const code = stripComments(overlayFile(rel));
      expect(code, `${rel} 应声明 export const instant = false`).toMatch(
        /export\s+const\s+instant\s*=\s*false\b/,
      );
      if (rel === "src/app/sites/p/[n]/page.tsx") {
        // 唯一例外（build8 实测）：本页唯一的 404 情形是页码语法非法，
        // proxy 在渲染前已拦截回真 404，流式壳冲不掉它；而预渲染 p/2
        // 会执行 loadSitesPage，'use cache' 取数抛错（A-01）在无中枢
        // 的 CI 构建期被记为预渲染失败。connection() 跳过预渲染是
        // 必要一环，归一 308 在此形态下实测可达（matrix1）。
        expect(code, `${rel} 应保留 connection() 跳过目录预渲染`).toContain("await connection()");
        return;
      }
      // connection() 会把路由打回 PPR resume 流式壳（build4 实测全 200），
      // 真状态码由 proxy 存在性闸承担，页面级禁止再引入。
      expect(code, `${rel} 不应再调用 connection()`).not.toContain("connection()");
    });

    it(`${rel} 页面级 404/跳转判定在 Suspense 之前`, () => {
      const code = stripComments(overlayFile(rel));
      const pageSlice = sliceBetween(code, "export default");
      expect(pageSlice.length, `${rel} 应有 default export`).toBeGreaterThan(0);
      const decisionAt = firstIndexOfAny(pageSlice, [
        "notFound()",
        "permanentRedirect(",
        "redirect(",
      ]);
      const suspenseAt = pageSlice.indexOf("<Suspense");
      if (decisionAt >= 0 && suspenseAt >= 0) {
        expect(
          decisionAt,
          `${rel} 404/跳转判定必须在 Suspense 洞之前`,
        ).toBeLessThan(suspenseAt);
      }
    });

    it(`${rel} generateMetadata 抛 notFound 前先完成存在性取数`, () => {
      const code = stripComments(overlayFile(rel));
      const metaSlice = sliceBetween(code, "export async function generateMetadata", "export default");
      if (!metaSlice.includes("notFound()")) return;
      const awaitAt = metaSlice.indexOf("await ");
      expect(awaitAt, `${rel} generateMetadata 应先 await 取数`).toBeGreaterThanOrEqual(0);
      expect(awaitAt).toBeLessThan(metaSlice.indexOf("notFound()"));
    });
  }

  it("作者页 layout 不再用 Suspense 包 children（流式洞会先刷 200 壳）", () => {
    const code = stripComments(overlayFile("src/app/marketplace/author/[key]/layout.tsx"));
    expect(code).not.toContain("<Suspense");
  });

  it("预览页与作者页 default export 不再返回 Suspense 洞", () => {
    for (const rel of [
      "src/app/marketplace/[slug]/preview/page.tsx",
      "src/app/marketplace/author/[key]/page.tsx",
    ]) {
      const code = stripComments(overlayFile(rel));
      const pageSlice = sliceBetween(code, "export default");
      expect(pageSlice, `${rel} default export 不应再包 Suspense`).not.toContain("<Suspense");
    }
  });
});

describe("A-03 v2：proxy 存在性闸接线", () => {
  const proxy = stripComments(overlayFile("src/proxy.ts"));

  it("matcher 覆盖全部公开详情路径", () => {
    // main 的 CSP nonce 路线把 matcher 扩成全文档宽匹配（负向排除
    // api/静态产物），详情路径由宽匹配覆盖——守卫改按行为断言：
    // 提取 matcher 正则，逐条详情路径必须命中、排除项必须不命中。
    const m = proxy.match(/matcher:\s*\[\s*'([^']+)'/);
    expect(m, "proxy 应声明 matcher").not.toBeNull();
    const re = new RegExp(`^${m![1]}$`);
    for (const path of [
      "/",
      "/admin",
      "/site/abc",
      "/category/ai-chat",
      "/sites/p/0",
      "/collections/demo",
      "/marketplace/demo",
      "/pub/demo",
      "/scenes/demo",
      "/tags/demo",
      "/videos/v/demo",
    ]) {
      expect(re.test(path), `matcher 应覆盖 ${path}`).toBe(true);
    }
    for (const path of ["/api/health", "/_next/static/chunk.js", "/favicon.ico", "/sw.js"]) {
      expect(re.test(path), `matcher 应排除 ${path}`).toBe(false);
    }
  });

  it("proxy 调用 detail-gate 且 miss 时回 404 响应", () => {
    expect(proxy).toMatch(/from\s*['"]@\/lib\/detail-gate['"]/);
    expect(proxy).toContain("gateDetailRequest(");
    expect(proxy).toMatch(/status:\s*404/);
  });

  it("命中时直接回 404 响应体（不 rewrite 到路由，防 PPR 壳/路由缓存冲状态码）", () => {
    expect(proxy).toMatch(/from\s*['"]@\/lib\/not-found-html['"]/);
    expect(proxy).toContain("notFoundHtml(");
    expect(proxy).not.toContain("not-found-page");
    const html = stripComments(overlayFile("src/lib/not-found-html.ts"));
    expect(html).toContain("noindex");
    expect(html).toContain('action="/search"');
    expect(html).toContain("RECOVERY_LINKS");
  });
});
