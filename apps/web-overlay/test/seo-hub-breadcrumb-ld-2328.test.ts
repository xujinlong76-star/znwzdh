import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 枢纽页降级 noindex 态 BreadcrumbList 门控守卫（2026-12-24 每小时维护）。
 *
 * /tags、/collections、/category 均为条件收录：取不到/为空/无达标分组时
 * generateMetadata 下发 noindex,follow。breadcrumbs.tsx 既定口径是 noindex
 * 页传 jsonLd={false}——结构化数据不给不进索引的空壳背书；此前三页静态壳
 * 无条件挂 <Breadcrumbs>，降级态仍输出 BreadcrumbList，与同族已修面
 * （brief/hot、marketplace/categories、collections/[slug]）口径不一致。
 *
 * 锁的不变量：三页 Breadcrumbs 的 jsonLd 判定与各自 metadata 的 noindex
 * 判定同源（同一数据、同一非空条件），可见面包屑不删。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** 与 hub-breadcrumbs.test.ts 同款双候选解析：overlay 原位跑与镜像跑都能命中 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

describe("枢纽页降级态 BreadcrumbList 门控", () => {
  it("/tags：jsonLd 跟随 payload 非空（与 metadata noindex 同判定）", () => {
    const src = overlayFile("src/app/tags/page.tsx");
    expect(src).toContain("!payload || payload.tags.length === 0");
    expect(src).toContain("jsonLd={Boolean(payload && payload.tags.length > 0)}");
    // 可见面包屑保留
    expect(src).toContain("label: '标签云', path: '/tags'");
  });

  it("/collections：jsonLd 跟随 cols 非空（与 metadata noindex 同判定）", () => {
    const src = overlayFile("src/app/collections/page.tsx");
    expect(src).toContain("!cols || cols.length === 0");
    expect(src).toContain("jsonLd={Boolean(cols && cols.length > 0)}");
    expect(src).toContain("label: '合集', path: '/collections'");
  });

  it("/category：jsonLd 跟随 groups 非空（与 metadata hasGroups 同判定）", () => {
    const src = overlayFile("src/app/category/page.tsx");
    expect(src).toContain("!hasGroups ? { robots: { index: false, follow: true } }");
    expect(src).toContain("jsonLd={groups.length > 0}");
    expect(src).toContain("label: '分类总览', path: '/category'");
  });
});
