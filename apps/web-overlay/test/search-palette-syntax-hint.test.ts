/**
 * ⌘K 面板检索语法提示（2026-11-29）。
 *
 * 背景：#标签 / @分类 / -词 三件套原本只在结果页 app/search/search-results.tsx
 * 有一行说明，⌘K 面板里完全没出现过——没人会去试一个自己不知道存在的语法。
 * 本守卫钉住两件事：
 *   1) 面板常驻提示存在，且含 -词（排除关键词）这一条；
 *   2) 零结果空态里有可点的语法引导，不是纯文字。
 * 文案与既有结果页口径一致（#标签 / @分类 / -词），不许自造第四套说法。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PaletteSyntaxHint } from "../src/components/search-palette";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

describe("⌘K 面板检索语法提示", () => {
  it("常驻提示渲染出三种算子，含 -词 排除关键词", () => {
    const html = renderToString(createElement(PaletteSyntaxHint));
    expect(html).toContain("#标签");
    expect(html).toContain("@分类");
    expect(html).toContain("-词");
    // 「排除关键词」是 -词 的唯一含义说明：只写 -词 不解释等于没说
    expect(html).toContain("排除关键词");
    expect(html).toContain("限定");
  });

  it("提示不遮挡输入：挂在面板列表区，不是浮层", () => {
    const html = renderToString(createElement(PaletteSyntaxHint));
    // 不许用 absolute / fixed 定位压在输入框上
    expect(html).not.toContain("absolute");
    expect(html).not.toContain("fixed");
    // 常驻提示用 data 钩子标出来，便于后续定位与实测抓取
    expect(html).toContain("data-search-syntax-hint");
  });

  it("两个面板（默认空面板 + 结果面板）都挂了这条提示", () => {
    // 2026-12-03 巨型组件拆分批一：空面板迁至 palette-empty-panel.tsx，
    // 两处挂载分别落在空面板与结果面板（入口），合并计数，意图不变。
    const src =
      overlaySource("src/components/search-palette/palette-results-panel.tsx") +
      overlaySource("src/components/search-palette/palette-empty-panel.tsx");
    const mounted = src.split("<PaletteSyntaxHint />").length - 1;
    expect(mounted, "默认空面板与结果面板各挂一次").toBeGreaterThanOrEqual(2);
  });

  it("零结果空态给出可点的语法引导，且不清空用户已输入的词", () => {
    // 2026-12-03 巨型组件拆分批一：零结果区迁至 palette-results-panel.tsx、
    // appendSyntaxOperator 定义留在入口；读两文件合并源码，意图不变。
    const src =
      overlaySource("src/components/search-palette.tsx") +
      overlaySource("src/components/search-palette/palette-results-panel.tsx");
    const emptyBlock = src.slice(src.indexOf("换个写法试试"));
    expect(emptyBlock.length, "零结果引导缺失").toBeGreaterThan(0);
    // 三条引导都是真按钮
    expect(emptyBlock).toContain("appendSyntaxOperator('#')");
    expect(emptyBlock).toContain("appendSyntaxOperator('@')");
    expect(emptyBlock).toContain("appendSyntaxOperator('-')");
    // 行为：追加而不是替换（setQuery(prev => ...)），并且接完把焦点放回输入框
    const helper = src.slice(src.indexOf("const appendSyntaxOperator"));
    expect(helper).toContain("setQuery((prev) =>");
    expect(helper).toContain("inputRef.current?.focus()");
    // 不许再对空态芯片用「直接覆盖成固定示例词」的写法
    expect(emptyBlock).not.toContain("setQuery('#标签')");
  });
});
