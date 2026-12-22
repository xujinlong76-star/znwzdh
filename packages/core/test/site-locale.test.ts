import { describe, expect, it } from "vitest";
import {
  countryRelevanceTier,
  resolvePreference,
  isCountryCode,
  isLanguageTag,
  unknownSiteLocale,
  validateSiteLocaleRecord,
  type SiteLocaleRecord,
} from "../src/site-locale.ts";

const base: SiteLocaleRecord = {
  siteId: "nav-japan-post",
  scope: "regional",
  countries: ["JP"],
  languages: ["ja", "en"],
  availability: [{ country: "JP", status: "supported", checkedAt: "2026-12-21" }],
  evidence: [
    {
      field: "countries",
      sourceUrl: "https://www.post.japanpost.jp/",
      confidence: "high",
      checkedAt: "2026-12-21",
    },
  ],
  status: "verified",
  confidence: "high",
  checkedAt: "2026-12-21",
  reviewDueAt: "2027-06-21",
  batchId: "pilot-1294",
};

describe("site-locale INT-02", () => {
  it("合法 regional 记录通过校验", () => {
    expect(validateSiteLocaleRecord(base)).toEqual([]);
  });

  it("unknown 默认记录不假填 global 且通过校验", () => {
    const record = unknownSiteLocale("nav-x", "pilot-1294");
    expect(record.scope).toBe("unknown");
    expect(validateSiteLocaleRecord(record)).toEqual([]);
  });

  it("global 展开国家码被拒", () => {
    const issues = validateSiteLocaleRecord({ ...base, scope: "global" });
    expect(issues.some((i) => i.includes("countries 必须为空"))).toBe(true);
  });

  it("local/regional 无国家被拒，非法码与重复被拒", () => {
    expect(
      validateSiteLocaleRecord({ ...base, countries: [] }).some((i) => i.includes("必须非空")),
    ).toBe(true);
    const issues = validateSiteLocaleRecord({ ...base, countries: ["JP", "JP", "jpn"] });
    expect(issues.some((i) => i.includes("非法 ISO"))).toBe(true);
    expect(issues.some((i) => i.includes("重复"))).toBe(true);
  });

  it("verified 无证据/无复核日被拒", () => {
    const issues = validateSiteLocaleRecord({ ...base, evidence: [], checkedAt: "" });
    expect(issues.some((i) => i.includes("必须有 evidence"))).toBe(true);
    expect(issues.some((i) => i.includes("必须有 checkedAt"))).toBe(true);
  });

  it("国家码与语言标签格式", () => {
    expect(isCountryCode("GB")).toBe(true);
    expect(isCountryCode("gb")).toBe(false);
    expect(isLanguageTag("zh-Hans")).toBe(true);
    expect(isLanguageTag("pt-BR")).toBe(true);
    expect(isLanguageTag("en")).toBe(true);
    expect(isLanguageTag("english")).toBe(false);
  });

  it("相关性分层：本地命中 < 全球兜底 < 其他未知", () => {
    expect(countryRelevanceTier(base, "JP")).toBe(0);
    expect(countryRelevanceTier({ scope: "global", countries: [] }, "JP")).toBe(1);
    expect(countryRelevanceTier(base, "US")).toBe(2);
    expect(countryRelevanceTier(unknownSiteLocale("nav-x", "b"), null)).toBe(2);
  });
  it("INT-06 偏好五路：手选>Cookie>IP，GLOBAL不定位，永不跳转", () => {
    expect(resolvePreference({ manual: "JP", cookie: "US", ipSuggestion: "GB" })).toEqual({ country: "JP", source: "manual", needsGeoLookup: false, shouldRedirect: false });
    expect(resolvePreference({ cookie: "US", ipSuggestion: "GB" }).source).toBe("cookie");
    expect(resolvePreference({ ipSuggestion: "GB" })).toEqual({ country: "GB", source: "ip", needsGeoLookup: false, shouldRedirect: false });
    expect(resolvePreference({ manual: "GLOBAL", ipSuggestion: "GB" })).toEqual({ country: null, source: "global", needsGeoLookup: false, shouldRedirect: false });
    expect(resolvePreference({ pathname: "/en", ipSuggestion: "GB" }).shouldRedirect).toBe(false);
    expect(resolvePreference({})).toEqual({ country: null, source: "none", needsGeoLookup: true, shouldRedirect: false });
    expect(resolvePreference({ manual: "jpn", ipSuggestion: "GB" }).source).toBe("ip");
  });
});
