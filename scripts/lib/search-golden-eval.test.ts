import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  evaluateGoldenCase,
  formatGoldenReport,
  summarizeGoldenResults,
  validateGoldenSet,
} from "./search-golden-eval.mjs";
import { matchSite } from "./search-recall.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const GOLDEN_PATH = resolve(ROOT, "scripts/fixtures/search-golden-80.json");
const NAV_PATH = resolve(ROOT, "apps/web-overlay/src/navsphere/content/navigation.json");

function collectEnabledSites(raw: { navigationItems?: unknown[] }) {
  const sites: Array<{ title: string; url: string }> = [];
  const walk = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.href === "string" && rec.enabled !== false) {
        sites.push({ title: String(rec.title ?? ""), url: rec.href });
      }
      walk(rec.items);
      walk(rec.subCategories);
    }
  };
  walk(raw.navigationItems);
  return sites;
}

describe("80 条搜索金标集校验", () => {
  it("真实 fixtures/search-golden-80.json 恰好 80 条、无重复，且每条预期在 navigation.json 中真实存在", () => {
    const raw = JSON.parse(readFileSync(GOLDEN_PATH, "utf8"));
    const cases = validateGoldenSet(raw, { exactCount: 80 });
    expect(cases).toHaveLength(80);
    const navSites = collectEnabledSites(JSON.parse(readFileSync(NAV_PATH, "utf8")));
    expect(navSites.length).toBeGreaterThan(1000);
    for (const c of cases) {
      const exists = c.expect.some((m: { host?: string; title?: string }) =>
        navSites.some((s) => matchSite(s, m)),
      );
      expect(exists, `金标 ${c.id}（${c.query}）预期目标在 navigation.json 中不存在`).toBe(true);
    }
  });

  it("守卫可证伪：重复 query、空 expect、非法分类、条数不符必须抛错", () => {
    const valid = {
      id: "a1",
      query: "GitHub",
      category: "brand_en",
      expect: [{ host: "github.com" }],
      note: "测试",
    };
    expect(() => validateGoldenSet({ cases: [valid, { ...valid, id: "a2" }] })).toThrow(/query 重复/);
    expect(() => validateGoldenSet({ cases: [{ ...valid, expect: [] }] })).toThrow(/非空 expect/);
    expect(() => validateGoldenSet({ cases: [{ ...valid, category: "unknown" }] })).toThrow(/category 非法/);
    expect(() => validateGoldenSet({ cases: [valid] }, { exactCount: 80 })).toThrow(/条目数不符/);
  });
});

describe("Top1 / Top3 命中率与零结果率指标计算", () => {
  it("精确区分 Top1、Top3、TopK（第 4 名）与零结果，且排序退化时指标立刻下滑", () => {
    const c1 = { id: "1", query: "q1", category: "brand_en", expect: [{ host: "a.com" }], note: "n" };
    const c2 = { id: "2", query: "q2", category: "brand_zh", expect: [{ host: "b.com" }], note: "n" };
    const c3 = { id: "3", query: "q3", category: "pinyin", expect: [{ host: "c.com" }], note: "n" };
    const c4 = { id: "4", query: "q4", category: "category_task", expect: [{ host: "d.com" }], note: "n" };

    const site = (host: string) => ({ title: host, url: `https://${host}` });
    const rows = [
      evaluateGoldenCase(c1, [site("a.com"), site("x.com")], 10), // rank 1
      evaluateGoldenCase(c2, [site("x.com"), site("y.com"), site("b.com")], 10), // rank 3
      evaluateGoldenCase(c3, [site("x.com"), site("y.com"), site("z.com"), site("c.com")], 10), // rank 4
      evaluateGoldenCase(c4, [], 10), // zero
    ];
    const s = summarizeGoldenResults(rows, 10);
    expect(s.total).toBe(4);
    expect(s.top1Hits).toBe(1);
    expect(s.top1Rate).toBe(0.25);
    expect(s.top3Hits).toBe(2);
    expect(s.top3Rate).toBe(0.5);
    expect(s.topKHits).toBe(3);
    expect(s.zeroResults).toBe(1);
    expect(s.zeroResultRate).toBe(0.25);
    expect(s.mrrAtK).toBeCloseTo((1 + 1 / 3 + 1 / 4 + 0) / 4, 4);

    // 非空转对照：全部置空则命中率 0、零结果率 1
    const allZero = summarizeGoldenResults(
      [c1, c2, c3, c4].map((c) => evaluateGoldenCase(c, [], 10)),
      10,
    );
    expect(allZero.top1Rate).toBe(0);
    expect(allZero.top3Rate).toBe(0);
    expect(allZero.zeroResultRate).toBe(1);

    const text = formatGoldenReport(s, rows, "unit");
    expect(text).toContain("Top1 命中率");
    expect(text).toContain("Top3 命中率");
    expect(text).toContain("零结果率");
    expect(text).toContain("未进 Top3 明细");
  });
});
