/**
 * 首屏展板退役守卫（U-440）。
 *
 * HomeHeroDeck 组件已删除、首页零挂载；本守卫改守「不复活」：组件文件
 * 不得回来、navigation-content 不得挂载、globals.css 不得留
 * mod:hero-deck 的 data-pruned 选择器残留；同时小窗（WidgetBoxDialog /
 * PinnedCornerWidgets）仍须 ssr: false 按需懒加载，零首屏水合跳动。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replaceAll(String.fromCharCode(92), "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

describe("首屏展板已退役不复活 + 小窗按需懒加载，零首屏水合跳动", () => {
  it("HomeHeroDeck 不复活：组件文件不存在、零挂载、globals 无 mod:hero-deck 选择器残留", () => {
    const componentCandidates = [
      resolve(HERE, "..", "src/components/home-hero-deck.tsx"),
      resolve(HERE, "..", "..", "web-overlay", "src/components/home-hero-deck.tsx"),
    ];
    expect(componentCandidates.some((p) => existsSync(p))).toBe(false);
    const src = overlaySource("src/components/navigation-content.tsx");
    expect(src).not.toContain("<HomeHeroDeck");
    expect(src).not.toContain('data-feature-id="mod:hero-deck"');
    const globals = overlaySource("src/styles/globals.css");
    expect(globals).not.toContain('[data-feature-id="mod:hero-deck"]');
  });

  it("WidgetBoxDialog 与 PinnedCornerWidgets 均为 ssr: false 按需懒加载", () => {
    // #487（a508c5dd）：dynamic() 定义抽到 navigation-content-lazy.tsx，
    // 懒加载行为本身未变；定义锚点改读 lazy 桶。
    const lazy = overlaySource("src/components/navigation-content-lazy.tsx");
    for (const sym of ["const WidgetBoxDialog = dynamic(", "const PinnedCornerWidgets = dynamic("]) {
      const start = lazy.indexOf(sym);
      expect(start, `缺少 ${sym}`).toBeGreaterThan(-1);
      const block = lazy.slice(start, lazy.indexOf("\n)", start) + 2);
      expect(block).toContain("ssr: false");
    }
  });

  it("桌面角落浮窗仅在用户主动固定后按需挂载（避免零缓存首屏堆叠与 CLS）", () => {
    const src = overlaySource("src/components/navigation-content.tsx");
    expect(src).toContain("pinnedMounted && pinnedCornerWidgets.length > 0");
    expect(src).toContain("<PinnedCornerWidgets />");
  });
});
