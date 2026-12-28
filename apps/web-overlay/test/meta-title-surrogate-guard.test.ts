/**
 * clampMetaTitle 代理对边界守卫（2026-12-29 每小时维护）。
 *
 * slice 按 UTF-16 码元截断：用户自填标题含 emoji 且代理对恰落
 * 第 max-1 码元边界时，旧实现只留孤高代理，进 <title>/og:title
 * 后编码成 U+FFFD。截断后须剥尾随高代理，总长仍不超过上限。
 * 独立文件避开 #1801 对 meta-title.test.ts 的在途改动。
 */
import { describe, expect, it } from "vitest";
import { clampMetaTitle, META_TITLE_MAX } from "../src/lib/seo/meta-title";

const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("clampMetaTitle 代理对边界", () => {
  it("emoji 恰落截断边界不产孤高代理", () => {
    const out = clampMetaTitle("a".repeat(58) + "\u{1F600}" + "b".repeat(10));
    expect(LONE_SURROGATE.test(out)).toBe(false);
    expect(out.length).toBeLessThanOrEqual(META_TITLE_MAX);
    expect(out.endsWith("…")).toBe(true);
  });

  it("emoji 完整落在边界内不误删", () => {
    const out = clampMetaTitle("a".repeat(57) + "\u{1F600}" + "b".repeat(10));
    expect(out).toContain("\u{1F600}");
    expect(LONE_SURROGATE.test(out)).toBe(false);
    expect(out.length).toBe(META_TITLE_MAX);
  });

  it("自定义 max 同样剥尾随高代理", () => {
    const out = clampMetaTitle("ab\u{1F600}cdef", 4);
    expect(LONE_SURROGATE.test(out)).toBe(false);
    expect(out.length).toBeLessThanOrEqual(4);
    expect(out.endsWith("…")).toBe(true);
  });
});
