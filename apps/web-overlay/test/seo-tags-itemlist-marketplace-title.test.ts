import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * SEO 守卫（2026-12-18 fixall 01:17 周期，Issue #844）：
 *
 * 1. /tags/[slug] 可索引标签页（存活站点 ≥3，进 sitemap）必须输出
 *    ItemList JSON-LD，与 collections/[slug]、scenes/[id] 同形；
 *    门控三件套缺一不可：origin（configuredSiteOrigin，headers()
 *    会让动态段详情页 500）、indexable（薄标签 noindex 页不输出）、
 *    sites.length > 0（降级 res===null 时 indexable=true 但清单为空，
 *    空 ItemList 是假结构化数据）。
 * 2. marketplace/layout.tsx 的 title 必须是 { default, template }：
 *    裸字符串 title 会截断根 layout 的 title.template，列表页、
 *    [slug]、author/[key] 全部拿不到品牌后缀（collections/layout.tsx
 *    注释实测记「/marketplace 同病」）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

describe("/tags/[slug]：ItemList JSON-LD 门控", () => {
  const src = overlayFile("src/app/tags/[slug]/page.tsx");

  it("服务端输出 ItemList（爬虫首轮可见）", () => {
    expect(src).toContain("itemListLd(");
    expect(src).toContain("<JsonLd");
  });

  it("origin 走 tryConfiguredSiteOrigin，不用 headers 型 siteOrigin", () => {
    expect(src).toContain("tryConfiguredSiteOrigin()");
    expect(src).not.toMatch(/\bsiteOrigin\(\)/);
  });

  it("三重门控：origin && indexable && sites 非空", () => {
    expect(src).toMatch(/origin\s*&&\s*indexable\s*&&\s*sites\.length\s*>\s*0/);
  });
});

describe("marketplace/layout：标题模板不截断品牌后缀", () => {
  const src = overlayFile("src/app/marketplace/layout.tsx");

  it("title 为 { default, template }，不是裸字符串", () => {
    expect(src).toMatch(/title:\s*\{\s*default:/);
    expect(src).toMatch(/template:\s*'%s - '/);
    expect(src).not.toMatch(/^\s*title,\s*$/m);
  });

  it("站点名同源取 site.json，不硬编码品牌进 template", () => {
    expect(src).toContain("src/navsphere/content/site.json");
    expect(src).not.toMatch(/template:\s*'%s - [^']+'/);
  });
});
