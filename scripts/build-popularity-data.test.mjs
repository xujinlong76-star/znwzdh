import { describe, expect, it } from "vitest";
import { buildPopularityData, parseCsv } from "./build-popularity-data.mjs";

/**
 * 知名度数据生成器校验测试（方案 A）：id 唯一、分数 0–100、与 navigation.json 对齐、
 * 无证据站 score=0 且 source=no_public_rank_evidence@…（已评估口径，裁决 2026-12-02）、
 * pin 只落在存在的站上。
 */

const HEADER = "site_id,href,composite_score,score_tier,evidence_refs";

function navDoc(ids) {
  return {
    navigationItems: [
      { id: "reg-a", subCategories: [{ id: "reg-a1", items: ids.map((id) => ({ id })) }] },
    ],
  };
}

function csv(rows) {
  return [HEADER, ...rows].join("\n") + "\n";
}

describe("buildPopularityData", () => {
  it("正常编译：有分站带 source，空分站 score=0 且 source 标记已评估无证据", () => {
    const { errors, data } = buildPopularityData(
      csv([
        "nav-a,https://a.example,80.5,T2_top1k,tranco:X;majestic:2026-12-01",
        "nav-b,https://b.example,,T0_no_evidence,tranco:X",
      ]),
      navDoc(["nav-a", "nav-b"]),
      { version: "v1", generatedAt: "2026-12-01", pins: {} },
    );
    expect(errors).toEqual([]);
    expect(data.entries).toEqual([
      { id: "nav-a", url: "https://a.example", score: 80.5, tier: "T2_top1k", source: "tranco:X;majestic:2026-12-01" },
      { id: "nav-b", url: "https://b.example", score: 0, tier: "T0_no_evidence", source: "no_public_rank_evidence@tranco:X" },
    ]);
  });

  it("id 重复报错", () => {
    const { errors, data } = buildPopularityData(
      csv(["nav-a,https://a.example,10,T3,e", "nav-a,https://a2.example,20,T3,e"]),
      navDoc(["nav-a"]),
      { version: "v1", generatedAt: "2026-12-01", pins: {} },
    );
    expect(data).toBeNull();
    expect(errors.some((e) => e.includes("重复"))).toBe(true);
  });

  it("分数越界（>100 / 非数）报错", () => {
    for (const bad of ["101", "-1", "abc"]) {
      const { errors, data } = buildPopularityData(
        csv([`nav-a,https://a.example,${bad},T3,e`]),
        navDoc(["nav-a"]),
        { version: "v1", generatedAt: "2026-12-01", pins: {} },
      );
      expect(data).toBeNull();
      expect(errors.some((e) => e.includes("0–100"))).toBe(true);
    }
  });

  it("与 navigation.json 不对齐时多/缺逐项报错", () => {
    const { errors, data } = buildPopularityData(
      csv(["nav-a,https://a.example,10,T3,e", "nav-extra,https://x.example,10,T3,e"]),
      navDoc(["nav-a", "nav-missing"]),
      { version: "v1", generatedAt: "2026-12-01", pins: {} },
    );
    expect(data).toBeNull();
    expect(errors.some((e) => e.includes("CSV 有、navigation.json 无: nav-extra"))).toBe(true);
    expect(errors.some((e) => e.includes("navigation.json 有、CSV 无: nav-missing"))).toBe(true);
  });

  it("EDITORIAL_PINS 指向不存在的站时报错（夹具站集不含 pin 站）", () => {
    const { errors } = buildPopularityData(
      csv(["nav-a,https://a.example,10,T3,e"]),
      navDoc(["nav-a"]),
      { version: "v1", generatedAt: "2026-12-01" },
    );
    expect(errors.some((e) => e.includes("EDITORIAL_PINS"))).toBe(true);
  });
});

describe("parseCsv", () => {
  it("引号字段内的逗号与双引号转义", () => {
    expect(parseCsv('a,"b,c","d""e"\n1,2,3\n')).toEqual([
      ["a", "b,c", 'd"e'],
      ["1", "2", "3"],
    ]);
  });
});
