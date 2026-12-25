import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildPopularityData,
  parseCsv,
  validatePopularityEntries,
  validatePopularityMeta,
} from "./build-popularity-data.mjs";

/**
 * 知名度数据生成器校验测试（方案 A）：id 唯一、分数 0–100、种子覆盖完整、
 * 无证据站 score=0 且 source=no_public_rank_evidence@…（已评估口径，裁决 2026-12-02）、
 * pin 只落在存在的站上。
 * 2026-12-02 全集版：CSV 多出的 id 为实况全集条目（live-only），放行并计入
 * entryCounts.liveOnly；旧断言「CSV 有、navigation.json 无即报错」按新行为改写——
 * 种子 id 打错时真实 id 缺失仍报错，守卫保护不失效（见下方证伪用例）。
 *
 * 2026-12-24 P2（154 §3 规格）：报告模式校验矩阵 validatePopularityEntries /
 * validatePopularityMeta。修正判据：score=0 且榜单串 T0/T6 皆可（89 字面判据
 * 多红 13 条 T0+主串）；umbrella 分 legacy 只计数 / post-p1b 硬红两档，
 * alexa/radar 恒红。硬门默认关（报告模式），hardGate:true 才进 errors。
 * 旧夹具修正（154 §3.2，R7 不删断言）：首夹具 80.5 原标 T2_top1k，按阈值
 * 71.4 应为 T1_top100——此夹具正是守卫缺口铁证，改 tier 并在此注释；
 * 裸值 T3 改全称 T3_top10k 且分数改到该档区间。
 */

const HEADER = "site_id,href,composite_score,score_tier,evidence_refs";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OPTS = { version: "2026-12-01.1", generatedAt: "2026-12-01", pins: {} };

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
    const { errors, data, validation } = buildPopularityData(
      csv([
        "nav-a,https://a.example,80.5,T1_top100,tranco:X;majestic:2026-12-01",
        "nav-b,https://b.example,,T0_no_evidence,tranco:X",
      ]),
      navDoc(["nav-a", "nav-b"]),
      OPTS,
    );
    expect(errors).toEqual([]);
    expect(validation.red).toEqual([]);
    expect(data.entries).toEqual([
      { id: "nav-a", url: "https://a.example", score: 80.5, tier: "T1_top100", source: "tranco:X;majestic:2026-12-01" },
      { id: "nav-b", url: "https://b.example", score: 0, tier: "T0_no_evidence", source: "no_public_rank_evidence@tranco:X" },
    ]);
  });

  it("id 重复报错", () => {
    const { errors, data } = buildPopularityData(
      csv([
        "nav-a,https://a.example,50,T3_top10k,tranco:X",
        "nav-a,https://a2.example,60,T2_top1k,tranco:X",
      ]),
      navDoc(["nav-a"]),
      OPTS,
    );
    expect(data).toBeNull();
    expect(errors.some((e) => e.includes("重复"))).toBe(true);
  });

  it("分数越界（>100 / 非数）报错", () => {
    for (const bad of ["101", "-1", "abc"]) {
      const { errors, data } = buildPopularityData(
        csv([`nav-a,https://a.example,${bad},T3_top10k,tranco:X`]),
        navDoc(["nav-a"]),
        OPTS,
      );
      expect(data).toBeNull();
      expect(errors.some((e) => e.includes("0–100"))).toBe(true);
    }
  });

  it("种子缺失逐项报错；多出的实况全集条目放行并计数", () => {
    const missing = buildPopularityData(
      csv([
        "nav-a,https://a.example,50,T3_top10k,tranco:X",
        "live-extra,https://x.example,50,T3_top10k,tranco:X",
      ]),
      navDoc(["nav-a", "nav-missing"]),
      OPTS,
    );
    expect(missing.data).toBeNull();
    expect(missing.errors.some((e) => e.includes("navigation.json 有、CSV 无: nav-missing"))).toBe(true);

    const typo = buildPopularityData(
      csv(["nav-typo,https://a.example,50,T3_top10k,tranco:X"]),
      navDoc(["nav-a"]),
      OPTS,
    );
    expect(typo.data).toBeNull();
    expect(typo.errors.some((e) => e.includes("navigation.json 有、CSV 无: nav-a"))).toBe(true);

    const full = buildPopularityData(
      csv([
        "nav-a,https://a.example,50,T3_top10k,tranco:X",
        "nav-b,https://b.example,60,T2_top1k,tranco:X",
        "live-extra,https://x.example,30,T4_top100k,tranco:X",
      ]),
      navDoc(["nav-a", "nav-b"]),
      OPTS,
    );
    expect(full.errors).toEqual([]);
    expect(full.data.entryCounts).toEqual({ seed: 2, liveOnly: 1 });
    expect(full.data.entries.map((e) => e.id)).toEqual(["live-extra", "nav-a", "nav-b"]);
  });

  it("EDITORIAL_PINS 指向不存在的站时报错（夹具站集不含 pin 站）", () => {
    const { errors } = buildPopularityData(
      csv(["nav-a,https://a.example,50,T3_top10k,tranco:X"]),
      navDoc(["nav-a"]),
      { version: "2026-12-01.1", generatedAt: "2026-12-01" },
    );
    expect(errors.some((e) => e.includes("EDITORIAL_PINS"))).toBe(true);
  });

  it("报告模式默认不拦、hardGate 才把红集进 errors（防假绿：validation 恒带红集）", () => {
    const rows = csv(["nav-a,https://a.example,80.5,T2_top1k,tranco:X"]);
    const report = buildPopularityData(rows, navDoc(["nav-a"]), OPTS);
    expect(report.errors).toEqual([]);
    expect(report.validation.red.map((r) => r.code)).toEqual(["tier-mismatch"]);
    const hard = buildPopularityData(rows, navDoc(["nav-a"]), { ...OPTS, hardGate: true });
    expect(hard.data).toBeNull();
    expect(hard.errors.some((e) => e.includes("tier-mismatch"))).toBe(true);
  });
});

describe("validatePopularityEntries（154 §3 P2 矩阵）", () => {
  const entry = (over) => ({
    id: "nav-a", url: "https://a.example", score: 50,
    tier: "T3_top10k", source: "tranco:X;majestic:2026-12-01", ...over,
  });

  it("先红①：现文件报告模式红集恰 19（cn10+C6+A2），umbrella legacy 只计数 6646", () => {
    const data = JSON.parse(readFileSync(join(ROOT, "apps/api/src/popularity-data.json"), "utf8"));
    const { red, counts } = validatePopularityEntries(data.entries);
    expect(red).toHaveLength(19);
    expect(red.filter((r) => r.source.includes("cn-ranking"))).toHaveLength(10);
    expect(counts.legacyUmbrella).toBe(6646);
    expect(red.every((r) => r.code === "tier-mismatch")).toBe(true);
  });

  it("先红②：alexa/radar 恒红；umbrella legacy 只计数、post-p1b 红", () => {
    for (const banned of ["alexa:2026-12-01", "radar:2026-12-01"]) {
      const { red } = validatePopularityEntries([entry({ source: `tranco:X;${banned}` })]);
      expect(red.map((r) => r.code)).toEqual(["banned-source"]);
    }
    const legacy = validatePopularityEntries([entry({ source: "tranco:X;umbrella:2026-12-01" })]);
    expect(legacy.red).toEqual([]);
    expect(legacy.counts.legacyUmbrella).toBe(1);
    const post = validatePopularityEntries(
      [entry({ source: "tranco:X;umbrella:2026-12-01" })],
      { bannedSourceEra: "post-p1b" },
    );
    expect(post.red.map((r) => r.code)).toEqual(["banned-source"]);
  });

  it("先红③：score>0 evidence/source 空红", () => {
    const { red } = validatePopularityEntries([entry({ source: "" })]);
    expect(red.map((r) => r.code)).toContain("evidence-empty");
  });

  it("先红⑤：未知 tier 枚举（含裸 T3）红", () => {
    for (const tier of ["T3", "T9_top1", ""]) {
      const { red } = validatePopularityEntries([entry({ tier })]);
      expect(red.map((r) => r.code)).toContain("tier-unknown");
    }
  });

  it("修正判据：score=0 榜单串 T0/T6 皆可、no_public 必须 T0、空/未知形态红", () => {
    const ok = [
      entry({ score: 0, tier: "T6_beyond1m" }),
      entry({ score: 0, tier: "T0_no_evidence" }),
      entry({ score: 0, tier: "T0_no_evidence", source: "no_public_rank_evidence@tranco:X" }),
    ];
    expect(validatePopularityEntries(ok).red).toEqual([]);
    const bad = [
      entry({ id: "a2", score: 0, tier: "T6_beyond1m", source: "no_public_rank_evidence@tranco:X" }),
      entry({ id: "empty", score: 0, tier: "T0_no_evidence", source: "" }),
      entry({ id: "unknown", score: 0, tier: "T0_no_evidence", source: "手工填的" }),
      entry({ id: "wrong-tier", score: 0, tier: "T5_top1m" }),
    ];
    expect(validatePopularityEntries(bad).red).toHaveLength(4);
  });

  it("阈值容差：距阈值 ≤0.05 且相邻档合法（B 类 28.6/T5 不红），超容差/跨档红", () => {
    expect(validatePopularityEntries([entry({ score: 28.6, tier: "T5_top1m" })]).red).toEqual([]);
    expect(validatePopularityEntries([entry({ score: 28.7, tier: "T5_top1m" })]).red).toHaveLength(1);
    expect(validatePopularityEntries([entry({ score: 28.6, tier: "T3_top10k" })]).red).toHaveLength(1);
  });

  it("C6 例外参数化：三元组逐字匹配才免红，过期即红、不匹配不免", () => {
    const e = entry({ id: "zoom", score: 80.5, tier: "T2_top1k" });
    const ex = [{ id: "zoom", score: 80.5, tier: "T2_top1k", expiresAt: "2027-01-31" }];
    expect(validatePopularityEntries([e], { exceptions: ex, today: "2026-12-24" }).red).toEqual([]);
    expect(validatePopularityEntries([e], { exceptions: ex, today: "2027-02-01" }).red).toHaveLength(1);
    expect(validatePopularityEntries([{ ...e, score: 80.6 }], { exceptions: ex, today: "2026-12-24" }).red).toHaveLength(1);
  });
});

describe("validatePopularityMeta（154 §3.3 日期/版本）", () => {
  it("先红④：effectiveDataDate 续命构造红（源 12-01、写 12-24）", () => {
    const { red } = validatePopularityMeta(
      {
        version: "2026-12-24.1", generatedAt: "2026-12-24T17:30:00+08:00",
        effectiveDataDate: "2026-12-24",
        sources: { tranco: "2026-12-01", majestic: "2026-12-01" },
      },
      { today: "2026-12-24" },
    );
    expect(red.map((r) => r.code)).toContain("effective-after-source");
  });

  it("源版本全同而 effective 变新即红；合法元数据不红", () => {
    const sources = { tranco: "2026-12-01", majestic: "2026-12-01" };
    const renewed = validatePopularityMeta(
      { version: "2026-12-01.2", generatedAt: "2026-12-01", effectiveDataDate: "2026-12-01", sources },
      { today: "2026-12-24", previous: { effectiveDataDate: "2026-11-30", sources } },
    );
    expect(renewed.red.map((r) => r.code)).toContain("effective-renewed-without-source-change");
    const ok = validatePopularityMeta(
      { version: "2026-12-01.1", generatedAt: "2026-12-01", effectiveDataDate: "2026-12-01", sources },
      { today: "2026-12-24" },
    );
    expect(ok.red).toEqual([]);
  });

  it("version 格式/前缀与 date 合法非未来", () => {
    const bad = validatePopularityMeta(
      { version: "v1", generatedAt: "2027-01-01" }, { today: "2026-12-24" },
    );
    expect(bad.red.map((r) => r.code)).toEqual(
      expect.arrayContaining(["version-format", "date-future"]),
    );
    const mismatch = validatePopularityMeta(
      { version: "2026-12-02.1", generatedAt: "2026-12-01" }, { today: "2026-12-24" },
    );
    expect(mismatch.red.map((r) => r.code)).toContain("version-date-mismatch");
  });
});

describe("CLI 报告模式", () => {
  it("--report-data 现文件：报告模式 exit 0 且显式标注红集 19；--hard-gate exit 1", () => {
    const script = join(ROOT, "scripts/build-popularity-data.mjs");
    const out = execFileSync(
      process.execPath, [script, "--report-data", join(ROOT, "apps/api/src/popularity-data.json")],
      { encoding: "utf8" },
    );
    expect(out).toContain("REPORT-ONLY");
    expect(out).toContain("red=19");
    expect(out).toContain("legacyUmbrella=6646");
    let code = 0;
    try {
      execFileSync(
        process.execPath,
        [script, "--report-data", join(ROOT, "apps/api/src/popularity-data.json"), "--hard-gate"],
        { encoding: "utf8" },
      );
    } catch (e) { code = e.status; }
    expect(code).toBe(1);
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
