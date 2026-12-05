/**
 * R90 回归：ReDoS 守卫（AST 结构判定，2026-12-05）。
 *
 * 旧启发式守卫只认单层无嵌套括号、且只在测试文本 > 24 字符时生效；
 * 阴性对照（/tmp/r90-negative-control.cjs 实测）：旧守卫对 ((a|b)+)+、
 * (a|a?)+、(a|aa)+、(ab|a)+ 一律漏检（false）；((a+)+)、(a+)+ 旧守卫
 * 能认出，但只在文本 > 24 字符时生效，短文本同样放行。新守卫必须在
 * 任何长度下拦截上述全部绕过模式，且安全模式照常求值（不误拦）。
 */
import { describe, expect, it } from "vitest";
import { tryParseRegex } from "../src/speculative-intent/regex.ts";

const BLOCKED_TITLE = "RegExp 回溯风险保护已触发";

describe("R90 tryParseRegex ReDoS 守卫", () => {
  it("嵌套分组绕过模式：短文本（≤24 字符）同样拦截", () => {
    for (const input of ["/((a+)+)/ aaaa", "/((a|b)+)+/ abab", "/(a+)+/ aaaa", "/(?:a+)+/ aaaa", "/(a+)+$/ aaaa"]) {
      expect(tryParseRegex(input)?.title).toBe(BLOCKED_TITLE);
    }
  });

  it("交替 + 可选量词绕过模式：短文本同样拦截", () => {
    for (const input of ["/(a|a?)+/ aaa", "/(a|aa)+/ aaaa", "/(ab|a)+/ abab"]) {
      expect(tryParseRegex(input)?.title).toBe(BLOCKED_TITLE);
    }
  });

  it("绕过模式：长文本（>24 字符）同样拦截", () => {
    expect(tryParseRegex(`/((a+)+)/ ${"a".repeat(30)}`)?.title).toBe(BLOCKED_TITLE);
    expect(tryParseRegex(`/((a|b)+)+/ ${"ab".repeat(15)}`)?.title).toBe(BLOCKED_TITLE);
  });

  it("安全模式照常求值，不误拦", () => {
    expect(tryParseRegex("/(a|b)+/ abab")?.title).toContain("匹配成功");
    expect(tryParseRegex("/(ab)+/ abab")?.title).toContain("匹配成功");
    expect(tryParseRegex("/a+/ aaa")?.title).toContain("匹配成功");
    expect(tryParseRegex("/(a|b)/ ab")?.title).toContain("匹配成功");
    expect(tryParseRegex("/(a+)?/ aaa")?.title).toContain("匹配成功"); // max 1 不重复
    expect(tryParseRegex("/(a|b|c)+/ abcabc")?.title).toContain("匹配成功");
    expect(tryParseRegex("/\\d+/ 123")?.title).toContain("匹配成功");
    expect(tryParseRegex("/[a-z]+/ hello")?.title).toContain("匹配成功");
  });

  it("长文本 + 量词门限：>64 字符拒绝同步求值，≤64 字符放行；无量词模式不受限", () => {
    expect(tryParseRegex(`/a+/ ${"a".repeat(100)}`)?.title).toBe(BLOCKED_TITLE);
    expect(tryParseRegex(`/a+/ ${"a".repeat(65)}`)?.title).toBe(BLOCKED_TITLE);
    expect(tryParseRegex(`/a+/ ${"a".repeat(64)}`)?.title).toContain("匹配成功");
    expect(tryParseRegex(`/abc/ ${"x".repeat(100)}`)?.title).toContain("未命中");
  });

  it("无测试文本时不触发守卫，只做语法检查", () => {
    const r = tryParseRegex("/((a+)+)/");
    expect(r?.title).toContain("语法有效");
  });
});
