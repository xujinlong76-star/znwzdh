// @vitest-environment jsdom
/**
 * G2 顺序缺口行为守卫（2026-12-24，168 复核 ISSUES-2）：
 * 皮肤先注入行内 --radius、之后才挂 data-visual-style（双风格切换只挂
 * 属性、不重跑 applyThemeTokens）时，行内 radius 必须被清掉，风格轴
 * --radius:0 才能生效；摘掉属性后皮肤 radius 自动恢复。
 * 本测试真跑运行时 + MutationObserver，不以源码字符串代替行为。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

afterAll(() => {
  vi.resetModules();
});

const tick = () => new Promise((r) => setTimeout(r, 0));

async function loadRuntime() {
  vi.resetModules();
  return import("../src/lib/plugins/theme-runtime");
}

beforeEach(() => {
  document.documentElement.removeAttribute("data-visual-style");
  document.documentElement.classList.remove("dark");
  document.documentElement.removeAttribute("style");
  localStorage.clear();
});

describe("G2 顺序：先换肤后切风格，行内 --radius 不残留", () => {
  it("先注入皮肤 radius 后挂 data-visual-style，观察者清残留；摘属性恢复", async () => {
    const rt = await loadRuntime();
    rt.setActiveTheme({
      slug: "order-test",
      name: "顺序测试",
      tokens: { "--radius": "0.75rem", "--background": "0 0% 100%" },
    });
    rt.initThemeRuntime();
    expect(document.documentElement.style.getPropertyValue("--radius")).toBe("0.75rem");

    // 双风格切换只挂属性、不重跑 applyThemeTokens
    document.documentElement.setAttribute("data-visual-style", "editorial");
    await tick();
    expect(document.documentElement.style.getPropertyValue("--radius")).toBe("");
    // 颜色 token 不受影响，只清 radius
    expect(document.documentElement.style.getPropertyValue("--background")).not.toBe("");

    // 摘属性（切回无风格轴）皮肤 radius 自动恢复，无需重新换肤
    document.documentElement.removeAttribute("data-visual-style");
    await tick();
    expect(document.documentElement.style.getPropertyValue("--radius")).toBe("0.75rem");
  });

  it("深色暂停期间挂/摘风格属性不注入 radius（深色守卫不被绕过）", async () => {
    const rt = await loadRuntime();
    rt.setActiveTheme({
      slug: "order-test-dark",
      name: "顺序测试深色",
      tokens: { "--radius": "0.5rem", "--background": "0 0% 100%" },
    });
    rt.initThemeRuntime();
    document.documentElement.classList.add("dark");
    await tick();
    expect(document.documentElement.style.getPropertyValue("--radius")).toBe("");

    document.documentElement.setAttribute("data-visual-style", "editorial");
    await tick();
    document.documentElement.removeAttribute("data-visual-style");
    await tick();
    expect(document.documentElement.style.getPropertyValue("--radius")).toBe("");

    // 切回浅色且无风格轴：皮肤 radius 恢复
    document.documentElement.classList.remove("dark");
    await tick();
    expect(document.documentElement.style.getPropertyValue("--radius")).toBe("0.5rem");
  });
});
