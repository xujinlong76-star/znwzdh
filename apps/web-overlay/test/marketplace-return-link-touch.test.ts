import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 守卫：marketplace 路由簇返回链接触控命中区 ≥44px（不改视觉布局）。
 * 机制断言：返回链接 Link 块（锚点=返回链接模式串，先断言存在）必须
 * 相对定位 + ::after 隐形扩区（-inset-y ≥ 3.5 → 24px 可见高 + 2×14px ≥ 44px），
 * 可见药丸样式（px-2.5 py-1 rounded-md bg-background/60）保持不变。
 */
const SRC = join(__dirname, "..", "..", "web-overlay", "src"); // overlay = 唯一事实源

const FILES = [
  "app/marketplace/author/[key]/author-plugins-view.tsx",
  "app/marketplace/import/page.tsx",
  "app/marketplace/mine/page.tsx",
  "app/marketplace/publish/page.tsx",
  "app/marketplace/[slug]/detail-header.tsx",
] as const;

const ANCHOR = "transition-colors px-2.5 py-1 rounded-md bg-background/60";

function linkBlocks(src: string): string[] {
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const start = src.indexOf("<Link", from);
    if (start < 0) break;
    const end = src.indexOf("</Link>", start);
    if (end < 0) break;
    blocks.push(src.slice(start, end + "</Link>".length));
    from = end + 1;
  }
  return blocks;
}

describe("marketplace return-link touch targets (>=44px hit area)", () => {
  it("every marketplace file exposes the return-link anchor (href /marketplace)", () => {
    for (const f of FILES) {
      const src = readFileSync(join(SRC, f), "utf8");
      expect(src, `${f}: return-link anchor missing`).toContain(ANCHOR);
      const blocks = linkBlocks(src).filter((b) => b.includes(ANCHOR));
      expect(blocks.length, `${f}: expected >=1 return-link Link block, found ${blocks.length}`).toBeGreaterThan(0);
      for (const b of blocks) {
        expect(b, `${f}: return-link must point back to /marketplace`).toContain('href="/marketplace"');
      }
    }
  });

  it("return-link Link is a >=44px touch target without visual change", () => {
    for (const f of FILES) {
      const src = readFileSync(join(SRC, f), "utf8");
      const blocks = linkBlocks(src).filter((b) => b.includes(ANCHOR));
      expect(blocks.length, `${f}: no return-link blocks`).toBeGreaterThan(0);
      for (const b of blocks) {
        expect(b, `${f}: Link block not relative-positioned for ::after expansion`).toContain("relative");
        expect(b, `${f}: Link block lacks ::after hit-area expansion`).toContain("after:absolute");
        expect(b, `${f}: Link block hit area < 44px (after:-inset-y-3.5 missing)`).toContain("after:-inset-y-3.5");
        // 视觉布局不变：可见药丸样式保持原样
        expect(b).toContain("px-2.5 py-1 rounded-md bg-background/60");
      }
    }
  });
});
