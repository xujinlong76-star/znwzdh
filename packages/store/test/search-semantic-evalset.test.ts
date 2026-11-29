/**
 * 语义搜索评估集完整性测试（v1.0-2026-11-29）。
 *
 * 只校验 fixture 自身的结构与口径一致性，不读 registry（navigation.json 属于
 * web-overlay 层，store 测试不跨层引用；registry 逐字核对由落盘脚本在提交前做，
 * 见 hidden_files evolution-round-2026-11-29-1822-build/build-fixture.py）。
 * 口径见同目录 semantic-evalset.README.md（scoring-v1.0-2026-11-29）。
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

interface ExpectedSite {
  title: string;
  relevance: number;
}

interface ExpectedSet {
  kind: string;
  relevance: number;
  titles: string[];
  note: string;
}

interface EvalQuery {
  id: string;
  query: string;
  persona: string;
  intent: string;
  boundary: string | null;
  expected: ExpectedSite[];
  expected_set: ExpectedSet | null;
  expect_zero_hit: boolean;
  weak_only_in_related: boolean;
  excluded_from_main_metrics: boolean;
  exclusion_reason: string;
  recall_excluded: boolean;
  recall_exclusion_reason: string;
  notes: string;
  source: string;
  version: string;
}

interface EvalFixture {
  version: string;
  spec_version: string;
  changelog: unknown[];
  registry: { file: string; head: string; site_count: number };
  scoring: Record<string, unknown>;
  annotators: unknown[];
  errata: unknown[];
  queries: EvalQuery[];
}

const FIXTURE = JSON.parse(
  readFileSync(resolve(HERE, "fixtures/semantic-evalset.json"), "utf8"),
) as EvalFixture;

const BANNED_TITLES = new Set(["17K小说网", "书旗小说"]);

const EXPECTED_COUNTS: Record<string, number> = {
  Q01: 8, Q02: 0, Q03: 0, Q04: 8, Q05: 4, Q06: 3, Q07: 5, Q08: 14,
  Q09: 5, Q10: 2, Q11: 2, Q12: 2, Q13: 2, Q14: 3, Q15: 3, Q16: 4,
  Q17: 4, Q18: 3, Q19: 3, Q20: 2, Q21: 2, Q22: 1, Q23: 7, Q24: 7,
  Q25: 11, Q26: 9, Q27: 7, Q28: 3, Q29: 5, Q30: 7, Q31: 6, Q32: 6,
  B01: 1, B02: 0, B03: 1, B04: 1, B05: 1, B06: 1, B07: 1, B08: 0,
};

describe("semantic-evalset fixture", () => {
  it("pins version and scoring spec", () => {
    expect(FIXTURE.version).toBe("v1.0-2026-11-29");
    expect(FIXTURE.spec_version).toBe("scoring-v1.0-2026-11-29");
    expect(FIXTURE.registry.site_count).toBe(392);
    expect(FIXTURE.registry.head).toBe("35e42fb1");
    expect(FIXTURE.scoring.k).toBe(5);
    expect(FIXTURE.scoring.broken_rule).toBe("compress_after_removing_broken");
    expect(FIXTURE.scoring.main_basis).toBe("page_3000_main_list");
    expect(FIXTURE.errata).toEqual([]);
  });

  it("has exactly 40 queries with stable ids", () => {
    const ids = FIXTURE.queries.map((q) => q.id);
    expect(FIXTURE.queries).toHaveLength(40);
    expect(new Set(ids).size).toBe(40);
    expect(ids).toEqual([
      ...Array.from({ length: 32 }, (_, i) => `Q${String(i + 1).padStart(2, "0")}`),
      ...Array.from({ length: 8 }, (_, i) => `B${String(i + 1).padStart(2, "0")}`),
    ]);
  });

  it("keeps every query well-formed", () => {
    for (const q of FIXTURE.queries) {
      expect(q.query.trim().length).toBeGreaterThan(0);
      expect(q.persona.trim().length).toBeGreaterThan(0);
      expect(q.intent.trim().length).toBeGreaterThan(0);
      expect(q.version).toBe("v1.0-2026-11-29");
      const titles = q.expected.map((e) => e.title);
      expect(new Set(titles).size).toBe(titles.length);
      for (const e of q.expected) {
        expect(e.title.trim().length).toBeGreaterThan(0);
        expect([1, 2]).toContain(e.relevance);
        expect(BANNED_TITLES.has(e.title)).toBe(false);
      }
      if (q.expected_set) {
        expect(q.expected_set.kind).toBe("any_of");
        expect(q.expected_set.relevance).toBe(2);
        expect(q.expected_set.titles.length).toBeGreaterThan(0);
        for (const t of q.expected_set.titles) {
          expect(BANNED_TITLES.has(t)).toBe(false);
        }
      }
    }
  });

  it("matches the adjudicated expected counts per query", () => {
    for (const q of FIXTURE.queries) {
      expect(q.expected.length).toBe(EXPECTED_COUNTS[q.id]);
    }
    const total = FIXTURE.queries.reduce((n, q) => n + q.expected.length, 0);
    expect(total).toBe(154);
  });

  it("uses set references only for Q02/Q03", () => {
    const withSet = FIXTURE.queries.filter((q) => q.expected_set !== null);
    expect(withSet.map((q) => q.id)).toEqual(["Q02", "Q03"]);
    for (const q of withSet) {
      expect(q.expected_set?.titles).toHaveLength(18);
      expect(q.recall_excluded).toBe(true);
    }
  });

  it("marks zero-hit queries and main-metric exclusions exactly", () => {
    const zeroHit = FIXTURE.queries.filter((q) => q.expect_zero_hit);
    expect(zeroHit.map((q) => q.id)).toEqual(["B02", "B08"]);
    const excluded = FIXTURE.queries.filter((q) => q.excluded_from_main_metrics);
    expect(excluded.map((q) => q.id)).toEqual(["B02", "B07", "B08"]);
    const recallExcluded = FIXTURE.queries.filter((q) => q.recall_excluded);
    expect(recallExcluded.map((q) => q.id)).toEqual(["Q02", "Q03"]);
    const weakOnly = FIXTURE.queries.filter((q) => q.weak_only_in_related);
    expect(weakOnly.map((q) => q.id)).toEqual(["B07"]);
  });

  it("keeps 17K小说网 / 书旗小说 out of every expected list", () => {
    for (const q of FIXTURE.queries) {
      for (const e of q.expected) {
        expect(BANNED_TITLES.has(e.title)).toBe(false);
      }
      for (const t of q.expected_set?.titles ?? []) {
        expect(BANNED_TITLES.has(t)).toBe(false);
      }
    }
  });

  it("keeps Recall-scored queries at 35 with the frozen ceiling table", () => {
    const scored = FIXTURE.queries.filter(
      (q) => !q.excluded_from_main_metrics && !q.recall_excluded,
    );
    expect(scored).toHaveLength(35);
    const ceilings = scored.map((q) => Math.min(5, q.expected.length) / q.expected.length);
    const mean = ceilings.reduce((a, b) => a + b, 0) / ceilings.length;
    expect(mean).toBeCloseTo(0.89, 2);
    const byId = new Map(scored.map((q) => [q.id, Math.min(5, q.expected.length) / q.expected.length]));
    expect(byId.get("Q08")).toBeCloseTo(5 / 14, 5);
    expect(byId.get("Q25")).toBeCloseTo(5 / 11, 5);
  });
});
