/**
 * R90 回归（overlay 侧）：ReDoS 守卫与 packages/core 同款同改。
 *
 * overlay 的 tryParseRegex 是 apps/web-overlay/src/lib/speculative.ts 内的
 * 同款实现（apps/web 侧为 vendor 生成镜像，不手改）；本文件经 vendor-web.mjs
 * 镜像到 apps/web/test 后执行。
 */
import { describe, expect, it } from "vitest";
import { parseSpeculativeIntent } from "@/lib/speculative";

const BLOCKED_TITLE = "RegExp 回溯风险保护已触发";

describe("R90 parseSpeculativeIntent ReDoS 守卫（overlay）", () => {
  it("嵌套分组 / 交替绕过模式：短文本（≤24 字符）同样拦截", () => {
    for (const input of ["/((a+)+)/ aaaa", "/((a|b)+)+/ abab", "/(a|a?)+/ aaa", "/(a|aa)+/ aaaa"]) {
      expect(parseSpeculativeIntent(input)?.title).toBe(BLOCKED_TITLE);
    }
  });

  it("安全模式照常求值，不误拦", () => {
    expect(parseSpeculativeIntent("/(a|b)+/ abab")?.title).toContain("匹配成功");
    expect(parseSpeculativeIntent("/a+/ aaa")?.title).toContain("匹配成功");
  });

  it("长文本 + 量词门限：>64 字符拒绝同步求值", () => {
    expect(parseSpeculativeIntent(`/a+/ ${"a".repeat(100)}`)?.title).toBe(BLOCKED_TITLE);
    expect(parseSpeculativeIntent(`/a+/ ${"a".repeat(64)}`)?.title).toContain("匹配成功");
  });
});
