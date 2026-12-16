import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 「返回首页」返回链接触控守卫：px-2.5 py-1 ≈ 24px 命中区，
// 须以 relative + ::after -inset 扩至 ≥44px，且不改可见样式。
// 注意：先剥离注释再提取 Link 块——注释里出现 <Link> 字样会污染块提取。
const SRC = join(__dirname, "..", "..", "web-overlay", "src");
const FILES = [
  "app/offline/page.tsx",
  "app/submit/page.tsx",
  "components/collection-board.tsx",
  "components/tag-cloud.tsx",
] as const;

function overlayFile(rel: string): string {
  return readFileSync(join(SRC, rel), "utf8");
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])(?:\/\/[^\n]*)/g, "$1");
}

function linkBlocks(src: string): string[] {
  const clean = stripComments(src);
  const blocks: string[] = [];
  const re = /<Link\b[\s\S]*?<\/Link>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) blocks.push(m[0]);
  return blocks;
}

describe("返回首页链接触控 ≥44px（::after -inset 扩热区）", () => {
  for (const rel of FILES) {
    it(`${rel}：返回链接具备 44px 粗指针热区`, () => {
      const src = overlayFile(rel);
      // 锚点先断言存在（防 -1 静默空串）
      expect(src, `${rel} 应含返回链接样式锚点`).toContain(
        "text-muted-foreground hover:text-foreground transition-colors px-2.5 py-1 rounded-md bg-background/60",
      );
      const blocks = linkBlocks(src).filter((b) =>
        b.includes("text-muted-foreground hover:text-foreground transition-colors px-2.5 py-1 rounded-md bg-background/60"),
      );
      expect(blocks.length, `${rel} 应至少 1 个返回 Link 块`).toBeGreaterThan(0);
      for (const block of blocks) {
        expect(block, `${rel} 返回链接应为 relative 定位`).toContain("relative");
        expect(block, `${rel} 返回链接应有 after:absolute`).toContain("after:absolute");
        expect(block, `${rel} 返回链接应有 after:-inset-y-3.5（命中区扩至 ≥44px）`).toContain("after:-inset-y-3.5");
        // 可见药丸样式不得被削弱
        expect(block).toContain("px-2.5 py-1 rounded-md bg-background/60");
      }
    });
  }
});
