import { describe, expect, it } from "vitest";
import { EDITORIAL_PINS, buildPopularityData, parseCsv } from "./build-popularity-data.mjs";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 知名度数据生成器校验测试（方案 A）：id 唯一、分数 0–100、种子覆盖完整、
 * 无证据站 score=0 且 source=no_public_rank_evidence@…（已评估口径，裁决 2026-12-02）、
 * pin 只落在存在的站上。
 * 2026-12-02 全集版：CSV 多出的 id 为实况全集条目（live-only），放行并计入
 * entryCounts.liveOnly；旧断言「CSV 有、navigation.json 无即报错」按新行为改写——
 * 种子 id 打错时真实 id 缺失仍报错，守卫保护不失效（见下方证伪用例）。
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

  it("种子缺失逐项报错；多出的实况全集条目放行并计数", () => {
    // 缺失方向（旧守卫的保护面）：种子 id 不在 CSV 必须报错
    const missing = buildPopularityData(
      csv(["nav-a,https://a.example,10,T3,e", "live-extra,https://x.example,10,T3,e"]),
      navDoc(["nav-a", "nav-missing"]),
      { version: "v1", generatedAt: "2026-12-01", pins: {} },
    );
    expect(missing.data).toBeNull();
    expect(missing.errors.some((e) => e.includes("navigation.json 有、CSV 无: nav-missing"))).toBe(true);

    // 证伪：种子 id 打错（nav-a 写成 nav-typo）时真实 id 缺失，仍被守卫拦下
    const typo = buildPopularityData(
      csv(["nav-typo,https://a.example,10,T3,e"]),
      navDoc(["nav-a"]),
      { version: "v1", generatedAt: "2026-12-01", pins: {} },
    );
    expect(typo.data).toBeNull();
    expect(typo.errors.some((e) => e.includes("navigation.json 有、CSV 无: nav-a"))).toBe(true);

    // 多出方向（新行为）：种子齐全 + 实况全集条目 → 成功，entryCounts 分开计数
    const full = buildPopularityData(
      csv([
        "nav-a,https://a.example,10,T3,e",
        "nav-b,https://b.example,20,T3,e",
        "live-extra,https://x.example,30,T3,e",
      ]),
      navDoc(["nav-a", "nav-b"]),
      { version: "v1", generatedAt: "2026-12-01", pins: {} },
    );
    expect(full.errors).toEqual([]);
    expect(full.data.entryCounts).toEqual({ seed: 2, liveOnly: 1 });
    expect(full.data.entries.map((e) => e.id)).toEqual(["live-extra", "nav-a", "nav-b"]);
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

// pins 一致性（线248 提交3 D1 真 bug 修复）：脚本 EDITORIAL_PINS 曾 20 条全 nav- id，
// 与现 json pins dict（10 UUID+10 nav-）分叉，regen 必报 pin 不存在+10 站丢 pin。
// 源读比对防再漂移：两处逐字一致（id+标签）。
describe("EDITORIAL_PINS 与 popularity-data.json pins dict 一致", () => {
  it("20 条逐字一致", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const data = JSON.parse(readFileSync(resolve(here, "../apps/api/src/popularity-data.json"), "utf8"));
    expect(Object.keys(EDITORIAL_PINS)).toHaveLength(20);
    expect(EDITORIAL_PINS).toEqual(data.pins);
    const pinnedIds = data.entries.filter((e) => e.pin).map((e) => e.id).sort();
    expect(pinnedIds).toEqual(Object.keys(data.pins).sort());
  });
});
