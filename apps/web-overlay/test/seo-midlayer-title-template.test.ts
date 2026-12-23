/**
 * 中间层 title 模板守卫（#844，每小时维护 2026-12-22 17:28）。
 *
 * 根 layout 的 title.template（'%s - 站点名'）向孙级传递时会被中间层
 * 字符串 title 截断（collections/layout 头注释有 2026-10-21 实测，
 * 合集段已改 { default, template }、auth 段刻意不定义 title）。
 * me / favorites 两段曾是裸字符串 title，admin 模板只拼
 * 「%s · 管理后台」并误以为根层还会追加站点名——三段子页标题
 * 全部拿不到品牌后缀。
 *
 * 这里守住：三段都自带含品牌后缀的 template，品牌名同源取数
 * （loadBrandName / normalizeBrandName），不硬编码、不裸字符串。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const hit = candidates.find(
    (p) => (p.replace(/\\/g, "/").includes("/web-overlay/") || p.endsWith("/web-overlay")) && existsSync(p),
  );
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

function appFile(rel: string): string {
  return readFileSync(join(overlayRoot(), "src", "app", ...rel.split("/")), "utf8");
}

describe("中间层 title 模板自带品牌后缀", () => {
  it("me 段用 { default, template } 且品牌经 loadBrandName 取数", () => {
    const src = appFile("me/layout.tsx");
    expect(src).toContain("loadBrandName()");
    expect(src).toContain("title: { default: '用户中心', template: '%s - ' + brand }");
    expect(src).not.toMatch(/^\s*title:\s*'用户中心',\s*$/m);
  });

  it("favorites 段模板补区名与品牌后缀", () => {
    const src = appFile("favorites/layout.tsx");
    expect(src).toContain("loadBrandName()");
    expect(src).toContain(
      "title: { default: '我的收藏', template: '%s · 我的收藏 - ' + brand }",
    );
    expect(src).not.toMatch(/^\s*title:\s*'我的收藏',\s*$/m);
  });

  it("admin 段模板自带品牌后缀且经 normalizeBrandName 收敛", () => {
    const src = appFile("admin/layout.tsx");
    expect(src).toContain(
      "template: '%s · 管理后台 - ' + normalizeBrandName(settings.basic.title)",
    );
    expect(src).not.toContain("template: '%s · 管理后台',");
  });
});
