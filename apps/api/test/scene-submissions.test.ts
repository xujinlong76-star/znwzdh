/**
 * UGC 投稿：经验口径与步骤清洗的守卫。
 *
 * 经验只按「累计投稿条数 × 200」算，服务端计数；不信任任何前端传入的 xp 值。
 */
import { describe, expect, it } from "vitest";

import { normalizeSubmissionSteps, xpForSubmissions, XP_PER_SCENE_SUBMISSION } from "../src/scene-submissions";

describe("scene submissions xp", () => {
  it("每条 200，按条数累计", () => {
    expect(XP_PER_SCENE_SUBMISSION).toBe(200);
    expect(xpForSubmissions(1)).toBe(200);
    expect(xpForSubmissions(3)).toBe(600);
    expect(xpForSubmissions(0)).toBe(0);
  });

  it("非法/负数计数不产生经验", () => {
    expect(xpForSubmissions(-1)).toBe(0);
    expect(xpForSubmissions(Number.NaN)).toBe(0);
  });
});

describe("normalizeSubmissionSteps", () => {
  it("去空白、保留顺序、最多 8 步", () => {
    const steps = normalizeSubmissionSteps(["  找模板 ", "", "做图", 3, " 打印 "]);
    expect(steps).toEqual(["找模板", "做图", "打印"]);
    const many = Array.from({ length: 12 }, (_, i) => `第${i + 1}步`);
    expect(normalizeSubmissionSteps(many)).toHaveLength(8);
  });

  it("非数组输入返回空", () => {
    expect(normalizeSubmissionSteps("找模板")).toEqual([]);
    expect(normalizeSubmissionSteps(null)).toEqual([]);
  });
});
