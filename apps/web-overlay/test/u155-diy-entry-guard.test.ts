/**
 * U-155 方案 A：工具栏 DIY 按钮文字标签化（2026-11-19；2026-11-28 双态化同步）。
 *
 * 锁四件事（源码级守卫，风格照抄 touch-target-baseline.test.ts）：
 *   1. DIY 入口是图标 + 可见文字标签：常态「DIY 排版」、编辑态「退出 DIY」，
 *      全宽度可见——桌面与 390px 首屏都能认出 DIY 入口；<390px 手机不再零入口；
 *   2. 360px 不溢出：行内 7 个 44px 按钮（今日 / 探索 / 热榜 / 字号 / 外观 /
 *      DIY 排版 / 菜单），7×44px + 6×2px 间隙 = 320px ≤ 360−24px 可用宽；
 *   3. 双态开关语义：aria-pressed 反映编辑态；点击优先走 onToggleDiyLayout
 *      （进入/退出自由画布编辑态），无该回调时回退 onOpenAppearanceGuide；
 *      两条路径都保持「先上报后打开」；
 *   4. 可访问名含可见文字（WCAG 2.5.3 label-in-name），常态与编辑态都要成立。
 *      已知缺陷（2026-11-28，前端待修，本测试不放宽）：编辑态可见文字「退出 DIY」
 *      不在可访问名「DIY 排版：退出自由排版编辑模式」内；常态已修好
 *      （「DIY 排版：进入自由排版工坊」含「DIY 排版」）。
 *
 * 2026-11-28 源码把按钮从「打开外观小窗」改成「一键进入/退出 DIY 编辑态」双态开关，
 * 原断言锚的旧可访问名（「外观排版 / 新手向导」小窗那一版）已不存在，改为锚
 * data-testid="diy-toggle-btn"——语义锚点，不再依赖会随文案变化的字面量。
 *
 * 宽度账的根因（2026-11-19 02:22 轮注释）：<md 时按钮行 8×44px + 间隙
 * = 366px > 360−24px 可用宽，菜单按钮会被挤出 18px。本轮不靠隐藏
 * 外观按钮解溢出，改把桌面向的小组件盒（钉到桌面角落，小屏低频）
 * <390px 收进探索菜单（菜单条目保留入口，不丢功能）。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

/** DIY 双态开关的两处表达式：都是 isEditingLayout ? 编辑态 : 常态 */
const A11Y_DUAL_RE = /aria-label=\{isEditingLayout \? '([^']+)' : '([^']+)'\}/;
const TEXT_DUAL_RE = /\{isEditingLayout \? '([^']+)' : '([^']+)'\}\s*<\/span>/;

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find(
    (p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p),
  );
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

/** 按 aria-label 定位某按钮的 <Button …>…</Button> 块 */
function buttonBlock(src: string, ariaLabel: string): string {
  const labelIdx = src.indexOf(`aria-label="${ariaLabel}"`);
  expect(labelIdx, `应有 aria-label="${ariaLabel}" 的按钮`).toBeGreaterThan(-1);
  const start = src.lastIndexOf("<Button", labelIdx);
  const end = src.indexOf("</Button>", labelIdx);
  expect(start, "应能定位按钮起始").toBeGreaterThan(-1);
  expect(end, "应能定位按钮结束").toBeGreaterThan(-1);
  return src.slice(start, end);
}

/** 按 data-testid 定位 DIY 双态开关的 <Button …>…</Button> 块（不依赖会变的字面量） */
function diyButtonBlock(src: string): string {
  const idx = src.indexOf('data-testid="diy-toggle-btn"');
  expect(idx, '顶栏应有 data-testid="diy-toggle-btn" 的 DIY 开关').toBeGreaterThan(-1);
  const start = src.lastIndexOf("<Button", idx);
  const end = src.indexOf("</Button>", idx);
  expect(start, "应能定位按钮起始").toBeGreaterThan(-1);
  expect(end, "应能定位按钮结束").toBeGreaterThan(-1);
  return src.slice(start, end);
}

describe("U-155：外观按钮是图标 + 可见文字「DIY 排版」", () => {
  it("按钮含可见文字标签「DIY 排版」/「退出 DIY」，全宽度可见（无 <390px 隐藏）", () => {
    const src = overlayFile("src/components/navigation-toolbar.tsx");
    const block = diyButtonBlock(src);
    const text = block.match(TEXT_DUAL_RE);
    expect(text, "按钮应把可见文字写成 isEditingLayout 双态表达式").toBeTruthy();
    expect(text![2], "常态可见文字应为「DIY 排版」").toBe("DIY 排版");
    expect(text![1], "编辑态可见文字应为「退出 DIY」").toBe("退出 DIY");
    expect(block, "按钮仍应是 h-11 w-12（44×48px 触摸目标，#641 加宽防「DIY 排版」挤压）").toContain("h-11 w-12");
    expect(block, '按钮不应再用 size="icon"（已是文字按钮，见「今日」按钮先例）').not.toContain('size="icon"');
    expect(block, "按钮不应再有 <390px 隐藏（min-[390px]:inline-flex）").not.toContain("min-[390px]:inline-flex");
    expect(block, "按钮不应再有 hidden").not.toContain("hidden");
    expect(block, "按钮 title 双态都应含 DIY").toMatch(
      /title=\{isEditingLayout \? '[^']*DIY[^']*' : '[^']*DIY[^']*'\}/,
    );
    expect(block, "双态开关应有 aria-pressed 反映编辑态").toContain("aria-pressed={isEditingLayout}");
  });

  it("<sm 用「今日」按钮同款上下叠排，仍占 48px 宽；≥sm 横排", () => {
    const src = overlayFile("src/components/navigation-toolbar.tsx");
    const block = diyButtonBlock(src);
    expect(block).toContain("flex-col");
    expect(block).toContain("sm:flex-row");
    expect(block).toContain("sm:w-auto");
    expect(block).toContain("sm:px-2.5");
  });

  it("点击路径：优先进入 DIY 编辑态，回退外观向导；两者都先上报后打开", () => {
    const src = overlayFile("src/components/navigation-toolbar.tsx");
    const block = diyButtonBlock(src);
    // 主路径：onToggleDiyLayout 进入/退出自由画布编辑态（U-155 双态开关）
    expect(block, "应优先调 onToggleDiyLayout（进入/退出编辑态）").toContain("onToggleDiyLayout()");
    expect(
      block.indexOf("trackDiyEvent('diy_open_click')"),
      "先上报后打开：diy_open_click 应在 onToggleDiyLayout() 之前",
    ).toBeLessThan(block.indexOf("onToggleDiyLayout()"));
    // 回退路径：无编辑态回调时仍走外观向导小窗（默认 appearance 页签）
    expect(block, "无编辑态回调时应回退 onOpenAppearanceGuide（外观向导小窗）").toContain(
      "onOpenAppearanceGuide()",
    );
    expect(
      block.indexOf("trackDiyEvent('diy_appearance_click')"),
      "先上报后打开：diy_appearance_click 应在 onOpenAppearanceGuide() 之前",
    ).toBeLessThan(block.indexOf("onOpenAppearanceGuide()"));
  });

  it("常态可访问名含可见文字「DIY 排版」（WCAG 2.5.3 label-in-name）", () => {
    const src = overlayFile("src/components/navigation-toolbar.tsx");
    const block = diyButtonBlock(src);
    const a11y = block.match(A11Y_DUAL_RE);
    const text = block.match(TEXT_DUAL_RE);
    expect(a11y, "按钮应把可访问名写成 isEditingLayout 双态表达式").toBeTruthy();
    expect(text, "按钮应把可见文字写成 isEditingLayout 双态表达式").toBeTruthy();
    // WCAG 2.5.3：语音控制等按可见文字命中控件时，可访问名必须包含该可见文字
    expect(
      a11y![2],
      `常态可访问名「${a11y![2]}」应含可见文字「${text![2]}」`,
    ).toContain(text![2]);
  });

  it("编辑态可访问名含可见文字「退出 DIY」（WCAG 2.5.3 label-in-name）", () => {
    const src = overlayFile("src/components/navigation-toolbar.tsx");
    const block = diyButtonBlock(src);
    const a11y = block.match(A11Y_DUAL_RE);
    const text = block.match(TEXT_DUAL_RE);
    expect(a11y, "按钮应把可访问名写成 isEditingLayout 双态表达式").toBeTruthy();
    expect(text, "按钮应把可见文字写成 isEditingLayout 双态表达式").toBeTruthy();
    expect(
      a11y![1],
      `编辑态可访问名「${a11y![1]}」应含可见文字「${text![1]}」`,
    ).toContain(text![1]);
  });
});

describe("U-155：360px/390px 融合宽度账（小组件盒并入今日效率中心，外观收进聚合浮层）", () => {
  it("360px/390px 行内 6 个 44px + DIY 48px 按钮：6×44 + 48 + 6×2 间隙 = 324 ≤ 336 可用宽", () => {
    const src = overlayFile("src/components/navigation-toolbar.tsx");
    for (const marker of [
      'aria-label="打开今日中心小窗"',
      'aria-label="探索矩阵与导航工具箱"',
      'aria-label="热榜"',
      'aria-label="多选模式"',
      "<FontSizeToggle",
      "<LazyAppearanceQuickPopover",
      'data-testid="diy-toggle-btn"',
      'aria-label="打开菜单"',
    ]) {
      expect(src, `顶栏应有 ${marker}`).toContain(marker);
    }
    // C-W7-5：多选按钮 <640px 隐藏（hidden sm:inline-flex），入口在探索菜单内
    const multi = buttonBlock(src, "多选模式");
    expect(multi, "多选按钮 <640px 应隐藏").toContain("hidden");
    expect(multi, "多选按钮 ≥640px 应恢复显示").toContain("sm:inline-flex");
    // 2026-11-24 效率三合一：小组件盒已并入今日中心小窗 + 探索 2 列菜单，顶栏不再单占一格
    expect(src).not.toContain('aria-label="打开桌面小组件盒"');
    // 移动端（<sm）行内 7 个 44px 控件，gap-0.5 = 2px（见 navigation-toolbar L325-327 注释）
    expect(6 * 44 + 48 + 6 * 2).toBe(324);
    expect(324).toBeLessThanOrEqual(360 - 24);
  });

  it("桌面小组件盒仍保留在探索菜单内（受 onOpenWidgetBox 守卫）及今日效率中心 Tab 内", () => {
    const src = overlayFile("src/components/navigation-toolbar.tsx");
    const spanIdx = src.indexOf(">桌面小组件盒<");
    expect(spanIdx, "探索菜单里应有「桌面小组件盒」条目").toBeGreaterThan(-1);
    const itemStart = src.lastIndexOf("<DropdownMenuItem", spanIdx);
    const item = src.slice(itemStart, spanIdx + 20);
    expect(item, "菜单条目应调 onOpenWidgetBox").toContain("onOpenWidgetBox()");
    expect(src.split("{onOpenWidgetBox ? (").length - 1).toBe(1);
    const todayDlg = overlayFile("src/components/home-windows/today-center-dialog.tsx");
    expect(todayDlg).toContain("桌面微件");
    expect(todayDlg).toContain("极客工具");
  });
});
