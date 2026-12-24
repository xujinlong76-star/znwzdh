// @core-mirror:parity-ignore-start
// 本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑。
// 事实源：packages/core/src/site-locale-label.ts
// 同步命令：node scripts/sync-core-mirrors.mjs
// 一致性守门：node scripts/sync-core-mirrors.mjs --check（CI 可加）
// @core-mirror:parity-ignore-end
/**
 * INT-03 存量批量标注（离线，SPEC-国际化一期-2026-12-21 §5）。
 *
 * 证据纪律：
 * - 只用可离线核验的信号：无歧义国家域名（ccTLD）= medium 证据；
 *   泛用 ccTLD（.ai/.io/.co/.me/.tv 等被全球泛用）不作国家证据；
 * - 无证据标 unknown，绝不假填 global；名称/简介语言（low）本脚本不用，
 *   留人工复核，避免批量误标；
 * - 脚本产物一律 pending_review（有证据）或 unknown（无证据），
 *   verified 只能由人工抽检后写入，脚本永不覆盖 verified（冲突导出）。
 */
import {
  isLanguageTag,
  unknownSiteLocale,
  type SiteLocaleRecord,
} from "./site-locale.ts";

/** 泛用 ccTLD：被全球品牌泛用，不代表目标市场，禁止作国家证据。 */
const GENERIC_CCTLD = new Set([
  "ai", "io", "co", "cc", "me", "tv", "sh", "so", "fm", "gg", "ly",
  "to", "do", "am", "fm", "gl", "la", "ms", "nu", "sc", "tc", "vc",
  "ws", "xyz", "app", "dev", "art", "design", "tech", "pro", "bot",
]);

/** 无歧义国家域名 → ISO 市场码（uk→GB）。只收主要市场，缺证不扩。 */
const CCTLD_COUNTRY: Record<string, string> = {
  cn: "CN", jp: "JP", kr: "KR", uk: "GB", de: "DE", fr: "FR",
  br: "BR", in: "IN", au: "AU", ca: "CA", tw: "TW", hk: "HK",
  sg: "SG", ru: "RU", it: "IT", es: "ES", nl: "NL", se: "SE",
  no: "NO", dk: "DK", fi: "FI", pl: "PL", tr: "TR", id: "ID",
  vn: "VN", th: "TH", my: "MY", ph: "PH", nz: "NZ", za: "ZA",
  mx: "MX", ar: "AR", cl: "CL", pe: "PE", eg: "EG", ng: "NG",
  ke: "KE", pk: "PK", bd: "BD", lk: "LK", ua: "UA", cz: "CZ",
  at: "AT", ch: "CH", be: "BE", ie: "IE", pt: "PT", gr: "GR",
  hu: "HU", ro: "RO", il: "IL", ae: "AE", sa: "SA", qa: "QA",
  kw: "KW",
};

export interface LabelInput {
  siteId: string;
  href: string;
  /** 已有字段的站点实际语言（合法 BCP 47 才透传）。 */
  languages?: string[];
}

export interface LabelOptions {
  batchId: string;
  /** ISO 日期，如 "2026-12-23"。 */
  checkedAt: string;
}

/** 从 href 提取无歧义国家域名证据；无证据返回 null。 */
export function countryFromHref(href: string): string | null {
  let host: string;
  try {
    host = new URL(href).hostname.toLowerCase();
  } catch {
    return null;
  }
  const tld = host.split(".").pop() ?? "";
  if (GENERIC_CCTLD.has(tld)) return null;
  return CCTLD_COUNTRY[tld] ?? null;
}

/** 单站离线标注：有国家域名证据 → regional/pending_review，否则 unknown。 */
export function labelSiteLocale(input: LabelInput, opts: LabelOptions): SiteLocaleRecord {
  const record = unknownSiteLocale(input.siteId, opts.batchId);
  const languages = [...new Set((input.languages ?? []).filter(isLanguageTag))];
  if (languages.length > 0) {
    record.languages = languages;
    record.evidence.push({
      field: "languages",
      sourceUrl: input.href,
      confidence: "medium",
      checkedAt: opts.checkedAt,
      note: "已有字段透传，待人工复核",
    });
  }
  const country = countryFromHref(input.href);
  if (country) {
    record.scope = "regional";
    record.countries = [country];
    record.status = "pending_review";
    record.confidence = "medium";
    record.checkedAt = opts.checkedAt;
    record.evidence.push({
      field: "countries",
      sourceUrl: input.href,
      confidence: "medium",
      checkedAt: opts.checkedAt,
      note: `国家域名 .${country === "GB" ? "uk" : country.toLowerCase()}，待人工复核`,
    });
  } else if (languages.length > 0) {
    record.status = "pending_review";
    record.confidence = "medium";
    record.checkedAt = opts.checkedAt;
  }
  return record;
}

export interface LocaleLabelConflict {
  siteId: string;
  reason: "verified_preserved" | "differs_from_existing";
  existing: SiteLocaleRecord;
  labeled: SiteLocaleRecord;
}

function sameLabel(a: SiteLocaleRecord, b: SiteLocaleRecord): boolean {
  return (
    a.scope === b.scope &&
    a.countries.join(",") === b.countries.join(",") &&
    a.languages.join(",") === b.languages.join(",")
  );
}

/**
 * 合并脚本标注与既有记录：verified 永不覆盖（差异进冲突清单）；
 * 非 verified 且标注不同也记冲突并保留既有，等人工裁定，不静默覆盖。
 */
export function mergeLocaleLabels(
  existing: SiteLocaleRecord[],
  labeled: SiteLocaleRecord[],
): { records: SiteLocaleRecord[]; conflicts: LocaleLabelConflict[] } {
  const byId = new Map(existing.map((r) => [r.siteId, r]));
  const conflicts: LocaleLabelConflict[] = [];
  for (const next of labeled) {
    const prev = byId.get(next.siteId);
    if (!prev) {
      byId.set(next.siteId, next);
    } else if (!sameLabel(prev, next)) {
      conflicts.push({
        siteId: next.siteId,
        reason: prev.status === "verified" ? "verified_preserved" : "differs_from_existing",
        existing: prev,
        labeled: next,
      });
    }
  }
  return { records: [...byId.values()], conflicts };
}

/** 确定性哈希（FNV-1a），抽检样本可复现。 */
function hashSiteId(siteId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < siteId.length; i++) {
    h ^= siteId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * 抽检样本（规格 §5：存量抽 20%，1294→259）：低可信/unknown 100% 入样，
 * 其余按 siteId 哈希确定性抽足比例。样本量 = max(ceil(n*ratio), 低可信数)。
 */
export function selectReviewSample(
  records: SiteLocaleRecord[],
  ratio: number,
): SiteLocaleRecord[] {
  const target = Math.ceil(records.length * ratio);
  const must = records.filter((r) => r.confidence === "low" || r.status === "unknown");
  const rest = records
    .filter((r) => !must.includes(r))
    .sort((a, b) => hashSiteId(a.siteId) - hashSiteId(b.siteId));
  const sample = [...must, ...rest.slice(0, Math.max(0, target - must.length))];
  return sample.sort((a, b) => a.siteId.localeCompare(b.siteId));
}
