/**
 * check-pseudo-guards.mjs 判据的单元自检（vitest 格式，进全量收集面）。
 *
 * 证明三件事：
 *  1. 掩码器 stripCommentsOnly 只去注释、保留字符串与 JSX 文本——否则 C2 会大面积误报。
 *  2. C1_RE 能抓 indexOf 相对顺序，且不误伤普通 expect(...).toContain(...)。
 *  3. classifyC1 把源码文本顺序判为 sourceText（高危）、renderToString 产物判为 renderedHtml（合法）、
 *     源自读 .sh 的执行顺序判为 scriptOrder（合法），且同文件另读 .sh 不给 .tsx 断言放行。
 *
 * 这些是判据本身的"改坏就红"自检：若有人放宽正则/掩码器，下方断言立即失败。
 * 注意：用 vitest 的 describe/it/expect（不是 node:test），否则 vitest 收集时报
 * "No test suite found"——全量 pnpm test 会红（W159 实测）。
 */
import { describe, it, expect } from "vitest";
import { C1_RE, stripCommentsOnly, classifyC1, isCollected } from "./check-pseudo-guards.mjs";

describe("C1_RE：indexOf 相对顺序判据", () => {
  it("抓 toBeLessThan 形式", () => {
    const l = `expect(html.indexOf("a")).toBeLessThan(html.indexOf("b"));`;
    expect(l).toMatch(C1_RE);
  });
  it("抓 toBeGreaterThan 形式", () => {
    const l = `expect(page.indexOf('x')).toBeGreaterThan(page.indexOf('y'))`;
    expect(l).toMatch(C1_RE);
  });
  it("不误伤普通 toContain 与普通 indexOf 相等断言", () => {
    expect(`expect(src).toContain("a")`).not.toMatch(C1_RE);
    expect(`expect(list.indexOf(x)).toBe(1)`).not.toMatch(C1_RE);
  });
});

describe("stripCommentsOnly：只去注释、保留字符串/JSX", () => {
  it("去掉块注释与行注释，保留换行长度", () => {
    const src = `const a = 1 /* hi */ + 2;\n// note\nconst b = 3;`;
    const out = stripCommentsOnly(src);
    expect(out.split("\n").length).toBe(src.split("\n").length);
    expect(out).not.toContain("hi");
    expect(out).not.toContain("note");
    expect(out).toContain("const a = 1");
  });
  it("保留字符串里出现的 // 与 /*（不误当注释）", () => {
    const src = `const url = "https://example.com"; const re = /a/*b/;`;
    const out = stripCommentsOnly(src);
    expect(out).toContain("https://example.com");
  });
  it("保留 JSX 文案（这就是 C2 必须保留的内容，否则误报 169 条）", () => {
    const src = `return <div>未能确认</div> // 说明`;
    const out = stripCommentsOnly(src);
    expect(out).toContain("未能确认");
    expect(out).not.toContain("说明");
  });
  it("能让'只在注释里的标识符'消失（已知真例 MANUAL_ONLY_KINDS）", () => {
    const src = `// backup_restore 是手动专属（MANUAL_ONLY_KINDS）\nconst kind = 'backup_restore'`;
    expect(src).toContain("MANUAL_ONLY_KINDS");
    expect(stripCommentsOnly(src)).not.toContain("MANUAL_ONLY_KINDS");
  });
});

describe("classifyC1：源码文本 vs 渲染 HTML", () => {
  it("readFileSync 派生 -> sourceText（高危）", () => {
    const l = `expect(page.indexOf('a')).toBeLessThan(page.indexOf('b'))`;
    const src = `const page = readFileSync(FILE, 'utf8')\n${l}`;
    expect(classifyC1(l, src, 1).kind).toBe("sourceText");
  });
  it("renderToString 派生 -> renderedHtml（合法 DOM 顺序）", () => {
    const l = `expect(html.indexOf('a')).toBeLessThan(html.indexOf('b'))`;
    const src = `const html = renderToString(createElement(X, {}))\n${l}`;
    expect(classifyC1(l, src, 1).kind).toBe("renderedHtml");
  });
  it(".sh 执行顺序 -> scriptOrder（合法：命令式脚本的文本顺序即执行顺序）", () => {
    const l = `expect(rollback.indexOf('restore_env_version')).toBeLessThan(rollback.indexOf('docker compose up'))`;
    const src = [
      `const sh = readFileSync(new URL('./ops/deploy-atomic.sh', import.meta.url), 'utf8')`,
      `const rollback = sh.slice(sh.indexOf('rollback'), sh.indexOf('check_baseline'))`,
      l,
    ].join("\n");
    expect(classifyC1(l, src, 2).kind).toBe("scriptOrder");
  });
  it(".sh 循环分段变量 -> scriptOrder（for-of 派生链回溯到 .sh）", () => {
    const l = `expect(seg.indexOf('restore_env_version')).toBeLessThan(seg.indexOf('docker compose up'))`;
    const src = [
      `const sh = readFileSync(new URL('./ops/deploy-atomic.sh', import.meta.url), 'utf8')`,
      `const rollback = sh.slice(0, 100)`,
      `const branchSegs = [rollback.slice(0, 10), rollback.slice(10, 20)]`,
      `for (const seg of branchSegs) {`,
      l,
      `}`,
    ].join("\n");
    expect(classifyC1(l, src, 4).kind).toBe("scriptOrder");
  });
  it("同文件另读 .sh、断言变量源自 .tsx -> 仍 sourceText（不误放行）", () => {
    const l = `expect(page.indexOf('a')).toBeLessThan(page.indexOf('b'))`;
    const src = [
      `const sh = readFileSync(new URL('./ops/deploy-atomic.sh', import.meta.url), 'utf8')`,
      `const page = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8')`,
      l,
    ].join("\n");
    expect(classifyC1(l, src, 2).kind).toBe("sourceText");
  });
  it("探针1：.sh 混读 .jsx/.scss -> 不放行 scriptOrder（白名单锚定）", () => {
    const l = `expect(both.indexOf('a')).toBeLessThan(both.indexOf('b'))`;
    for (const ext of ["jsx", "scss", "html", "vue", "mdx", "cjs", "mts", "cts"]) {
      const src = [
        `const both = readFileSync('./deploy.sh', 'utf8') + readFileSync('./page.${ext}', 'utf8')`,
        l,
      ].join("\n");
      expect(classifyC1(l, src, 1).kind).not.toBe("scriptOrder");
    }
  });
  it("探针2：派生链混入无关 .sh 标识符、实际读 .jsx -> 不放行", () => {
    const l = `expect(page.indexOf('a')).toBeLessThan(page.indexOf('b'))`;
    const src = [
      `const cfg = './deploy.sh'`,
      `const page = readFileSync('./page.jsx', 'utf8') + cfg`,
      l,
    ].join("\n");
    expect(classifyC1(l, src, 2).kind).not.toBe("scriptOrder");
  });
  it("探针3：同名变量遮蔽，断言前最近定义读 .tsx -> 不放行", () => {
    const l = `expect(page.indexOf('a')).toBeLessThan(page.indexOf('b'))`;
    const src = [
      `const page = readFileSync('./a.sh', 'utf8')`,
      `function inner() {`,
      `  const page = readFileSync('./page.tsx', 'utf8')`,
      `  ${l}`,
      `}`,
    ].join("\n");
    expect(classifyC1(l, src, 3).kind).not.toBe("scriptOrder");
  });
  it("探针4：readFileSync 目标为函数返回值 / 断言变量源自未解析函数调用 -> 不放行", () => {
    const l = `expect(page.indexOf('a')).toBeLessThan(page.indexOf('b'))`;
    const srcPick = [
      `const fallback = './a.sh'`,
      `const page = readFileSync(pick(fallback), 'utf8')`,
      l,
    ].join("\n");
    expect(classifyC1(l, srcPick, 2).kind).not.toBe("scriptOrder");
    const srcLoad = [
      `const sh = readFileSync('./a.sh', 'utf8')`,
      `const page = loadPage(sh)`,
      l,
    ].join("\n");
    expect(classifyC1(l, srcLoad, 2).kind).not.toBe("scriptOrder");
  });
  it("探针5：定义右侧长填充/换行藏 .tsx 混读 -> 不放行（截断藏混读）", () => {
    const l = `expect(page.indexOf('a')).toBeLessThan(page.indexOf('b'))`;
    // 填充把 .tsx 读推到旧 180 字符截断之外
    const pad160 = "x".repeat(160);
    const srcPad = [
      `const page = readFileSync('./a.sh', 'utf8') + '${pad160}' + readFileSync('./page.tsx', 'utf8');`,
      l,
    ].join("\n");
    expect(classifyC1(l, srcPad, 1).kind).not.toBe("scriptOrder");
    // 填充超过放宽后上限：定义触顶疑似截断，同样不放行
    const pad2100 = "x".repeat(2100);
    const srcCap = [
      `const page = readFileSync('./a.sh', 'utf8') + '${pad2100}' + readFileSync('./page.tsx', 'utf8');`,
      l,
    ].join("\n");
    expect(classifyC1(l, srcCap, 1).kind).not.toBe("scriptOrder");
    // 换行把 .tsx 读藏到定义首行之外
    const srcNl = [
      `const page = readFileSync('./a.sh', 'utf8') +`,
      `  readFileSync('./page.tsx', 'utf8');`,
      l,
    ].join("\n");
    expect(classifyC1(l, srcNl, 2).kind).not.toBe("scriptOrder");
  });
  it("无来源线索 -> ambiguous（需人工变异）", () => {
    const l = `expect(html.indexOf('a')).toBeLessThan(html.indexOf('b'))`;
    expect(classifyC1(l, l, 0).kind).toBe("ambiguous");
  });
});

describe("isCollected：收集集口径", () => {
  it("排除 overlay/test 镜像与上游 scripts", () => {
    expect(isCollected("apps/web-overlay/test/x.test.ts")).toBe(false);
    expect(isCollected("apps/web/scripts/x.test.ts")).toBe(false);
  });
  it("包含 vitest include 的四类", () => {
    expect(isCollected("apps/web/test/x.test.ts")).toBe(true);
    expect(isCollected("apps/api/test/x.test.ts")).toBe(true);
    expect(isCollected("packages/core/test/x.test.ts")).toBe(true);
    expect(isCollected("scripts/x.test.mjs")).toBe(true);
  });
  it("排除默认排除的实网测试", () => {
    expect(isCollected("apps/web/test/video-live-harvest-check.test.ts")).toBe(false);
  });
});
