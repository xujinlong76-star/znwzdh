/**
 * AI 生成场景包：模型输出清洗与降级方案的守卫。
 *
 * 这几条对应真实故障面：
 *  - 模型返回 markdown 代码块/字段缺失/步骤太少 → 不能把半截计划当 AI 结果下发；
 *  - 模型给 5+ 步或每步 3+ 个词 → 截断到 2–4 步、每步 1–2 词，防止一次点击烧掉召回配额；
 *  - 模型没配密钥/额度用尽 → 必须有「按原话检索」的单步降级，而不是空列表。
 */
import { describe, expect, it } from "vitest";

import { fallbackPlan, planFromModelOutput } from "../src/scene-generate";

const query = "给猫做一张生日海报";

describe("planFromModelOutput", () => {
  it("正常计划被清洗并补步骤前缀", () => {
    const plan = planFromModelOutput(
      {
        title: "做宠物生日海报",
        description: "先找模板再做图最后打印",
        steps: [
          { label: "找模板", queries: ["海报模板"] },
          { label: "第2步：在线做图", queries: ["在线设计", "AI 生图"] },
        ],
      },
      query,
    );
    expect(plan).not.toBeNull();
    expect(plan?.title).toBe("做宠物生日海报");
    expect(plan?.steps.map((s) => s.label)).toEqual(["第1步：找模板", "第2步：在线做图"]);
    expect(plan?.steps[1]?.queries).toEqual(["在线设计", "AI 生图"]);
  });

  it("步骤不足 2 个判为无效（交给降级）", () => {
    expect(planFromModelOutput({ title: "x", steps: [{ label: "一步", queries: ["海报"] }] }, query)).toBeNull();
    expect(planFromModelOutput({ steps: [] }, query)).toBeNull();
  });

  it("截断到 4 步、每步 2 词，并去重同名步骤", () => {
    const plan = planFromModelOutput(
      {
        steps: [
          { label: "找模板", queries: ["a", "b", "c"] },
          { label: "找模板", queries: ["d"] },
          { label: "做图", queries: ["e"] },
          { label: "打印", queries: ["f"] },
          { label: "发货", queries: ["g"] },
        ],
      },
      query,
    );
    expect(plan?.steps).toHaveLength(4); // 重名步骤被丢，剩 4 个有效步骤（截到上限为止）
    expect(plan?.steps[0]?.queries).toEqual(["a", "b"]);
    expect(plan?.title).toBe(query.slice(0, 20));
  });

  it("非对象/空值返回 null", () => {
    expect(planFromModelOutput(null, query)).toBeNull();
    expect(planFromModelOutput("text", query)).toBeNull();
  });
});

describe("fallbackPlan", () => {
  it("单步按原话检索，标题不空", () => {
    const plan = fallbackPlan(query);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.queries).toEqual([query]);
    expect(plan.title.length).toBeGreaterThan(0);
  });

  it("空 query 也给出可执行标题", () => {
    const plan = fallbackPlan("   ");
    expect(plan.title).toBe("按需求找站");
  });
});
