import { describe, expect, it } from "vitest";
import {
  labelSiteLocale,
  mergeLocaleLabels,
  selectReviewSample,
} from "../src/site-locale-label.ts";
import { unknownSiteLocale, validateSiteLocaleRecord } from "../src/site-locale.ts";

const opts = { batchId: "pilot-1294", checkedAt: "2026-12-23" };

describe("INT-03 labelSiteLocale", () => {
  it("国家域名（.jp）→ regional [JP]，medium 证据，pending_review", () => {
    const r = labelSiteLocale({ siteId: "a", href: "https://www.navitime.co.jp/" }, opts);
    expect(r.scope).toBe("regional");
    expect(r.countries).toEqual(["JP"]);
    expect(r.status).toBe("pending_review");
    expect(r.confidence).toBe("medium");
    expect(r.evidence[0]?.field).toBe("countries");
    expect(validateSiteLocaleRecord(r)).toEqual([]);
  });

  it(".cn → regional [CN]；.gov.uk → [GB]", () => {
    expect(labelSiteLocale({ siteId: "a", href: "https://example.cn/x" }, opts).countries).toEqual(["CN"]);
    expect(labelSiteLocale({ siteId: "b", href: "https://www.gov.uk/" }, opts).countries).toEqual(["GB"]);
  });

  it("泛用 ccTLD（.ai/.io/.co/.me/.tv）不作国家证据 → unknown，不假填 global", () => {
    for (const href of ["https://x.ai/", "https://x.io/", "https://x.co/", "https://x.me/", "https://x.tv/"]) {
      const r = labelSiteLocale({ siteId: "a", href }, opts);
      expect(r.scope).toBe("unknown");
      expect(r.countries).toEqual([]);
      expect(r.status).toBe("unknown");
    }
  });

  it(".com 无证据 → unknown；非法 URL → unknown 不抛错", () => {
    expect(labelSiteLocale({ siteId: "a", href: "https://chatgpt.com/" }, opts).scope).toBe("unknown");
    expect(labelSiteLocale({ siteId: "a", href: "not a url" }, opts).scope).toBe("unknown");
  });

  it("已有 languages 字段（合法 BCP47）透传并记证据，非法值丢弃", () => {
    const r = labelSiteLocale(
      { siteId: "a", href: "https://x.com/", languages: ["en", "zh-Hans", "BAD!!"] },
      opts,
    );
    expect(r.languages).toEqual(["en", "zh-Hans"]);
    expect(r.evidence.some((e) => e.field === "languages")).toBe(true);
  });
});

describe("INT-03 mergeLocaleLabels", () => {
  it("verified 人工记录永不被脚本覆盖，差异导出冲突", () => {
    const verified = {
      ...unknownSiteLocale("a", "manual"),
      scope: "global" as const,
      status: "verified" as const,
      confidence: "high" as const,
      checkedAt: "2026-12-20",
    };
    const labeled = labelSiteLocale({ siteId: "a", href: "https://x.jp/" }, opts);
    const { records, conflicts } = mergeLocaleLabels([verified], [labeled]);
    expect(records[0]?.scope).toBe("global");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.siteId).toBe("a");
    expect(conflicts[0]?.reason).toBe("verified_preserved");
  });

  it("无冲突时新标注并入；同值不算冲突", () => {
    const labeled = labelSiteLocale({ siteId: "a", href: "https://x.jp/" }, opts);
    const { records, conflicts } = mergeLocaleLabels([labeled], [labeled]);
    expect(records).toHaveLength(1);
    expect(conflicts).toEqual([]);
  });
});

describe("INT-03 selectReviewSample", () => {
  it("确定性抽 20%：1294 → 259，同输入同结果，低可信全入样本", () => {
    const records = Array.from({ length: 1294 }, (_, i) =>
      labelSiteLocale({ siteId: `s${i}`, href: i < 10 ? "https://x.com/" : "https://x.jp/" }, opts),
    );
    const a = selectReviewSample(records, 0.2);
    const b = selectReviewSample(records, 0.2);
    expect(a.map((r) => r.siteId)).toEqual(b.map((r) => r.siteId));
    // 10 条 low/unknown 全入 + 其余抽样，總数 >= ceil(1294*0.2)=259
    expect(a.length).toBeGreaterThanOrEqual(259);
    for (let i = 0; i < 10; i++) expect(a.some((r) => r.siteId === `s${i}`)).toBe(true);
  });
});
