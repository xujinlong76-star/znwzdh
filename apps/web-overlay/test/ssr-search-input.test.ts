/**
 * 首页顶栏搜索框：SSR 真输入框（2026-11-30）。
 *
 * 真实缺陷（改动前）：首页首屏的搜索入口不是输入框，是一枚 `<button>`。
 * 键盘用户到首页想搜东西、直接敲键盘，没有任何反应；无 JS / JS 失败 / 慢网
 * 用户首屏完全搜不了；搜索引擎也看不到输入框。占位文案写着「按 / 快速搜索」，
 * 进一步暗示「直接打字就行」，界面在说假话。
 *
 * 修法（最小切口，不动 2026-11-11 拍板的首屏预算交易）：面板本体仍按需加载，
 * 只把占位按钮换成轻量 SSR `<form action="/search"><input name="q">`——
 * 无 JS 也能回车搜到 /search?q=（该页服务端检索链路已通）。
 *
 * 这里锁死五条不变式：
 *   1. 未挂载分支必须是真 form + 真 input（不是 button 占位）；
 *   2. SSR input 绝不能带 `data-search-input`（那是面板 input 的专属属性，
 *      两处同名会让 GlobalSpotlightGateway 抓到已卸载的旧节点）；
 *   3. SSR input 不挂 combobox 语义（面板不存在时 aria-controls 指向空是假语义）；
 *   4. 交接只在 chunk 就绪时发生，未就绪时留在 SSR 输入框里继续打字、
 *      回车走原生提交——查询词在哪条路都不丢，组词中不交接；
 *   5. 面板仍是 dynamic(ssr:false) 按需加载，`/` 与 ⌘K 的首屏预算交易不动。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

function repoFile(rel: string): string {
  // 镜像在 apps/web/test/ 下运行（根在上 3 级），overlay 原件在 apps/web-overlay/test/ 下（根在上 2 级）
  const candidates = [resolve(HERE, "..", "..", "..", rel), resolve(HERE, "..", "..", rel)];
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new Error("无法定位仓库文件 " + rel);
  return readFileSync(hit, "utf8");
}

/** 截取 LazySearchPalette 函数体：combobox 语义等断言只锁这一段，不误伤工具栏别处的下拉菜单。 */
function lazySearchPaletteBody(): string {
  const src = overlaySource("src/components/navigation-toolbar.tsx");
  const start = src.indexOf("function LazySearchPalette");
  expect(start, "navigation-toolbar 应有 LazySearchPalette").toBeGreaterThan(-1);
  const end = src.indexOf("const loadSiteDisplayModeSwitcher", start);
  expect(end, "LazySearchPalette 后应有 loadSiteDisplayModeSwitcher").toBeGreaterThan(start);
  return src.slice(start, end);
}

describe("SSR 真搜索输入框：未挂载分支是真 form + 真 input", () => {
  it("form 走原生 GET 提交到 /search（无 JS 也能搜）", () => {
    const body = lazySearchPaletteBody();
    expect(body).toContain("<form");
    expect(body).toContain('method="get"');
    expect(body).toContain('action="/search"');
    expect(body).toContain('role="search"');
  });

  it("input 是真输入框：name=q、placeholder 与 aria-label 复用传入文案", () => {
    const body = lazySearchPaletteBody();
    expect(body).toContain("<input");
    expect(body).toContain('data-ssr-search-input');
    expect(body).toContain('name="q"');
    expect(body).toContain("placeholder={placeholder}");
    expect(body).toContain("aria-label={placeholder}");
    // 不再是 button 占位
    expect(body).not.toContain("<button");
  });

  it("移动端输入人因与面板 input 同口径", () => {
    const body = lazySearchPaletteBody();
    expect(body).toContain('type="search"');
    expect(body).toContain('inputMode="search"');
    expect(body).toContain('enterKeyHint="search"');
    expect(body).toContain('autoCapitalize="off"');
    expect(body).toContain('autoCorrect="off"');
    expect(body).toContain("spellCheck={false}");
  });

  it("SSR input 不带 data-search-input（那是面板 input 的专属属性）", () => {
    const body = lazySearchPaletteBody();
    expect(body).not.toContain("data-search-input");
  });

  it("SSR input 不挂 combobox 语义（面板不存在时是假语义）", () => {
    const body = lazySearchPaletteBody();
    expect(body).not.toContain('role="combobox"');
    expect(body).not.toContain("aria-expanded");
    expect(body).not.toContain("aria-controls");
  });

  it("聚焦只预热 chunk，不挂载面板（Tab 路过不弹面板）", () => {
    const body = lazySearchPaletteBody();
    expect(body).toContain("onFocus={preloadPalette}");
    const preloadStart = body.indexOf("const preloadPalette");
    expect(preloadStart).toBeGreaterThan(-1);
    const preloadEnd = body.indexOf("useEffect(() => {", preloadStart);
    const preload = body.slice(preloadStart, preloadEnd);
    expect(preload).toContain("import('@/components/search-palette')");
    expect(preload).not.toContain("setMounted");
  });
});

describe("SSR 真搜索输入框：交接只在 chunk 就绪时发生，查询词不丢", () => {
  it("挂载分支把已输的词经 initialQuery 交给面板", () => {
    const body = lazySearchPaletteBody();
    expect(body).toContain("initialQuery={ssrQuery || undefined}");
  });

  it("首字输入只在 chunk 就绪时交接（未就绪留在 SSR 输入框继续打字）", () => {
    const body = lazySearchPaletteBody();
    expect(body).toContain("if (!isComposingRef.current && chunkReady) setMounted(true)");
  });

  it("组词中不交接，组词结束才交接", () => {
    const body = lazySearchPaletteBody();
    expect(body).toContain("onCompositionStart");
    expect(body).toContain("isComposingRef.current = true");
    expect(body).toContain("onCompositionEnd");
    expect(body).toContain("if (chunkReady && event.currentTarget.value) setMounted(true)");
  });

  it("回车只在 chunk 就绪时拦截进面板，未就绪放行原生提交到 /search", () => {
    const body = lazySearchPaletteBody();
    expect(body).toContain("onSubmit");
    expect(body).toContain("if (chunkReady) {");
    expect(body).toContain("event.preventDefault()");
    expect(body).toContain("setMounted(true)");
  });

  it("chunk 后就绪且输入框仍聚焦时自动交接（打字中途 chunk 到达不丢词）", () => {
    const body = lazySearchPaletteBody();
    expect(body).toContain("document.activeElement === ssrInputRef.current");
  });

  it("SearchPalette 承接 initialQuery 作查询初始值", () => {
    const palette = overlaySource("src/components/search-palette.tsx");
    expect(palette).toContain("initialQuery?: string");
    expect(palette).toContain("useState(initialQuery ?? '')");
  });

  it("面板仍是 dynamic(ssr:false) 按需加载（首屏预算交易不动）", () => {
    const toolbar = overlaySource("src/components/navigation-toolbar.tsx");
    expect(toolbar).toMatch(
      /dynamic\(\s*\(\)\s*=>\s*import\('@\/components\/search-palette'\)/,
    );
    expect(toolbar).toContain("ssr: false");
    expect(toolbar).toContain("<SearchPalette");
  });
});

describe("SSR 真搜索输入框：⌘K 与冷启动兜底直达 SSR 输入框", () => {
  it("网守先找面板 input，再找 SSR 输入框（不再等 5 秒 MutationObserver）", () => {
    const gateway = overlaySource("src/components/search/global-spotlight-gateway.tsx");
    expect(gateway).toContain("'[data-search-input]'");
    expect(gateway).toContain("'[data-ssr-search-input]'");
    expect(gateway).toContain("focusSearchInputWhenReady");
  });

  it("冷启动兜底同时等两种 input（同一时刻只存在一个）", () => {
    const gateway = overlaySource("src/components/search/global-spotlight-gateway.tsx");
    expect(gateway).toContain("'[data-search-input],[data-ssr-search-input]'");
  });

  it("E2E 以 SSR 输入框起手，不再把触发器当 button", () => {
    const spec = repoFile("e2e/search.spec.ts");
    expect(spec).toContain("[data-ssr-search-input]");
    expect(spec).not.toContain("getByRole('button', { name: /搜索站点、标签或拼音/ })");
  });
});
