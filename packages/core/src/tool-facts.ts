/**
 * 工具事实层（战略轮次2，2026-12-16）：价格/免费额度/地区/中文/商用/水印
 * 的逐字段核验信封。设计依据 maintenance/strategy-dev-line2-design-20261216.md
 * 与轮次2价值门：小样本实验，覆盖量被复核产能封顶。
 *
 * 铁律：
 * - verified 必须有 sourceUrl（https）+ verifiedAt；无官方证据 value=null、
 *   status=pending，禁止用模型记忆/第三方填充。
 * - 「官网未明确」是一等状态（undeclared 值或 pending），不默认填是/否。
 * - 地区可用不能由中文界面推断；官网未点名即 pending。
 * - 过期（TTL）服务端计算 stale，不改原 verifiedAt；过期字段不命中肯定筛选。
 * - 核验等级由字段完整度自动计算，不可人工标高。
 */

export type ToolFactStatus = "verified" | "pending" | "unavailable";
export type ToolFactSourceType =
  | "official_pricing"
  | "official_terms"
  | "official_help"
  | "official_product"
  | "manual_test"
  | "vendor_claim";

export interface ToolFact<T> {
  value: T | null;
  status: ToolFactStatus;
  sourceUrl?: string;
  sourceType?: ToolFactSourceType;
  /** YYYY-MM-DD */
  verifiedAt?: string;
  note?: string;
}

export type CommercialUse =
  | "allowed"
  | "paid_only"
  | "not_allowed"
  | "separate_license"
  | "undeclared";
export type CnAvailability = "direct" | "needs_proxy" | "blocked" | "unknown";

export interface StartingPrice {
  amountMinor: number;
  currency: string;
  period: "month" | "year" | "one_time";
  /** 年付折月/促销等口径说明，必填以防误读 */
  basis: string;
}

export interface ToolFactRecord {
  /** host+path 键，与 pricing-overrides 同键法，避免站点 id 漂移 */
  key: string;
  name: string;
  pricingModel: ToolFact<string>;
  freeQuota: ToolFact<string>;
  startingPrice: ToolFact<StartingPrice>;
  cnAvailability: ToolFact<CnAvailability>;
  commercialUse: ToolFact<CommercialUse>;
  chineseSupport: ToolFact<string>;
  watermarkExport: ToolFact<string>;
}

/** TTL（天）：价格/额度/地区/商用 30，中文/水印 90。待用变更率数据校准。 */
export const TOOL_FACT_TTL_DAYS: Record<string, number> = {
  pricingModel: 30,
  freeQuota: 30,
  startingPrice: 30,
  cnAvailability: 30,
  commercialUse: 30,
  chineseSupport: 90,
  watermarkExport: 90,
};

export const TOOL_FACT_FIELDS = Object.keys(TOOL_FACT_TTL_DAYS) as Array<
  keyof typeof TOOL_FACT_TTL_DAYS
>;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function validateToolFactRecord(
  record: ToolFactRecord,
  now: Date = new Date(),
): string[] {
  const errors: string[] = [];
  if (!record.key || /\s/.test(record.key)) errors.push("key 必须为 host+path 且无空白");
  for (const field of TOOL_FACT_FIELDS) {
    const fact = record[field as keyof ToolFactRecord] as ToolFact<unknown>;
    if (!fact || typeof fact !== "object") {
      errors.push(`${field}: 缺失信封`);
      continue;
    }
    if (fact.status === "verified") {
      if (fact.value === null || fact.value === undefined)
        errors.push(`${field}: verified 必须有 value`);
      if (!fact.sourceUrl || !fact.sourceUrl.startsWith("https://"))
        errors.push(`${field}: verified 必须有 https sourceUrl`);
      if (!fact.verifiedAt || !DATE_RE.test(fact.verifiedAt))
        errors.push(`${field}: verified 必须有 verifiedAt(YYYY-MM-DD)`);
      else if (new Date(`${fact.verifiedAt}T00:00:00Z`).getTime() > now.getTime())
        errors.push(`${field}: verifiedAt 不能在未来`);
      if (!fact.sourceType) errors.push(`${field}: verified 必须有 sourceType`);
    } else if (fact.value !== null && fact.value !== undefined) {
      errors.push(`${field}: ${fact.status} 时 value 必须为 null（未知不填值）`);
    }
  }
  const price = record.startingPrice?.value;
  if (price) {
    if (!Number.isInteger(price.amountMinor) || price.amountMinor < 0)
      errors.push("startingPrice.amountMinor 必须为非负整数（最小货币单位）");
    if (!/^[A-Z]{3}$/.test(price.currency))
      errors.push("startingPrice.currency 必须为 ISO 4217 三字母");
    if (!price.basis) errors.push("startingPrice.basis 必填（年付/促销口径）");
  }
  return errors;
}

/** 过期判定：verified 且超过 TTL 即 stale（展示降级、不命中肯定筛选）。 */
export function isToolFactStale(
  field: string,
  fact: ToolFact<unknown>,
  now: Date = new Date(),
): boolean {
  if (fact.status !== "verified" || !fact.verifiedAt) return false;
  const ttl = TOOL_FACT_TTL_DAYS[field] ?? 30;
  const ageMs = now.getTime() - new Date(`${fact.verifiedAt}T00:00:00Z`).getTime();
  return ageMs > ttl * 24 * 60 * 60 * 1000;
}

export type ToolVerificationLevel = "deep" | "basic" | "unverified";

/** 等级自动计算：核心五字段全 verified 且未过期=deep；任一 verified=basic。 */
export function toolVerificationLevel(
  record: ToolFactRecord,
  now: Date = new Date(),
): ToolVerificationLevel {
  const core = ["pricingModel", "freeQuota", "startingPrice", "commercialUse", "chineseSupport"];
  const fresh = (f: string) => {
    const fact = record[f as keyof ToolFactRecord] as ToolFact<unknown>;
    return fact.status === "verified" && !isToolFactStale(f, fact, now);
  };
  if (core.every(fresh)) return "deep";
  if (TOOL_FACT_FIELDS.some(fresh)) return "basic";
  return "unverified";
}

/**
 * 肯定筛选命中：只有 verified、未过期且值相等才命中。
 * pending/unavailable/stale/未知一律不命中（宁缺毋滥）。
 */
export function matchesToolFactFilter(
  record: ToolFactRecord,
  field: string,
  expected: unknown,
  now: Date = new Date(),
): boolean {
  const fact = record[field as keyof ToolFactRecord] as ToolFact<unknown> | undefined;
  if (!fact || fact.status !== "verified" || isToolFactStale(field, fact, now)) return false;
  return fact.value === expected;
}

const pending = <T>(note: string): ToolFact<T> => ({ value: null, status: "pending", note });

/**
 * 首批种子（实验样本，2026-12-16 官网核验，来源见各字段 sourceUrl；
 * 完整 30 工具核验记录在 maintenance/strategy-dev-line2-verify-{a,b,c}-20261216.md，
 * 其余 27 个待逐条入表，不在此冒充已入表）。地区可用官网未点名，一律 pending。
 */
export const CURATED_TOOL_FACTS: ToolFactRecord[] = [
  {
    key: "opus.pro",
    name: "OpusClip",
    pricingModel: { value: "订阅+credits：Free/Starter/Pro/Business", status: "verified", sourceUrl: "https://www.opus.pro/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "Free $0，60 credits/月", status: "verified", sourceUrl: "https://www.opus.pro/tools/ai-subtitle-maker", sourceType: "official_product", verifiedAt: "2026-12-16", note: "定价页对比表未呈现 credits 数，以工具页明示为准" },
    startingPrice: { value: { amountMinor: 1500, currency: "USD", period: "month", basis: "Starter 官网展示价，下单前以结算页为准" }, status: "verified", sourceUrl: "https://www.opus.pro/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://www.opus.pro/terms-of-service", sourceType: "official_terms", verifiedAt: "2026-12-16", note: "免费限个人非商用；付费用户获商用许可，据官方条款、以原文为准" },
    chineseSupport: pending("官网称字幕 20+ 语言，未逐项列中文"),
    watermarkExport: { value: "Free 动画字幕模板带水印、最高1080p；Starter 起无水印", status: "verified", sourceUrl: "https://www.opus.pro/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
  },
  {
    key: "veed.io",
    name: "VEED",
    pricingModel: { value: "订阅按编辑席位+AI credits：Free/Creator/Pro/Enterprise", status: "verified", sourceUrl: "https://www.veed.io/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "Free €0：50 AI credits/月、自动字幕10分钟/月", status: "verified", sourceUrl: "https://www.veed.io/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    startingPrice: { value: { amountMinor: 2200, currency: "EUR", period: "month", basis: "Creator 月付 €22/席/月（年付折 €11）；官网默认市场 EUR 价，本地价以定价页为准" }, status: "verified", sourceUrl: "https://www.veed.io/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网明示价格随地区变化，可用地区清单未声明"),
    commercialUse: pending("所查定价/产品页未明示输出商用授权条款"),
    chineseSupport: { value: "字幕翻译100+语言含 Chinese；有 Mandarin Chinese 配音", status: "verified", sourceUrl: "https://landing.veed.io/use-cases/subtitles-transcription", sourceType: "official_product", verifiedAt: "2026-12-16" },
    watermarkExport: { value: "Free 带水印、720p、导出≤10分钟；Creator 无水印1080p", status: "verified", sourceUrl: "https://www.veed.io/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
  },
  {
    key: "synthesia.io",
    name: "Synthesia",
    pricingModel: { value: "订阅+credits：Basic(Free)/Starter/Pro/Team/Enterprise", status: "verified", sourceUrl: "https://www.synthesia.io/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "Basic $0：500 credits/月、10分钟 Studio 视频或配音，Syren 视频≤3分钟带水印", status: "verified", sourceUrl: "https://www.synthesia.io/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    startingPrice: { value: { amountMinor: 1900, currency: "USD", period: "month", basis: "Starter 常规价 $19/mo（首月促销$9、年付折$14 均为限时口径，不作起步价）" }, status: "verified", sourceUrl: "https://www.synthesia.io/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: { value: "allowed", status: "verified", sourceUrl: "https://www.synthesia.io/features/ai-voice-generator/chinese", sourceType: "official_product", verifiedAt: "2026-12-16", note: "可商用须合条款；stock avatar 视频不得用于付费推广/广告，custom avatar 不受此限。据官方条款、以原文为准" },
    chineseSupport: { value: "140+语言与声音，有 Chinese TTS 产品页", status: "verified", sourceUrl: "https://www.synthesia.io/features/ai-voice-generator/chinese", sourceType: "official_product", verifiedAt: "2026-12-16" },
    watermarkExport: { value: "Basic 带 Synthesia logo/水印；Starter 起去 logo、无水印", status: "verified", sourceUrl: "https://www.synthesia.io/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
  },
];

export function findCuratedToolFacts(key: string): ToolFactRecord | null {
  return CURATED_TOOL_FACTS.find((r) => r.key === key) ?? null;
}
