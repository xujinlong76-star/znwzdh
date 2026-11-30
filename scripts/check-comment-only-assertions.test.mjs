/**
 * check-comment-only-assertions.mjs 判据自检（vitest 格式，进全量收集面）。
 * 证明：掩码器保留字符串/JSX、且能把"只在注释里的常量"判为假绿。
 */
import { describe, it, expect } from "vitest";
import { stripCommentsOnly, isCollected } from "./check-comment-only-assertions.mjs";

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
