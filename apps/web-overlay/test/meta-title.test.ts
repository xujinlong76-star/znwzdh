/**
 * 动态 <title> 长度收口（SEO title 漏网核查，2026-12-22 每小时维护）。
 *
 * 背景：description 有 SITE_DESCRIPTION_MAX=160，title 一直无上限。
 * 静态标题由 route-titles 守卫覆盖且都很短；动态标题拼运行时数据
 * （DB 站名、120 字符域名参数、用户自填合集/公开页/插件/视频标题），
 * 超长会原样进 <title> 与分享卡。这里守住两件事：
 *   1. clampMetaTitle 本身：上限、空白压缩、空输入不编造；
 *   2. 已知动态 title 路由都接了 clampMetaTitle（清单式，新增动态
 *      title 路由时把文件加进 DYNAMIC_TITLE_ROUTES）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { clampMetaTitle, META_TITLE_MAX } from "../src/lib/seo/meta-title";
import { categoryMetaTitle } from "../src/lib/seo/site-description";
import { sceneMetaTitle } from "../src/lib/seo/scene-meta";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const hit = candidates.find((p) => existsSync(join(p, "src", "app")));
  if (!hit) throw new Error("无法定位 web-overlay 根目录");
  return hit;
}

const ROOT = overlayRoot();

/** title 由运行时数据拼成的路由（相对 src/app）；静态字面量路由不在此列 */
const DYNAMIC_TITLE_ROUTES = [
  "site/[id]/page.tsx",
  "similar/[domain]/page.tsx",
  "similar/page.tsx",
  "collections/[slug]/page.tsx",
  "pub/[slug]/page.tsx",
  "pub/compare/[slug]/page.tsx",
  "marketplace/[slug]/page.tsx",
  "marketplace/author/[key]/page.tsx",
  "marketplace/page.tsx",
  "tags/[slug]/page.tsx",
  "videos/v/[id]/page.tsx",
  "videos/player/page.tsx",
];

describe("clampMetaTitle", () => {
  it("正常长度原样返回（种子站名最长 30 字符，不误伤）", () => {
    expect(clampMetaTitle("Cursor · AI 编程助手")).toBe("Cursor · AI 编程助手");
    expect(clampMetaTitle("Writecream AI Content Detector · AI 工具")).toBe(
      "Writecream AI Content Detector · AI 工具",
    );
  });

  it("超上限截断到 META_TITLE_MAX 并以省略号收尾", () => {
    const out = clampMetaTitle("站".repeat(200));
    expect(out.length).toBe(META_TITLE_MAX);
    expect(out.endsWith("…")).toBe(true);
  });

  it("恰好等于上限不截断", () => {
    const exact = "a".repeat(META_TITLE_MAX);
    expect(clampMetaTitle(exact)).toBe(exact);
  });

  it("压缩空白与换行（用户自填标题不撑多行）", () => {
    expect(clampMetaTitle("  我的\n\n合集\t 标题  ")).toBe("我的 合集 标题");
  });

  it("空输入返回空串，不编造标题", () => {
    expect(clampMetaTitle("")).toBe("");
    expect(clampMetaTitle(null)).toBe("");
    expect(clampMetaTitle(undefined)).toBe("");
    expect(clampMetaTitle("   ")).toBe("");
  });

  it("分类/场景 title 合成同样收口", () => {
    expect(categoryMetaTitle("类".repeat(100), 123, 2026).length).toBeLessThanOrEqual(META_TITLE_MAX);
    expect(sceneMetaTitle("景".repeat(100)).length).toBeLessThanOrEqual(META_TITLE_MAX);
    expect(categoryMetaTitle("AI 编程", 123, 2026)).toBe("123 个AI 编程网站大全（2026年最新）");
  });
});

describe("裸传用户标题的路由空降级兜底", () => {
  // clampMetaTitle 空/纯空白返回空串、兜底归调用方。其余动态路由都拼
  // 固定后缀（「· 插件市场」等）不会为空；只有合集/pub 裸传用户自填
  // 标题，空标题时 og:title 被 pageShareMetadata 工厂省略。锁住两页
  // 必须先算带兜底的 title 变量，页面/share/imageAlt 共用，不许裸用。
  const RAW_TITLE_ROUTES: Array<[string, string]> = [
    ["collections/[slug]/page.tsx", "合集详情"],
    ["pub/[slug]/page.tsx", "公开导航页"],
  ];
  it("两页 title 变量带通用题兜底且不再裸传 clamp 结果", () => {
    for (const [rel, fallback] of RAW_TITLE_ROUTES) {
      const src = readFileSync(join(ROOT, "src", "app", ...rel.split("/")), "utf8");
      expect(src, rel).toContain(`|| '${fallback}'`);
      expect(src, rel).not.toMatch(/title: clampMetaTitle\((col|page)\.title\)/);
      expect(src, rel).not.toMatch(/imageAlt: `\$\{(col|page)\.title\}/);
    }
  });
});

describe("动态 title 路由接线", () => {
  it("清单内路由都存在且调用 clampMetaTitle", () => {
    expect(DYNAMIC_TITLE_ROUTES.length).toBeGreaterThanOrEqual(12);
    const missing = DYNAMIC_TITLE_ROUTES.filter((rel) => {
      const full = join(ROOT, "src", "app", ...rel.split("/"));
      return !existsSync(full) || !readFileSync(full, "utf8").includes("clampMetaTitle(");
    });
    expect(missing).toEqual([]);
  });
});
