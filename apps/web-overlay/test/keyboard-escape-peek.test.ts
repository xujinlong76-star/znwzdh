/**
 * 速览弹窗 Escape 关闭回归（2026-12-01 11:22 轮 W2）。
 *
 * 缺陷：tap/Space 打开速览弹窗后立刻按 Escape，弹窗关不掉（E2E flake）。
 * 根因两条，同在 lib/keyboard-guards.ts 的判定里收敛（见该文件注释）：
 *   H1. useOverlayBehavior 的 document 捕获监听无条件吃掉 Escape，Radix
 *       DismissableLayer（同样捕获监听、后注册）永远收不到；
 *   H2. Radix 的 Escape 监听需两轮 passive effect 才挂上，弹窗刚可见、
 *       监听未挂上的窗口里按 Escape，键直接丢了。
 *
 * 本文件锁住判定本身（纯函数，可单测）与两处接线；真机行为由
 * e2e/site-peek-escape.spec.ts 覆盖。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  collectOtherDialogRoots,
  resolvePeekReturnTarget,
  shouldDialogHandleEscape,
} from "../src/lib/keyboard-guards";

/** 从测试文件向上找 overlay 事实源（与 peek-action-parity.test.ts 同款定位） */
function overlaySource(rel: string): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [resolve(here, "..", rel), resolve(here, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

/** 替身根节点：只认一个目标节点（够测 contains 判定，不用 DOM） */
function stubRoot(owned: object) {
  return {
    contains(node: object | null) {
      return node === owned;
    },
  };
}

/** 替身节点：nodeType=1 才是 DOM 节点，否则判定会按「非节点」认领 */
function stubNode(id: string) {
  return { id, nodeType: 1 };
}

describe("shouldDialogHandleEscape：顶层对话框的 Escape 认领", () => {
  const ownNode = stubNode("own");
  const otherNode = stubNode("other");
  const freeNode = stubNode("free");
  const ownRoot = stubRoot(ownNode);
  const otherRoot = stubRoot(otherNode);

  it("按键落在自己层内：认领", () => {
    expect(shouldDialogHandleEscape(ownNode as unknown as EventTarget, ownRoot, [otherRoot])).toBe(true);
  });

  it("按键落在别的已打开对话框里：不认领，让对方先关（H1）", () => {
    expect(shouldDialogHandleEscape(otherNode as unknown as EventTarget, ownRoot, [otherRoot])).toBe(false);
  });

  it("按键落在任何对话框之外（触发卡片/body）：认领（H2 窗口）", () => {
    expect(shouldDialogHandleEscape(freeNode as unknown as EventTarget, ownRoot, [otherRoot])).toBe(true);
    expect(shouldDialogHandleEscape(freeNode as unknown as EventTarget, ownRoot, [])).toBe(true);
  });

  it("target 不是节点（document 等）：认领，不抛错", () => {
    expect(shouldDialogHandleEscape(null, ownRoot, [otherRoot])).toBe(true);
    expect(shouldDialogHandleEscape({} as unknown as EventTarget, ownRoot, [otherRoot])).toBe(true);
  });

  it("自己未挂载：不认领", () => {
    expect(shouldDialogHandleEscape(ownNode as unknown as EventTarget, null, [otherRoot])).toBe(false);
  });

  it("嵌套在自己层内的另一对话框里：不认领（对方是独立一层）", () => {
    expect(shouldDialogHandleEscape(otherNode as unknown as EventTarget, ownRoot, [otherRoot])).toBe(false);
  });
});

describe("collectOtherDialogRoots：只收可见的其它对话框", () => {
  const peek = { id: "peek", getAttribute: () => null };
  const drawer = { id: "drawer", getAttribute: () => null };
  const hiddenDrawer = { id: "hidden", getAttribute: (name: string) => (name === "aria-hidden" ? "true" : null) };

  // 替身 document：querySelectorAll 按选择器语义过滤 aria-hidden；
  // 无 defaultView 时 isHiddenByDisplay 退回「存在即打开」。
  const fakeDoc = {
    querySelectorAll: () =>
      [peek, drawer, hiddenDrawer].filter((el) => el.getAttribute("aria-hidden") !== "true"),
  } as unknown as Document;

  it("排除自己，收进其它可见对话框", () => {
    const roots = collectOtherDialogRoots(peek as unknown as Element, fakeDoc);
    expect(roots).toContain(drawer);
    expect(roots).not.toContain(peek);
  });

  it("排除 aria-hidden 的常驻抽屉", () => {
    const roots = collectOtherDialogRoots(peek as unknown as Element, fakeDoc);
    expect(roots).not.toContain(hiddenDrawer);
  });

  it("自己未挂载或无 document：返回空数组，不抛错", () => {
    expect(collectOtherDialogRoots(null, fakeDoc)).toEqual([]);
    expect(collectOtherDialogRoots(peek as unknown as Element, undefined)).toEqual([]);
  });
});

describe("resolvePeekReturnTarget：tap 与 Space 统一回卡片主链接（R1）", () => {
  const mainLink = stubNode("main-link") as unknown as HTMLElement;
  const eyeButton = stubNode("eye-button") as unknown as HTMLElement;
  // 替身 document：只有问到本站点 id 的主链接选择器才返回主链接
  function fakeDocWithLink(siteId: string) {
    let lastSelector = "";
    const doc = {
      querySelector: (selector: string) => {
        lastSelector = selector;
        return selector.includes(`[data-navhub-site-id="${siteId}"]`) ? mainLink : null;
      },
    } as unknown as Document;
    return { doc, lastSelector: () => lastSelector };
  }

  it("卡片在文档里：回主链接，不回 tap 时的 Eye 按钮", () => {
    const { doc, lastSelector } = fakeDocWithLink("nav-abc");
    expect(resolvePeekReturnTarget("nav-abc", doc, eyeButton)).toBe(mainLink);
    expect(lastSelector()).toContain('[data-navhub-site-id="nav-abc"]');
    expect(lastSelector()).toContain("a[data-prefetch-target]");
  });

  it("卡片不在文档里：回退 activeElement，不抛错", () => {
    const { doc } = fakeDocWithLink("nav-abc");
    expect(resolvePeekReturnTarget("nav-xyz", doc, eyeButton)).toBe(eyeButton);
    expect(resolvePeekReturnTarget("nav-xyz", doc, null)).toBeNull();
  });

  it("无站点 id / 无 document：回退 activeElement", () => {
    const { doc } = fakeDocWithLink("nav-abc");
    expect(resolvePeekReturnTarget(null, doc, eyeButton)).toBe(eyeButton);
    expect(resolvePeekReturnTarget("nav-abc", undefined, eyeButton)).toBe(eyeButton);
  });
});

describe("接线守卫：两处 Escape 处理都走同一份认领判定", () => {
  it("overlay 的 Escape 分支先过认领判定再拦截（H1：不抢后开对话框的键）", () => {
    const overlay = overlaySource("src/components/ui/overlay.tsx");
    expect(overlay).toContain("shouldDialogHandleEscape");
    expect(overlay).toContain("collectOtherDialogRoots");
    // 判定在 stopPropagation 之前：不认领时直接放行，不吞键
    const guardAt = overlay.indexOf("shouldDialogHandleEscape(");
    const stopAt = overlay.indexOf("e.stopPropagation()", guardAt);
    expect(guardAt).toBeGreaterThan(-1);
    expect(stopAt).toBeGreaterThan(guardAt);
    expect(overlay.slice(guardAt, stopAt)).toContain("return");
  });

  it("速览弹窗有布局 effect 的 Escape 兜底（H2：绘制前挂上，不等 Radix）", () => {
    const dialog = overlaySource("src/components/site-peek-dialog.tsx");
    expect(dialog).toContain("useLayoutEffect");
    expect(dialog).toContain("shouldDialogHandleEscape");
    expect(dialog).toContain("collectOtherDialogRoots");
    // 兜底挂在 DialogContent 的 ref 上，关闭走同一 onOpenChange(false)
    expect(dialog).toContain("ref={contentRef}");
    expect(dialog).toContain("onOpenChangeRef.current(false)");
    // 布局 effect 只依赖 open（回调走 ref，不因调用方内联箭头反复重挂）
    expect(dialog).toMatch(/useLayoutEffect\(\(\) => \{[\s\S]*?\}, \[open\]\)/);
  });

  it("openPeek 归一化归还目标（R1：tap 记主链接而非 activeElement）", () => {
    const content = overlaySource("src/components/navigation-content.tsx");
    expect(content).toContain("resolvePeekReturnTarget");
    // 归一化发生在记录之前：el 取 helper 的返回值，不是裸 activeElement
    const openAt = content.indexOf("const openPeek = useCallback");
    expect(openAt).toBeGreaterThan(-1);
    const peekSetAt = content.indexOf("setPeek(item ? { item, categoryId } : null)", openAt);
    const slice = content.slice(openAt, peekSetAt);
    expect(slice).toContain("resolvePeekReturnTarget(siteId, document, active)");
    expect(slice).not.toContain("{ el: active, siteId");
  });
});
