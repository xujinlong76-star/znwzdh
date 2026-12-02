import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildPopularityData, parseCsv } from "./build-popularity-data.mjs";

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

describe("popularity-data.json github.io 口径（William 2026-12-02 定案）", () => {
  // github.io 租户站：租户子域即服务身份，继承证据只付一档 ×10
  // （钉住榜单 Tranco N2V3W 中 github.io PLD 名次 127 → r_eff 1270 → G 55.66），
  // 租户站内部路径不再叠加路径 ×10。旧口径下带路径的租户站付 ×100（S 41.37）。
  // 评分规则在证据侧评分器 03_score.py resolve_global；本断言守卫入仓数据
  // 不回退旧口径（旧数据 2026-12-02.2 上本组断言必红，R7 留痕见证据目录）。
  const data = JSON.parse(
    readFileSync(new URL("../apps/api/src/popularity-data.json", import.meta.url), "utf8"),
  );
  const byId = new Map(data.entries.map((e) => [e.id, e]));

  // 2026-12-02.2 中付 ×100 的 9 个带路径租户站（jq、wasm-pack、BackupPC、
  // Rust 与 WebAssembly 手册、CopyQ、SVGOMG、SortableJS、localtunnel、wasm-bindgen）
  const PATH_TENANTS = [
    "03b9e605-d511-41b9-ad0a-fcbcbfaacb0e",
    "35653dd4-62ec-464a-a5d2-55a75a19d1d8",
    "387cb618-1ba1-4a8a-8c53-65885270094e",
    "61e923f2-7017-44e5-9a19-613b4dae9be3",
    "9bc47193-396f-4162-9233-603002268dce",
    "a08ec6a3-35f2-4b5a-aa10-46828ceddf91",
    "abed271a-4a64-4dcc-81b1-3f6109cd84b8",
    "c31dfb8d-84b1-4fe0-831c-63b16e77bebb",
    "c8ad2913-d1f4-4841-97d2-08de04e94d05",
  ];

  it("带路径的 github.io 租户站按一档 ×10 计分（55.66 / T3），不付 ×100", () => {
    for (const id of PATH_TENANTS) {
      const entry = byId.get(id);
      expect(entry, `缺站 ${id}`).toBeDefined();
      expect(entry.score, id).toBe(55.66);
      expect(entry.tier, id).toBe("T3_top10k");
    }
  });

  it("无 github.io 条目带 ×100 签名分 41.37（decade(127×100)，global_only）", () => {
    const offenders = data.entries.filter(
      (e) => new URL(e.url).hostname.endsWith(".github.io") && e.score === 41.37,
    );
    expect(offenders.map((e) => e.id)).toEqual([]);
  });

  it("对照不漂移：根路径租户站 esbuild 55.66、github.com 目录条目 LangGraph 50.33", () => {
    expect(byId.get("nav-4704c4aecc5a")?.score).toBe(55.66);
    expect(byId.get("nav-f46ea0410157")?.score).toBe(50.33);
  });

  it("rustwasm 文档站 URL 指向现行官方文档路径（旧 /wasm-pack/、/wasm-bindgen/ 已 404）", () => {
    // 2026-12-02 实测：rustwasm.github.io/wasm-pack/ 与 /wasm-bindgen/ 均 404，
    // 官方文档已迁至 /docs/ 下（两页 200，标题分别为 Hello wasm-pack! 与
    // The `wasm-bindgen` Guide）。popularity 条目的 url 是回填的次级匹配键，
    // 指向死链会在 id 变更/重导入时让 URL 匹配落空；本断言守卫不回退旧 URL
    // （旧数据 2026-12-02.3 上本断言必红，R7 留痕见证据目录）。
    expect(byId.get("35653dd4-62ec-464a-a5d2-55a75a19d1d8")?.url).toBe(
      "https://rustwasm.github.io/docs/wasm-pack/",
    );
    expect(byId.get("c8ad2913-d1f4-4841-97d2-08de04e94d05")?.url).toBe(
      "https://rustwasm.github.io/docs/wasm-bindgen/",
    );
  });
});
