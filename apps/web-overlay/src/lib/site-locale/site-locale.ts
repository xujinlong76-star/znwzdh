// @core-mirror:parity-ignore-start
// 本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑。
// 事实源：packages/core/src/site-locale.ts
// 同步命令：node scripts/sync-core-mirrors.mjs
// 一致性守门：node scripts/sync-core-mirrors.mjs --check（CI 可加）
// @core-mirror:parity-ignore-end
/**
 * INT-02 国际化数据模型（SPEC-国际化一期-2026-12-21）。
 *
 * 纪律：
 * - 国家相关性（scope/countries）、站点实际语言（languages）、分国可用性
 *   （availability/allowedCountries）三者独立，互不推导；
 * - 只记录有证据的主要服务/本地相关市场，不拿公司总部/注册国代替市场；
 * - global 不展开全部国家码；缺证标 unknown，不假填 global；
 * - 人工结论优先：脚本标注不得覆盖 status=verified 的记录（由 INT-03/04 落地）。
 */

/** 站点服务范围：local 单一本地市场 / regional 若干地区 / global 全球 / unknown 无证据。 */
export type SiteScope = "local" | "regional" | "global" | "unknown";

/** ISO 3166-1 alpha-2 市场码，如 "GB"、"JP"。格式校验见 isCountryCode。 */
export type CountryCode = string;

/** BCP 47 语言标签，如 "en"、"zh-Hans"、"pt-BR"。格式校验见 isLanguageTag。 */
export type LanguageTag = string;

/** 分国可用性：能开页≠能注册≠核心服务可用，须分别核后归一到此四值。 */
export type AvailabilityStatus = "supported" | "limited" | "unsupported" | "unknown";

/** 标注记录状态：unknown 无证据 / pending_review 待人工复核 / verified 已核 / stale 过复核期。 */
export type SiteLocaleStatus = "unknown" | "pending_review" | "verified" | "stale";

/** 证据可信等级：官方支持名单/服务区域/语言入口=high，HTML lang/hreflang/国家域名=medium，名称简介=low。 */
export type LocaleConfidence = "high" | "medium" | "low";

export interface SiteAvailability {
  country: CountryCode;
  status: AvailabilityStatus;
  /** 限制理由，如需本地实名/支付；status=supported 时可省略。 */
  reason?: string;
  /** 本条复核日期 ISO 日期，如 "2026-12-21"。 */
  checkedAt: string;
}

export interface SiteLocaleEvidence {
  /** 证据支撑的字段，如 "scope" / "countries" / "languages" / "availability"。 */
  field: string;
  /** 官网证据页 URL（官方支持名单/服务区域/语言入口等）。 */
  sourceUrl: string;
  confidence: LocaleConfidence;
  checkedAt: string;
  note?: string;
}

export interface SiteLocaleRecord {
  /** 现有稳定主键；官方 URL 仅辅助去重，不按标题/国家域名合并独立服务。 */
  siteId: string;
  scope: SiteScope;
  /**
   * 有证据的主要服务/本地相关市场。
   * global 与 unknown 必须为空数组；local/regional 必须非空。
   */
  countries: CountryCode[];
  /** 站点实际界面/核心流程语言，与本站英文简介、用户偏好分开。 */
  languages: LanguageTag[];
  /** 分国可用性，逐国一条；无证据的国家不写（缺省即未知，不假填 supported）。 */
  availability: SiteAvailability[];
  /** 仅有官方支持名单时填；缺省（undefined）表示未知，不等于全球可用。 */
  allowedCountries?: CountryCode[];
  evidence: SiteLocaleEvidence[];
  status: SiteLocaleStatus;
  confidence: LocaleConfidence;
  /** 最近复核日期 ISO 日期；status=unknown 时可为空字符串。 */
  checkedAt: string;
  /** 下次复核到期日 ISO 日期；空字符串表示未排期。 */
  reviewDueAt: string;
  /** 导入/标注批次，如 "pilot-1294" / "batch-001"。 */
  batchId: string;
}

const COUNTRY_CODE_RE = /^[A-Z]{2}$/;
/** BCP 47 简化校验：主语言 2-3 字母，可带脚本(4字母)/地区(2字母或3数字)子标签。 */
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$/;

export function isCountryCode(value: string): boolean {
  return COUNTRY_CODE_RE.test(value);
}

export function isLanguageTag(value: string): boolean {
  return LANGUAGE_TAG_RE.test(value);
}

/** 无证据站点的默认记录：unknown，不假填 global。 */
export function unknownSiteLocale(siteId: string, batchId: string): SiteLocaleRecord {
  return {
    siteId,
    scope: "unknown",
    countries: [],
    languages: [],
    availability: [],
    evidence: [],
    status: "unknown",
    confidence: "low",
    checkedAt: "",
    reviewDueAt: "",
    batchId,
  };
}

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const v of values) {
    if (seen.has(v)) dup.add(v);
    seen.add(v);
  }
  return [...dup];
}

/**
 * 校验一条标注记录，返回问题清单（空数组=通过）。
 * 只查结构与自洽，不查证据真伪（真伪靠人工抽检，见规格 §2 质量门槛）。
 */
export function validateSiteLocaleRecord(record: SiteLocaleRecord): string[] {
  const issues: string[] = [];
  if (!record.siteId.trim()) issues.push("siteId 为空");
  if (!record.batchId.trim()) issues.push("batchId 为空");

  if ((record.scope === "global" || record.scope === "unknown") && record.countries.length > 0) {
    issues.push(`scope=${record.scope} 时 countries 必须为空（全球不展开国家码，缺证不假填）`);
  }
  if ((record.scope === "local" || record.scope === "regional") && record.countries.length === 0) {
    issues.push(`scope=${record.scope} 时 countries 必须非空`);
  }
  for (const c of record.countries) {
    if (!isCountryCode(c)) issues.push(`countries 含非法 ISO 国家码: ${c}`);
  }
  for (const c of duplicates(record.countries)) issues.push(`countries 重复: ${c}`);

  for (const lang of record.languages) {
    if (!isLanguageTag(lang)) issues.push(`languages 含非法 BCP 47 标签: ${lang}`);
  }
  for (const lang of duplicates(record.languages)) issues.push(`languages 重复: ${lang}`);

  const availabilityCountries = record.availability.map((a) => a.country);
  for (const a of record.availability) {
    if (!isCountryCode(a.country)) issues.push(`availability 含非法 ISO 国家码: ${a.country}`);
    if (!a.checkedAt.trim()) issues.push(`availability[${a.country}] 缺 checkedAt`);
  }
  for (const c of duplicates(availabilityCountries)) issues.push(`availability 国家重复: ${c}`);

  if (record.allowedCountries) {
    for (const c of record.allowedCountries) {
      if (!isCountryCode(c)) issues.push(`allowedCountries 含非法 ISO 国家码: ${c}`);
    }
    for (const c of duplicates(record.allowedCountries)) {
      issues.push(`allowedCountries 重复: ${c}`);
    }
  }

  if (record.status === "verified") {
    if (record.evidence.length === 0) issues.push("status=verified 必须有 evidence");
    if (!record.checkedAt.trim()) issues.push("status=verified 必须有 checkedAt");
    if (record.scope === "unknown") issues.push("status=verified 时 scope 不能为 unknown");
  }
  for (const e of record.evidence) {
    if (!e.sourceUrl.trim()) issues.push(`evidence[${e.field}] 缺 sourceUrl`);
    if (!e.checkedAt.trim()) issues.push(`evidence[${e.field}] 缺 checkedAt`);
  }
  return issues;
}

/**
 * 国家相关性分层（INT-09 排序用，数值越小越优先）：
 * 0 本地/地区站命中偏好国家；1 全球站兜底；2 其他/未知（不隐藏，只靠后）。
 * 明确搜索意图与用户置顶在调用方压过本分层。
 */
export function countryRelevanceTier(
  record: Pick<SiteLocaleRecord, "scope" | "countries">,
  preferredCountry: CountryCode | null,
): 0 | 1 | 2 {
  if (preferredCountry && record.countries.includes(preferredCountry)) return 0;
  if (record.scope === "global") return 1;
  return 2;
}

/**
 * INT-06 偏好解析（纯函数）：手选 > Cookie > IP 建议。
 * - GLOBAL 表示用户明确选全球，不请求定位、IP 建议不生效；
 * - /en 路径不触发跳转（shouldRedirect 恒 false，语言由 URL 决定）；
 * - IP 只建议不强制：无手选/Cookie 时返回建议值并标 source="ip"，
 *   调用方只能用于排序/提示，不得据此重定向。
 */
export type LocalePreferenceSource = "manual" | "cookie" | "ip" | "global" | "none";

export interface LocalePreferenceInput {
  /** 用户本次手选国家码，或 "GLOBAL"。 */
  manual?: CountryCode | "GLOBAL" | null;
  /** Cookie 中已保存的偏好。 */
  cookie?: CountryCode | "GLOBAL" | null;
  /** IP 定位建议国家码（INT-05，来源不明为 null）。 */
  ipSuggestion?: CountryCode | null;
  /** 当前路径，如 "/en"、"/en/sites"。 */
  pathname?: string;
}

export interface LocalePreference {
  country: CountryCode | null;
  source: LocalePreferenceSource;
  /** 是否需要请求 IP 定位（GLOBAL/已有手选或 Cookie 时为 false）。 */
  needsGeoLookup: boolean;
  /** 恒 false：偏好只影响排序与提示，永不自动跳转。 */
  shouldRedirect: false;
}

export function resolvePreference(input: LocalePreferenceInput): LocalePreference {
  const pick = (v: CountryCode | "GLOBAL" | null | undefined) =>
    v === "GLOBAL" ? "GLOBAL" : v && isCountryCode(v) ? v : null;
  const manual = pick(input.manual);
  if (manual === "GLOBAL")
    return { country: null, source: "global", needsGeoLookup: false, shouldRedirect: false };
  if (manual)
    return { country: manual, source: "manual", needsGeoLookup: false, shouldRedirect: false };
  const cookie = pick(input.cookie);
  if (cookie === "GLOBAL")
    return { country: null, source: "global", needsGeoLookup: false, shouldRedirect: false };
  if (cookie)
    return { country: cookie, source: "cookie", needsGeoLookup: false, shouldRedirect: false };
  const ip = input.ipSuggestion && isCountryCode(input.ipSuggestion) ? input.ipSuggestion : null;
  if (ip) return { country: ip, source: "ip", needsGeoLookup: false, shouldRedirect: false };
  return { country: null, source: "none", needsGeoLookup: true, shouldRedirect: false };
}
