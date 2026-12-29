/**
 * meta description 代理对边界守卫（2026-12-29 fixall，#1809 同族补全）。
 *
 * site-description.ts 此前 10 处裸 slice(0, 160) 按 UTF-16 码元截断：
 * 用户自填 description 含 emoji 且代理对恰落第 160 码元边界时，只留
 * 孤高代理进 meta/og description，编码成 U+FFFD。截断收口
 * truncateDescription 后须剥尾随高代理，总长仍不超过上限，完整落在
 * 边界内的 emoji 不误删。独立文件避开 #1695 对 site-description.test.ts
 * 的在途改动。
 */
import { describe, expect, it } from "vitest";
import {
  categoryMetaDescription,
  clampMetaDescription,
  SITE_DESCRIPTION_MAX,
} from "../src/lib/seo/site-description";

const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("meta description 代理对边界", () => {
  it("clampMetaDescription：emoji 恰落截断边界不产孤高代理", () => {
    const out = clampMetaDescription(
      "a".repeat(159) + "\u{1F600}" + "b".repeat(10),
    );
    expect(LONE_SURROGATE.test(out)).toBe(false);
    expect(out.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX);
    expect(out).toBe("a".repeat(159));
  });

  it("clampMetaDescription：边界内完整 emoji 保留", () => {
    const out = clampMetaDescription(
      "a".repeat(158) + "\u{1F600}" + "b".repeat(10),
    );
    expect(LONE_SURROGATE.test(out)).toBe(false);
    expect(out.length).toBe(SITE_DESCRIPTION_MAX);
    expect(out.endsWith("\u{1F600}")).toBe(true);
  });

  it("categoryMetaDescription：自带描述边界 emoji 不产孤高代理", () => {
    const out = categoryMetaDescription({
      name: "测试",
      total: 10,
      rawDescription: "a".repeat(159) + "\u{1F600}" + "b".repeat(10),
    });
    expect(LONE_SURROGATE.test(out)).toBe(false);
    expect(out.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX);
  });

  it("短文本原样返回", () => {
    expect(clampMetaDescription("短描述\u{1F600}")).toBe("短描述\u{1F600}");
  });
});
