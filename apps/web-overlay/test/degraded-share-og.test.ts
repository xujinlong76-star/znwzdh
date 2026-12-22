import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 降级分支分享卡守卫（fixall 2026-12-22 12:17，#844）。
 *
 * 根布局 openGraph 无 url/title：generateMetadata 的降级/兜底分支若不走
 * pageShareMetadata 工厂，分享出去 og:url 缺失、卡片标题退回站点级。
 * /brief、/scenes、/scenes/[id]、/pub/compare/[slug] 四页正常分支已接入，
 * 降级分支此前漏网（pub/compare 注释明说「降级态分支不在本切片范围」）。
 * 本守卫钉住四页降级分支的工厂调用，防止回退。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const OVERLAY = resolve(HERE, "..");

function overlayFile(rel: string): string {
  const p = resolve(OVERLAY, rel);
  if (!existsSync(p)) throw new Error("找不到 overlay 文件：" + p);
  return readFileSync(p, "utf8");
}

const CASES: Array<{ file: string; fallbackSnippet: string }> = [
  {
    file: "src/app/brief/page.tsx",
    fallbackSnippet: "url: '/brief',\n        title: '每日简报',",
  },
  {
    file: "src/app/scenes/page.tsx",
    fallbackSnippet: "url: CANONICAL,\n        title: INDEX_TITLE,",
  },
  {
    file: "src/app/scenes/[id]/page.tsx",
    fallbackSnippet: "pageShareMetadata({ url: canonical, title, description })",
  },
  {
    file: "src/app/pub/compare/[slug]/page.tsx",
    fallbackSnippet: "url: canonical,\n        title: '对照表分享',",
  },
];

describe("降级分支分享卡（og:url 不漏网）", () => {
  it.each(CASES)("$file 降级与正常分支都走 pageShareMetadata", ({ file, fallbackSnippet }) => {
    const src = overlayFile(file);
    const calls = src.match(/pageShareMetadata\(\{/g) ?? [];
    expect(calls.length, file + " 应有降级+正常两次工厂调用").toBeGreaterThanOrEqual(2);
    expect(src, file + " 降级分支工厂调用缺失").toContain(fallbackSnippet);
    expect(src, file + " 仍有裸 openGraph 字面量").not.toMatch(/^\s*openGraph:\s*\{/m);
  });
});
