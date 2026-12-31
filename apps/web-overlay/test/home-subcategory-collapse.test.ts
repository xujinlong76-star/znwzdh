import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * 子分类默认折叠（2026-11-25 首屏优化，用户拍板）。
 *
 * 「AI 工具」17 个子分类 96 卡在「全部」视图下整组平铺，单区块 4,645px。
 * 改为：子类数 > 8 的分类默认选中第一个非空子类（既有 tablist 机制，零新 UI），
 * 其余子类收在切换条里。实测 AI 工具区块 4645→1179px，首页 DOM 15696→4409。
 */
const src = readFileSync(resolve(__dirname, "../src/components/navigation-category-section.tsx"), "utf8");
const shared = readFileSync(resolve(__dirname, "../src/lib/modular/category-index.ts"), "utf8");

describe("首页：子分类较多的分类默认只展开第一个子类", () => {
  it("阈值常量与 helper 存在，且判定只依赖 props（水合安全）", () => {
    // 首屏裁剪也要选择同一组，判定移到服务端与组件共用的纯函数。
    expect(src).toContain("import { defaultSubCatIdFor } from '@/lib/modular/category-index'");
    expect(shared).toContain("const MANY_SUBCATEGORIES_THRESHOLD = 8");
    expect(shared).toContain("function defaultSubCatIdFor(");
    const body = shared.slice(shared.indexOf("function defaultSubCatIdFor("), shared.indexOf("function defaultSubCatIdFor(") + 700);
    // 不读 mount / window / localStorage：服务端与客户端首帧结论必须一致
    expect(body).not.toMatch(/window\.|localStorage|mounted|useEffect/);
  });

  it("selectedSubCatId 初值走 defaultSubCatIdFor，且显式 initialSelectedSubCatId 优先", () => {
    // 并行重构把 helper 结果缓存为 defaultSubCatId，避免渲染与 effect 各算一次。
    expect(src).toContain("const defaultSubCatId = defaultSubCatIdFor(category)");
    expect(src).toContain("initialSelectedSubCatId ?? defaultSubCatId");
    // 只在分类或显式直达目标变化时重置，普通父级重渲染不应把用户选择覆盖回默认子类。
    expect(src).toMatch(
      /if \(prevCatIdRef\.current !== category\.id \|\| prevInitialSubRef\.current !== initialSelectedSubCatId\) \{\s*prevCatIdRef\.current = category\.id\s*prevInitialSubRef\.current = initialSelectedSubCatId\s*setSelectedSubCatId\(initialSelectedSubCatId \?\? defaultSubCatId\)/,
    );
    expect(src).toContain("[category.id, initialSelectedSubCatId, defaultSubCatId]");
  });
});
