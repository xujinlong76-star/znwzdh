/**
 * check-comment-only-assertions.mjs 判据自检（vitest 格式，进全量收集面）。
 * 证明：掩码器保留字符串/JSX、且能把"只在注释里的常量"判为假绿。
 */
import { describe, it, expect } from "vitest";
import { stripCommentsOnly, isCollected, sourcesForAssertion, escId } from "./check-comment-only-assertions.mjs";

describe("stripCommentsOnly（注释常量门禁的掩码器）", () => {
  it("保留字符串里的 // 与 /*", () => {
    const s = `const url = "https://example.com/a/*b";`;
    expect(stripCommentsOnly(s)).toContain("https://example.com/a/*b");
  });
  it("保留 JSX 文案", () => {
    const s = `return <div>常用直达</div> // 说明`;
    const out = stripCommentsOnly(s);
    expect(out).toContain("常用直达");
    expect(out).not.toContain("说明");
  });
  it("注释里的常量被抹掉（MANUAL_ONLY_KINDS 真例形状）", () => {
    const s = `// 手动专属（MANUAL_ONLY_KINDS）的不可逆任务\nconst kind = 'backup_restore'`;
    expect(s).toContain("MANUAL_ONLY_KINDS");
    expect(stripCommentsOnly(s)).not.toContain("MANUAL_ONLY_KINDS");
  });
  it("块注释与行注释都去掉且保留换行", () => {
    const s = `const a = 1 /* hi */ + 2;\n// note\nconst b = 3;`;
    const out = stripCommentsOnly(s);
    expect(out.split("\n").length).toBe(s.split("\n").length);
    expect(out).not.toContain("hi");
    expect(out).not.toContain("note");
  });
  it("保留正则字面量里的转义斜杠（不误判为行注释）", () => {
    const s = `if(!/^image\\//.test(file.type)){window.XIAOMAOMAO_PLAY=true}`;
    expect(stripCommentsOnly(s)).toContain("window.XIAOMAOMAO_PLAY");
  });
});

describe("isCollected", () => {
  it("排除自身判据自检文件", () => {
    expect(isCollected("scripts/check-comment-only-assertions.test.mjs")).toBe(false);
    expect(isCollected("apps/web-overlay/test/x.test.ts")).toBe(false);
  });
  it("包含收集面四类", () => {
    expect(isCollected("apps/web/test/x.test.ts")).toBe(true);
    expect(isCollected("packages/core/test/x.test.ts")).toBe(true);
    expect(isCollected("scripts/x.test.mjs")).toBe(true);
  });
});

describe("sourcesForAssertion（断言绑定各自变量的源文件，2026-12-07 错配回归）", () => {
  // 本例复现 scripts/ssrf-consistency.test.mjs 的真实现场：同名 src 在 SEC-04
  // 读 self-healing-agent.mjs（guardedFetch 真实 import + 真实调用）、在 SEC-10
  // 读 taps 文件（guardedFetch 只在注释里）。断言必须各绑各的文件，不得串。
  const FIXTURE = [
    "const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')",
    "describe('SEC-04', () => {",
    "  it('...', () => {",
    "    const src = read('scripts/self-healing-agent.mjs')",
    "    expect(src).toContain('guardedFetch')",
    "  })",
    "})",
    "describe('SEC-10', () => {",
    "  it('...', () => {",
    "    const src = read('apps/api/src/routes/plugins/p5-shortlinks-and-taps.ts')",
    "    expect(src).toContain('resolveAndCheck(parsedUrl')",
    "  })",
    "})",
  ].join("\n");
  const TEST_FILE = "scripts/ssrf-consistency.test.mjs";

  it("SEC-04 的断言只绑定 self-healing-agent.mjs，不含 taps 文件", () => {
    const idx = FIXTURE.indexOf("expect(src).toContain('guardedFetch')");
    expect(sourcesForAssertion(TEST_FILE, FIXTURE, "src", idx).map((b) => b.rel)).toEqual([
      "scripts/self-healing-agent.mjs",
    ]);
  });
  it("SEC-10 的断言只绑定 taps 文件，不含 self-healing-agent.mjs", () => {
    const idx = FIXTURE.indexOf("expect(src).toContain('resolveAndCheck(parsedUrl')");
    expect(sourcesForAssertion(TEST_FILE, FIXTURE, "src", idx).map((b) => b.rel)).toEqual([
      "apps/api/src/routes/plugins/p5-shortlinks-and-taps.ts",
    ]);
  });
  it("后声明的同名赋值不污染前面的断言（最近一次赋值才生效）", () => {
    const first = FIXTURE.indexOf("expect(src).toContain('guardedFetch')");
    const second = FIXTURE.indexOf("expect(src).toContain('resolveAndCheck(parsedUrl')");
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first);
    expect(sourcesForAssertion(TEST_FILE, FIXTURE, "src", first).map((b) => b.rel)).toEqual([
      "scripts/self-healing-agent.mjs",
    ]);
  });
  it("read(rel) 循环绑定 for-of 数组里的全部文件", () => {
    const fx = [
      "for (const rel of ['apps/api/src/screenshot-capture.ts', 'scripts/screenshot-capture.mjs']) {",
      "  const src = read(rel)",
      "  expect(src).toContain('Network.enable')",
      "}",
    ].join("\n");
    const idx = fx.indexOf("expect(src).toContain('Network.enable')");
    expect(sourcesForAssertion(TEST_FILE, fx, "src", idx).map((b) => b.rel)).toEqual([
      "apps/api/src/screenshot-capture.ts",
      "scripts/screenshot-capture.mjs",
    ]);
  });
});

describe("escId（CodeQL 不完全转义告警回归，#500）", () => {
  it("转义 $、反斜杠与其它正则元字符，普通标识符不变", () => {
    expect(escId("a$b")).toBe("a\\$b");
    expect(escId("a\\b")).toBe("a\\\\b");
    expect(escId("a.b(c)")).toBe("a\\.b\\(c\\)");
    expect(escId("rel")).toBe("rel");
  });
});
