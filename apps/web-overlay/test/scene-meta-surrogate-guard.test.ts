/**
 * scene-meta description 代理对边界守卫（2026-12-31 fixall，搭车 #1809 同族补全）。
 *
 * scene-meta.ts 此前三处裸 slice(0, SITE_DESCRIPTION_MAX) 按 UTF-16 码元
 * 截断：编辑文案/场景标题含 emoji 且代理对恰落第 160 码元边界时，只留
 * 孤高代理进 meta description，编码成 U+FFFD。改走 clampMetaDescription
 * 收口后须剥尾随高代理，总长不超过上限，边界内完整 emoji 不误删。
 * 独立文件避开在途对 scene-meta.test.ts 的潜在改动（与 #1809 先例一致）。
 */
import { describe, expect, it } from "vitest";
import {
  sceneMetaDescription,
  scenesIndexDescription,
} from "../src/lib/seo/scene-meta";
import { SITE_DESCRIPTION_MAX } from "../src/lib/seo/site-description";

const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("scene-meta description 代理对边界", () => {
  it("sceneMetaDescription 无事实拼装：emoji 恰落截断边界不产孤高代理", () => {
    const out = sceneMetaDescription({
      title: "测试场景",
      description: "a".repeat(159) + "\u{1F600}" + "b".repeat(10),
      stepCount: 0,
      siteCount: 0,
      stepLabels: [],
    });
    expect(LONE_SURROGATE.test(out)).toBe(false);
    expect(out.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX);
    expect(out).toBe("a".repeat(159));
  });

  it("sceneMetaDescription 拼事实后超长：截断不产孤高代理", () => {
    const out = sceneMetaDescription({
      title: "测试场景",
      description: "a".repeat(150) + "\u{1F600}".repeat(10),
      stepCount: 3,
      siteCount: 12,
      stepLabels: ["第一步：找工具", "第二步：做稿件", "第三步：发布"],
    });
    expect(LONE_SURROGATE.test(out)).toBe(false);
    expect(out.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX);
  });

  it("scenesIndexDescription：标题含 emoji 拼装超长不产孤高代理", () => {
    const out = scenesIndexDescription({
      sceneCount: 24,
      totalSites: 500,
      sceneTitles: Array.from({ length: 6 }, () => "\u{1F600}".repeat(20)),
    });
    expect(LONE_SURROGATE.test(out)).toBe(false);
    expect(out.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX);
  });

  it("短文案原样返回，边界内完整 emoji 保留", () => {
    const out = sceneMetaDescription({
      title: "测试场景",
      description: "短描述\u{1F600}",
      stepCount: 0,
      siteCount: 0,
      stepLabels: [],
    });
    expect(out).toBe("短描述\u{1F600}");
  });
});
