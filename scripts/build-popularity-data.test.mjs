import { describe, expect, it } from "vitest";
import { buildPopularityData, parseArgs, parseCsv } from "./build-popularity-data.mjs";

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

describe("parseArgs（fail-closed）", () => {
  it("正常参数与默认值", () => {
    expect(parseArgs(["--csv", "a.csv", "--check"])).toMatchObject({
      csv: "a.csv",
      check: true,
      version: "2026-12-01.1",
      date: "2026-12-01",
      help: false,
    });
  });

  it("支持 --flag=value", () => {
    expect(parseArgs(["--csv=a.csv", "--version=v2", "--date=2026-12-31"])).toMatchObject({
      csv: "a.csv",
      version: "v2",
      date: "2026-12-31",
    });
  });

  it("--help 不要求 --csv", () => {
    expect(parseArgs(["--help"]).help).toBe(true);
  });

  it.each([
    [["--csv", "a.csv", "--chek"], "未知参数"],
    [["--csv", "a.csv", "extra"], "未知参数"],
    [["--csv"], "缺值"],
    [["--csv", "--check"], "缺值"],
    [["--csv="], "缺值"],
    [["--csv", "a.csv", "--version"], "缺值"],
    [["--csv", "a.csv", "--csv", "b.csv"], "重复"],
    [["--csv", "a.csv", "--check=true"], "未知参数"],
    [["--csv", "a.csv", "--date", "2026-02-30"], "真实日期"],
    [["--csv", "a.csv", "--date", "12/31/2026"], "真实日期"],
    [[], "缺 --csv"],
  ])("非法参数 %j 抛错", (argv, fragment) => {
    expect(() => parseArgs(argv)).toThrow(fragment);
  });
});
