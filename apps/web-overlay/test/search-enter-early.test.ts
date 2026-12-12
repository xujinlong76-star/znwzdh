// 2026-12-07 壳拆分后：守卫读壳+控制器+呈现层合并文本（断言不变，只跟到新家）。
/**
 * 搜索 Enter 早按兜底（2026-12-01，隔离栈真机复现）。
 *
 * 复现口径（main bd18d32c，Web 18080 / API 18081，种子 393 站）：
 *  - 查询 bilibili（无同步建议）：末次键入后 0ms / 50ms / 100ms 回车 12/12
 *    无反应，150ms 3/4，250ms+ 0/4；对照组（等结果出现再回车）5/5 通过。
 *    机制：每次键入后查询 effect 立即清空 hits、再等 200ms 防抖才发请求，
 *    防抖 + 请求窗口内 navItems 为空，门后的 Enter 走到
 *    `if (navItems.length === 0) return` 被静默吞掉。
 *  - 查询「考研」（有同步专题建议）：28 次里 1 次无反应，DOM 快照与通过轮
 *    完全一致（输入值正确、焦点在输入框、已有 1 条专题建议、转圈中、无控
 *    制台错误）。机制：showResults / navItems 是上一次提交的渲染快照，
 *    末次键入后立刻回车时 keydown 可能先于新渲染提交到达，
 *    `if (!showResults) return` 门把整段回车吞掉。
 *  - 输入框不在 <form> 内，被吞的回车没有任何 fallback，全程静默。
 *
 * 修复（search-palette.tsx onSearchKeyDown）：默认模式 Enter 在
 * showResults 门之前处理，且只在「结果未就绪」时接管；查询词取输入框实时
 * DOM 值（liveQ），不依赖 isFocused / query state / navItems 是否就绪。
 * 结果已就绪时落到门后既有分支（打开高亮 / 首条结果，footer「Enter 打开」
 * 不变）；加载中、零结果或状态滞后时，快捷链接 / omni 仍优先（从 liveQ
 * 重算），否则进 /search?q= 结果页。空查询仍 no-op。
 *
 * 本仓测试跑在 node 环境，没有 jsdom，组件挂载类测试不在这里做，改为
 * 读源码断言关键接线存在（与 search-keyboard.test.ts /
 * search-zero-result-rescue.test.ts 同一范式）。真机时序见证据目录
 * verify-logs/search-enter-early-1201/（repro-round1/round2 JSON）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

/** 截取 onSearchKeyDown 的 useCallback 体：从标记起到 `  )` 收尾为止。 */
function sliceFunction(src: string, startMarker: string): string {
  const start = src.indexOf(startMarker);
  if (start < 0) throw new Error("未找到 " + startMarker);
  const end = src.indexOf("\n  )\n", start);
  if (end < 0) throw new Error("无法截取 " + startMarker + " 的函数体");
  return src.slice(start, end);
}

/** 门前早按分支：从 `if (e.key === 'Enter' && !(showResults` 起，到 showResults 门为止。 */
function earlyEnterBranch(handler: string): string {
  const marker = "if (e.key === 'Enter' && !(showResults && navItems.length > 0)) {";
  const start = handler.indexOf(marker);
  if (start < 0) throw new Error("未找到门前早按 Enter 分支");
  const end = handler.indexOf("      if (!showResults) return", start);
  if (end < 0) throw new Error("无法截取门前早按 Enter 分支");
  return handler.slice(start, end);
}

describe("搜索 Enter 早按兜底：实时值", () => {
  const src = (overlaySource("src/components/search-palette.tsx") + overlaySource("src/hooks/use-search-palette-controller.ts") + overlaySource("src/components/search/search-palette-presentation.tsx"));
  const handler = sliceFunction(src, "const onSearchKeyDown = useCallback");

  it("回车取词用输入框的实时 DOM 值，不只依赖 React state 的 query", () => {
    expect(handler).toContain("const liveQ = (inputRef.current?.value ?? query).trim()");
    // liveQ 在 handler 顶部定义，AI / 找相似 / 早按三处 Enter 分支都复用它
    const uses = handler.split("const q = liveQ").length - 1;
    expect(uses).toBeGreaterThanOrEqual(3);
  });

  it("useRouter 已接线：早按回车能 router.push", () => {
    expect(src).toContain("import { useRouter } from 'next/navigation'");
    expect(src).toContain("const router = useRouter()");
    expect(handler).toContain("router.push(searchHref({ q }))");
  });
});

describe("搜索 Enter 早按兜底：门前分支", () => {
  const src = (overlaySource("src/components/search-palette.tsx") + overlaySource("src/hooks/use-search-palette-controller.ts") + overlaySource("src/components/search/search-palette-presentation.tsx"));
  const handler = sliceFunction(src, "const onSearchKeyDown = useCallback");
  const early = earlyEnterBranch(handler);

  it("早按分支在 `if (!showResults) return` 门之前", () => {
    const gate = handler.indexOf("      if (!showResults) return");
    expect(gate, "onSearchKeyDown 缺少 showResults 门（结构已变，须重审本断言）").toBeGreaterThan(-1);
    const branch = handler.indexOf("if (e.key === 'Enter' && !(showResults && navItems.length > 0)) {");
    expect(branch).toBeGreaterThan(-1);
    expect(branch).toBeLessThan(gate);
  });

  it("结果未就绪时回车进 /search?q=，而不是静默 return", () => {
    expect(early).toContain("router.push(searchHref({ q }))");
    expect(early).not.toContain("if (navItems.length === 0) return");
  });

  it("空查询仍是 no-op：trim 后空串直接 return，不 push", () => {
    expect(early).toContain("if (!q) return");
    expect(early.indexOf("if (!q) return")).toBeLessThan(early.indexOf("router.push(searchHref({ q }))"));
  });

  it("快捷链接 / omni 命令的优先级仍在进结果页之前（从实时值重算）", () => {
    expect(early).toContain("matchQuicklinkCommand(q, quicklinkEntries)");
    expect(early).toContain("liveQuicklink.kind === 'hit'");
    expect(early).toContain("parseOmniCommand(q)");
    expect(early.indexOf("liveQuicklink.kind === 'hit'")).toBeLessThan(
      early.indexOf("router.push(searchHref({ q }))"),
    );
    expect(early.indexOf("parseOmniCommand(q)")).toBeLessThan(
      early.indexOf("router.push(searchHref({ q }))"),
    );
  });

  it("回调依赖包含 router 与 quicklinkEntries（早按分支不用到过期闭包）", () => {
    const deps = handler.slice(handler.indexOf("[showResults"));
    expect(deps).toContain("router");
    expect(deps).toContain("quicklinkEntries");
  });
});

describe("搜索 Enter 早按兜底：已加载路径不变", () => {
  const src = (overlaySource("src/components/search-palette.tsx") + overlaySource("src/hooks/use-search-palette-controller.ts") + overlaySource("src/components/search/search-palette-presentation.tsx"));
  const handler = sliceFunction(src, "const onSearchKeyDown = useCallback");

  it("结果已就绪时回车仍打开高亮 / 首条结果（footer「Enter 打开」不变）", () => {
    // 门后既有分支仍在：无高亮时打开第一条非建议结果
    expect(handler).toContain("navItems.findIndex((item) => item.kind !== 'suggestion')");
    expect(handler).toContain("firstResultIndex >= 0 ? firstResultIndex : 0");
    expect(handler).toContain("findOptionElement(target)");
    expect(handler).toContain("el.click()");
  });

  it("门只拦方向键 / Alt+数字这类依赖结果列表的按键，门前早按分支不被它拦", () => {
    const gate = handler.indexOf("      if (!showResults) return");
    const arrows = handler.indexOf("if (e.key === 'ArrowDown' || e.key === 'ArrowUp')", gate);
    expect(arrows, "方向键分支应在 showResults 门后").toBeGreaterThan(gate);
  });
});
