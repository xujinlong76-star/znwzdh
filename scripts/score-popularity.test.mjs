import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  bucketVirtualRank,
  cnScoreToGlobalScale,
  compareScored,
  decadeScore,
  globalScoreToCnScale,
  isPlatformCatalogItem,
  pyRound,
  resolveCn,
  resolveGlobal,
  scoreSite,
  tierLabel,
} from "./score-popularity.mjs";

/**
 * P1 知名度打分器 Node 等价移植对拍（154 规格 §2，reverse-154-v1）。
 * 金标夹具由 Python oracle（03_score.py）+ 金标 CSV 反推生成，禁止手改；
 * 舍入后字段 6,040 行零容差，未舍入中间量分层容差：
 * bucket>=500,000 的 190 行因 cnUniverse 只知反推区间 [119172,119180]
 * 容差 3e-4，其余 1e-9。不许为凑 1e-9 调 universe 或改期望值。
 */
const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/popularity-golden-6040.json", import.meta.url), "utf8"),
);
const col = Object.fromEntries(fixture.meta.columns.map((c, i) => [c, i]));
const CN_UNIVERSE = fixture.meta.cnUniverse;

function scoreFixtureRow(r) {
  const host = r[col.host];
  const pld = r[col.pld_icann];
  const row = {
    site_id: r[col.site_id],
    title: r[col.title],
    href: r[col.href],
    host,
    pld_icann: pld,
    registrable_domain: r[col.registrable_domain],
    is_path_service: r[col.is_path_service],
  };
  const lists = {
    trancoPld: r[col.tranco_pld_rank] == null ? {} : { [pld]: r[col.tranco_pld_rank] },
    trancoSub: r[col.tranco_sub_rank] == null ? {} : { [host]: r[col.tranco_sub_rank] },
    majestic:
      r[col.majestic_rank] == null
        ? {}
        : { [r[col.majestic_key] === "pld" ? pld : host]: { global_rank: r[col.majestic_rank] } },
    umbrella: r[col.umbrella_rank] == null ? {} : { [host]: r[col.umbrella_rank] },
    cruxGlobal:
      r[col.crux_global_bucket] == null ? {} : { [host]: r[col.crux_global_bucket] },
    cruxCn:
      r[col.crux_cn_input_bucket] == null
        ? {}
        : { [r[col.crux_cn_input_key] === "pld" ? pld : host]: r[col.crux_cn_input_bucket] },
  };
  return scoreSite(row, lists, {
    cnUniverse: CN_UNIVERSE,
    ccDomainHarmonicPos: r[col.cc_domain_harmonic_pos],
    ccHostHarmonicPos: r[col.cc_host_harmonic_pos],
  });
}

describe("golden 6040 reverse fixture (154 §2.4)", () => {
  it("fixture meta: 6040 rows, cnUniverse is reverse-derived 119176", () => {
    expect(fixture.meta.sourceRows).toBe(6040);
    expect(fixture.rows).toHaveLength(6040);
    expect(CN_UNIVERSE).toBe(119176);
    expect(fixture.meta.reverseRuleVersion).toContain("reverse-154-v1");
  });

  it("all fields 0 mismatches (rounded zero tolerance, raw layered tolerance)", () => {
    const mismatches = [];
    let wideTolRows = 0;
    for (const r of fixture.rows) {
      const s = scoreFixtureRow(r);
      const id = r[col.site_id];
      const eq = (name, got, want) => {
        if (got !== want) mismatches.push(`${id} ${name}: got ${got} want ${want}`);
      };
      // 舍入后/离散字段：零容差逐字全等
      eq("r_eff_rounded", s.effectiveGlobalRank, pyRound(r[col.exp_r_eff_raw], 1));
      eq("evidence_tier", s.globalEvidenceTier, r[col.exp_global_evidence_tier]);
      eq("penalty", s.penaltyMultiplier, r[col.exp_penalty]);
      eq("path_discount", s.pathDiscountApplied, r[col.exp_path_discount]);
      eq("disagreement", s.rankDisagreementGt100x, r[col.exp_disagreement_gt100x]);
      eq("private_suffix", s.privateSuffixPlatform, r[col.exp_private_suffix_platform]);
      eq("global_score", s.globalScore, pyRound(r[col.exp_global_score_raw], 2));
      eq("cn_score", s.cnScore, pyRound(r[col.exp_cn_score_raw], 2));
      eq("composite_score", s.compositeScore, pyRound(r[col.exp_composite_raw], 2));
      eq("basis", s.compositeBasis, r[col.exp_basis]);
      eq("tier", s.scoreTier, r[col.exp_tier]);
      eq("missing", s.missingSources.join(";"), r[col.exp_missing].join(";"));
      eq("crux_cn_bucket", s.cruxCnBucket, r[col.exp_crux_cn_bucket]);
      eq("crux_cn_level", s.cruxCnLevel, r[col.exp_crux_cn_level]);
      // 未舍入中间量：分层容差（154 §2.4）
      const wide = (r[col.exp_crux_cn_bucket] ?? 0) >= 500000;
      if (wide) wideTolRows += 1;
      const tol = wide ? 3e-4 : 1e-9;
      for (const [name, got, want] of [
        ["r_eff_raw", s.rEffRaw, r[col.exp_r_eff_raw]],
        ["g_raw", s.globalScoreRaw, r[col.exp_global_score_raw]],
        ["c_raw", s.cnScoreRaw, r[col.exp_cn_score_raw]],
        ["composite_raw", s.compositeRaw, r[col.exp_composite_raw]],
      ]) {
        if (want == null) eq(name, got, null);
        else if (Math.abs(got - want) > tol)
          mismatches.push(`${id} ${name}: got ${got} want ${want} tol ${tol}`);
      }
      if (mismatches.length > 20) break;
    }
    expect(wideTolRows).toBe(190);
    expect(mismatches).toEqual([]);
  });

  it("global_order reconstruction diff_positions=0", () => {
    const scored = fixture.rows.map((r) => ({
      siteId: r[col.site_id],
      want: r[col.exp_global_order],
      s: scoreFixtureRow(r),
    }));
    const order = [...scored].sort((a, b) => compareScored(a.s, b.s)).map((x) => x.siteId);
    const wantOrder = [...scored].sort((a, b) => a.want - b.want).map((x) => x.siteId);
    expect(order.filter((id, i) => id !== wantOrder[i])).toEqual([]);
    expect(order).toEqual(wantOrder);
  });
});

describe("boundary fixtures (154 §2.4, paths golden does not cover)", () => {
  it("tier thresholds 71.4/57.1/42.9/28.6/14.3 just above/below", () => {
    const cases = [
      [71.4, "T1_top100"], [71.39, "T2_top1k"],
      [57.1, "T2_top1k"], [57.09, "T3_top10k"],
      [42.9, "T3_top10k"], [42.89, "T4_top100k"],
      [28.6, "T4_top100k"], [28.59, "T5_top1m"],
      [14.3, "T5_top1m"], [14.29, "T6_beyond1m"],
      [0, "T6_beyond1m"], [null, "T0_no_evidence"],
    ];
    for (const [score, tier] of cases) expect(tierLabel(score)).toBe(tier);
  });

  it("no evidence -> composite null, T0, all sources missing", () => {
    const s = scoreSite(
      { site_id: "x", title: "X", href: "https://x.example/", host: "x.example", pld_icann: "x.example", registrable_domain: "x.example", is_path_service: "false" },
      {},
      { cnUniverse: CN_UNIVERSE },
    );
    expect(s.compositeRaw).toBeNull();
    expect(s.compositeBasis).toBe("no_public_rank_evidence");
    expect(s.scoreTier).toBe("T0_no_evidence");
    expect(s.missingSources).toEqual(["tranco", "majestic", "umbrella", "crux_global", "crux_cn", "commoncrawl"]);
  });

  it("r_eff > 1e7 floors score to 0 but tier stays T6 (not T0)", () => {
    const s = scoreSite(
      { site_id: "x", title: "X", href: "https://sub.x.example/", host: "sub.x.example", pld_icann: "x.example", registrable_domain: "x.example", is_path_service: "true" },
      { trancoPld: { "x.example": 2000000 } },
      { cnUniverse: CN_UNIVERSE },
    );
    expect(s.rEffRaw).toBe(200000000); // x10 subdomain + x10 path, cap x100
    expect(s.compositeRaw).toBe(0);
    expect(s.scoreTier).toBe("T6_beyond1m");
  });

  it("catalog tenant penalty caps at x100 total", () => {
    const row = { host: "github.com", href: "https://github.com/someowner/somerepo", pld_icann: "github.com", is_path_service: "true" };
    expect(isPlatformCatalogItem(row)).toBe(true);
    expect(isPlatformCatalogItem({ host: "github.com", href: "https://github.com/features" })).toBe(false);
    expect(isPlatformCatalogItem({ host: "huggingface.co", href: "https://huggingface.co/spaces/org/name" })).toBe(true);
    expect(isPlatformCatalogItem({ host: "huggingface.co", href: "https://huggingface.co/models" })).toBe(false);
    const r = resolveGlobal(row, { trancoPld: { "github.com": 34 } });
    expect(r.penalty).toBe(100); // path x10 + catalog x10, capped
    expect(r.rEff).toBe(3400);
    expect(r.evidenceTier).toBe("pld_main_tranco+platform_catalog");
  });

  it("github.io tenant pays subdomain x10 against its PLD rank (single step)", () => {
    const row = { host: "someone.github.io", href: "https://someone.github.io/", pld_icann: "github.io", is_path_service: "false" };
    const r = resolveGlobal(row, { trancoPld: { "github.io": 500 } });
    expect(r.evidenceTier).toBe("pld_subdomain_x10_tranco");
    expect(r.rEff).toBe(5000);
    expect(r.penalty).toBe(10);
  });

  it("four bases: global+cn / global_only / cn_only / none", () => {
    const base = { site_id: "x", title: "X", href: "https://x.example/", host: "x.example", pld_icann: "x.example", registrable_domain: "x.example", is_path_service: "false" };
    const g = { trancoPld: { "x.example": 100 } };
    const cn = { cruxCn: { "x.example": 1000 } };
    expect(scoreSite(base, { ...g, ...cn }, { cnUniverse: CN_UNIVERSE }).compositeBasis).toBe("global+cn");
    expect(scoreSite(base, g, { cnUniverse: CN_UNIVERSE }).compositeBasis).toBe("global_only");
    expect(scoreSite(base, cn, { cnUniverse: CN_UNIVERSE }).compositeBasis).toBe("cn_only");
    expect(scoreSite(base, {}, { cnUniverse: CN_UNIVERSE }).compositeBasis).toBe("no_public_rank_evidence");
  });

  it("guard: Tranco hit wins even when Majestic rank is better", () => {
    const row = { host: "x.example", href: "https://x.example/", pld_icann: "x.example", is_path_service: "false" };
    const r = resolveGlobal(row, {
      trancoPld: { "x.example": 900000 },
      majestic: { "x.example": { global_rank: 10 } },
      umbrella: { "x.example": 5 },
    });
    expect(r.evidenceTier).toBe("pld_main_tranco");
    expect(r.rEff).toBe(900000);
  });

  it("resolveCn: pld subdomain drops one bucket, catalog drops one bucket", () => {
    const sub = { host: "sub.x.example", href: "https://sub.x.example/", pld_icann: "x.example" };
    expect(resolveCn(sub, { "x.example": 10000 }, CN_UNIVERSE)).toMatchObject({ bucket: 50000, level: "pld_subdomain_next_bucket" });
    const cat = { host: "github.com", href: "https://github.com/owner/repo", pld_icann: "github.com" };
    expect(resolveCn(cat, { "github.com": 1000 }, CN_UNIVERSE)).toMatchObject({ bucket: 5000, level: "host_platform_catalog_next_bucket" });
    expect(bucketVirtualRank(1000000, CN_UNIVERSE)).toBeCloseTo(Math.sqrt(500000 * CN_UNIVERSE), 12);
    expect(decadeScore(1)).toBe(100);
    expect(decadeScore(10 ** 7)).toBe(0);
  });

  it("pyRound replicates Python round-half-even", () => {
    expect(pyRound(2.675, 2)).toBe(2.67); // binary value slightly below .675
    expect(pyRound(0.125, 2)).toBe(0.12); // exact half -> even
    expect(pyRound(0.375, 2)).toBe(0.38);
    expect(pyRound(null, 2)).toBeNull();
  });
});

describe("cn scale guard (87 §3, check-only, never in main formula)", () => {
  it("pins X=63.18->G=61.69, X=41.44->G=30.63, inverse roundtrip <1e-9", () => {
    expect(pyRound(cnScoreToGlobalScale(63.18), 2)).toBe(61.69);
    expect(pyRound(cnScoreToGlobalScale(41.44), 2)).toBe(30.63);
    for (const x of [0, 14.3, 41.44, 63.18, 100]) {
      expect(Math.abs(globalScoreToCnScale(cnScoreToGlobalScale(x)) - x)).toBeLessThan(1e-9);
    }
  });
});

describe("CLI equivalence + double-run byte identity (guard 8)", () => {
  function makeDataDir() {
    const dir = mkdtempSync(join(tmpdir(), "pop-p1-"));
    const inv = [
      "site_id,title,href,host,registrable_domain,pld_icann,category,subcategory,is_path_service,category_idx,subcategory_idx,item_idx",
      'a,"Alpha, Inc",https://a.example/,a.example,a.example,a.example,cat,sub,false,0,0,0',
      "b,Beta,https://sub.b.example/,sub.b.example,b.example,b.example,cat,sub,false,0,0,1",
      "c,Gamma,https://c.example/,c.example,c.example,c.example,cat,sub,false,0,0,2",
    ].join("\n") + "\n";
    writeFileSync(join(dir, "inventory.csv"), inv);
    writeFileSync(join(dir, "tranco-N2V3W-full.csv"), "100,a.example\n5000,b.example\n");
    writeFileSync(join(dir, "tranco-Q2ZG4-full.csv"), "200,a.example\n");
    writeFileSync(join(dir, "majestic_million.csv"), "GlobalRank,TldRank,Domain,TLD,RefSubNets\n50,1,a.example,example,10\n");
    // umbrella zip: stored (method 0) single entry
    const payload = Buffer.from("10,a.example\n20,b.example\n");
    const name = Buffer.from("top-1m.csv");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(payload.length, 18); local.writeUInt32LE(payload.length, 22);
    local.writeUInt16LE(name.length, 26);
    writeFileSync(join(dir, "umbrella-top-1m.csv.zip"), Buffer.concat([local, name, payload]));
    writeFileSync(join(dir, "crux-global-202610.csv.gz"), gzipSync("origin,rank\nhttps://a.example,1000\n"));
    writeFileSync(join(dir, "crux-cn-202610.csv.gz"), gzipSync("origin,rank\nhttps://a.example,5000\nhttps://b.example,10000\n"));
    writeFileSync(join(dir, "cc_extract.csv"), "level,name,harmonic_pos,harmonic_val,pagerank_pos,pagerank_val\ndomain,a.example,7,1.5,9,2.5\n");
    return dir;
  }

  it("CLI writes csv/json/stats; two runs byte-identical", () => {
    const dataDir = makeDataDir();
    const script = new URL("./score-popularity.mjs", import.meta.url).pathname;
    const outs = [];
    for (let i = 0; i < 2; i++) {
      const outDir = join(dataDir, `out${i}`);
      mkdirSync(outDir);
      execFileSync(process.execPath, [script, "--data-dir", dataDir, "--out-dir", outDir], { encoding: "utf8" });
      outs.push(["popularity-scores.csv", "popularity-scores.json", "coverage-stats.json"].map((f) => readFileSync(join(outDir, f))));
    }
    for (let i = 0; i < 3; i++) expect(outs[0][i].equals(outs[1][i])).toBe(true);
    const stats = JSON.parse(outs[0][2].toString("utf8"));
    expect(stats.total_sites).toBe(3);
    expect(stats.no_public_rank_evidence).toBe(1); // c.example
    const meta = JSON.parse(outs[0][1].toString("utf8"));
    expect(meta.generated_from.crux_cn_origins).toBe(2);
    expect(meta.sites[0].site_id).toBe("a");
    expect(meta.sites[0].evidence_refs).toContain("umbrella:2026-12-01"); // P1 equivalence keeps umbrella; removal is P1b
  });
});
