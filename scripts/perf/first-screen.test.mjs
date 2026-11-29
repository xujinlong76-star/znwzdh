/**
 * 首屏探针孤儿组口径回归测试。
 *
 * 背景（2026-11-27 全面体检）：first-screen.mjs 的 orphanGroups 曾把所有
 * [data-nav-grid] 网格都纳入「卡片数必须是列数整倍数」的断言，而组件侧
 * （navigation-category-section.tsx:149-152 主聊裁决）已明确：完整展开组
 * （data-grid-expanded）末行不满是自然收尾，只有收起/限量 teaser 网格
 * （data-grid-folded）才受孤儿行约束。探针与 e2e 同源断言
 * （e2e/category-block-a11y.spec.ts:49-70）因此漂移，把两个展开组误判成
 * 孤儿，CI 常驻假红。本测试锁死修复后的口径，防止再次漂移。
 *
 * 纯函数测试，不启动浏览器、不打真实站点。
 */
import { describe, expect, it } from "vitest";
import { countOrphanGroups } from "./first-screen.mjs";

describe("countOrphanGroups — 与 e2e category-block-a11y 同源口径", () => {
  it("完整展开组（data-grid-expanded）即便卡片数不是列数整倍数也不算孤儿", () => {
    // 复刻 2026-11-27 基线的真实假红场景：1440x900 下 4 列，
    // 两个网格分别 28 卡（整除）与 18 卡（18%4=2），均 expanded。
    const grids = [
      { folded: false, cardCount: 28 },
      { folded: false, cardCount: 18 },
    ];
    expect(countOrphanGroups(grids, 4)).toBe(0);
  });

  it("收起组（folded）达到预览上限且有余数时算孤儿", () => {
    // cols=4 → 预览上限 8；10 卡 = 8+2 孤儿行。
    expect(countOrphanGroups([{ folded: true, cardCount: 10 }], 4)).toBe(1);
  });

  it("收起组未达到预览上限（少于 2×cols）时自然收尾不算孤儿", () => {
    // cols=4 → 预览上限 8；6 卡 < 8，属自然收尾。
    expect(countOrphanGroups([{ folded: true, cardCount: 6 }], 4)).toBe(0);
  });

  it("收起组恰好整除时不算孤儿", () => {
    expect(countOrphanGroups([{ folded: true, cardCount: 12 }], 4)).toBe(0);
  });

  it("混合网格只对 folded 且超限的组计数", () => {
    const grids = [
      { folded: false, cardCount: 18 }, // expanded，豁免
      { folded: true, cardCount: 10 }, // folded 且超限有余数 → 1
      { folded: true, cardCount: 6 }, // folded 但不足上限 → 0
      { folded: true, cardCount: 8 }, // folded 整除 → 0
    ];
    expect(countOrphanGroups(grids, 4)).toBe(1);
  });

  it("列数未落地（cols=0）时返回 0，不在中间态误判", () => {
    expect(countOrphanGroups([{ folded: true, cardCount: 100 }], 0)).toBe(0);
  });

  it("空网格列表返回 0", () => {
    expect(countOrphanGroups([], 4)).toBe(0);
  });
});
