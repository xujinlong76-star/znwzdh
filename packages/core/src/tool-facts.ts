/**
 * 工具事实层（战略轮次2及轮次38扩容，2026-12-17）：价格/免费额度/地区/中文/商用/水印
 * 的逐字段核验信封。当前 30 条记录均以官网一手证据为准，未核字段保持 pending。设计依据 maintenance/strategy-dev-line2-design-20261216.md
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

/** 免费额度重置周期（2027-01-02 一期）：官网未明示用 unknown，不推断。 */
export type FreeQuotaResetCycle = "daily" | "weekly" | "monthly" | "once" | "unknown";
export const FREE_QUOTA_RESET_CYCLES: readonly FreeQuotaResetCycle[] = [
  "daily",
  "weekly",
  "monthly",
  "once",
  "unknown",
];
/** 额度口径分级：official=官网定价/帮助/条款原文；third-party=第三方转述（须 note 注明）。 */
export type FreeQuotaBasis = "official" | "third-party";
export const FREE_QUOTA_BASES: readonly FreeQuotaBasis[] = ["official", "third-party"];

/**
 * 免费额度结构化详情（补缺口，不另建字段）：额度量文案仍是 freeQuota.value
 * （即 quotaText）、官方来源/核验日期仍是信封 sourceUrl/verifiedAt，
 * detail 只补重置周期/是否绑卡/口径分级三项存量缺失的结构。
 * requiresCard=null 表示官网未明示（未知），绝不默认填否。
 */
export interface FreeQuotaDetail {
  resetCycle: FreeQuotaResetCycle;
  requiresCard: boolean | null;
  basis: FreeQuotaBasis;
}

export interface FreeQuotaFact extends ToolFact<string> {
  detail?: FreeQuotaDetail;
}

/** 结构化免费额度视图：quotaText/resetCycle/requiresCard/sourceUrl/verifiedAt/basis 齐全才有值。 */
export interface StructuredFreeQuota {
  quotaText: string;
  resetCycle: FreeQuotaResetCycle;
  requiresCard: boolean | null;
  sourceUrl: string;
  verifiedAt: string;
  basis: FreeQuotaBasis;
}

/** 无 detail/未核验/缺来源日期一律回 null，不从文案猜结构。 */
export function freeQuotaOf(record: ToolFactRecord): StructuredFreeQuota | null {
  const fact = record.freeQuota;
  if (fact.status !== "verified" || !fact.value || !fact.detail) return null;
  if (!fact.sourceUrl?.startsWith("https://") || !isValidToolFactDate(fact.verifiedAt)) return null;
  return {
    quotaText: fact.value,
    resetCycle: fact.detail.resetCycle,
    requiresCard: fact.detail.requiresCard,
    sourceUrl: fact.sourceUrl,
    verifiedAt: fact.verifiedAt,
    basis: fact.detail.basis,
  };
}

export const FREE_QUOTA_RESET_LABELS: Record<FreeQuotaResetCycle, string> = {
  daily: "每日重置",
  weekly: "每周重置",
  monthly: "每月重置",
  once: "一次性（不刷新）",
  unknown: "重置周期官网未明示",
};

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
  /**
   * amountMinor 本身是限时/首月活动价（非常规价）时为 true（轮次28）。
   * 促销价半衰期远短于常规价，stale TTL 收紧为 7 天，过期自动降级
   * 复核，禁止活动价冒充常规起价撑满 30 天。常规价仅在 basis 提及
   * 促销的不标。
   */
  promo?: boolean;
}

export interface ToolFactRecord {
  /** host+path 键，与 pricing-overrides 同键法，避免站点 id 漂移 */
  key: string;
  name: string;
  pricingModel: ToolFact<string>;
  freeQuota: FreeQuotaFact;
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

/** 严格校验真实日历日期，拒绝 Date 自动归一化的 2026-02-31。 */
export function isValidToolFactDate(value: string | null | undefined): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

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
      if (!isValidToolFactDate(fact.verifiedAt))
        errors.push(`${field}: verified 必须有真实日历日期 verifiedAt(YYYY-MM-DD)`);
      else if (new Date(`${fact.verifiedAt}T00:00:00.000Z`).getTime() > now.getTime())
        errors.push(`${field}: verifiedAt 不能在未来`);
      if (!fact.sourceType) errors.push(`${field}: verified 必须有 sourceType`);
      // 轮次36：国内可用性结论必须写明证据层级与核验范围（官方渠道/
      // 国内站销售/实测等），禁止裸「直连」标签——首页可达≠可注册/
      // 可支付，证据范围不明即误标（见 docs/strategy 轮次36）。
      if (field === "cnAvailability" && !fact.note?.trim())
        errors.push("cnAvailability: verified 必须有 note 写明证据层级与核验范围");
    } else if (fact.value !== null && fact.value !== undefined) {
      errors.push(`${field}: ${fact.status} 时 value 必须为 null（未知不填值）`);
    }
  }
  const quotaDetail = record.freeQuota?.detail;
  if (quotaDetail !== undefined) {
    if (record.freeQuota.status !== "verified")
      errors.push("freeQuota.detail: 未核验（pending/unavailable）不得带结构化 detail");
    if (!FREE_QUOTA_RESET_CYCLES.includes(quotaDetail.resetCycle))
      errors.push("freeQuota.detail.resetCycle 必须为 daily/weekly/monthly/once/unknown");
    if (!FREE_QUOTA_BASES.includes(quotaDetail.basis))
      errors.push("freeQuota.detail.basis 必须为 official/third-party");
    if (quotaDetail.requiresCard !== true && quotaDetail.requiresCard !== false && quotaDetail.requiresCard !== null)
      errors.push("freeQuota.detail.requiresCard 必须为 true/false/null（未知填 null）");
    if (
      quotaDetail.basis === "official" &&
      !(record.freeQuota.sourceType ?? "").startsWith("official_")
    )
      errors.push("freeQuota.detail.basis=official 必须有 official_* sourceType");
    if (quotaDetail.basis === "third-party" && !record.freeQuota.note?.trim())
      errors.push("freeQuota.detail.basis=third-party 必须有 note 注明第三方口径");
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

/** 促销起步价 TTL（天）：活动价随时结束，7 天即降级复核。 */
export const PROMO_PRICE_TTL_DAYS = 7;

/** 过期判定：verified 且超过 TTL 即 stale（展示降级、不命中肯定筛选）。 */
export function isToolFactStale(
  field: string,
  fact: ToolFact<unknown>,
  now: Date = new Date(),
): boolean {
  if (fact.status !== "verified") return false;
  if (!isValidToolFactDate(fact.verifiedAt)) return true;
  const isPromoPrice =
    field === "startingPrice" &&
    typeof fact.value === "object" &&
    fact.value !== null &&
    (fact.value as StartingPrice).promo === true;
  const ttl = isPromoPrice ? PROMO_PRICE_TTL_DAYS : (TOOL_FACT_TTL_DAYS[field] ?? 30);
  const ageMs = now.getTime() - new Date(`${fact.verifiedAt}T00:00:00.000Z`).getTime();
  return ageMs >= ttl * 24 * 60 * 60 * 1000;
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
 * 首批种子+轮次10/11/16/18/38扩容共 30 条（30 为复核产能上限，非凑数目标）（2026-12-16 官网核验，来源见各字段
 * sourceUrl；完整 30 工具核验记录在 maintenance/strategy-dev-line2-verify-{a,b,c}-20261216.md，
 * 其余 17 个待逐批入表，冲突字段降 pending，不在此冒充已入表）。
 * 地区可用官网未点名，一律 pending。
 */
export const CURATED_TOOL_FACTS: ToolFactRecord[] = [
  {
    key: "opus.pro",
    name: "OpusClip",
    pricingModel: { value: "订阅+credits：Free/Starter/Pro/Business", status: "verified", sourceUrl: "https://www.opus.pro/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "Free $0，60 credits/月，月周期初重置、未用不结转", status: "verified", sourceUrl: "https://help.opus.pro/docs/article/plans-and-credits", sourceType: "official_help", verifiedAt: "2027-01-02", detail: { resetCycle: "monthly", requiresCard: null, basis: "official" } },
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
    freeQuota: { value: "Basic $0：500 credits/月、10分钟 Studio 视频或配音/月，免信用卡，Syren 视频≤3分钟带水印", status: "verified", sourceUrl: "https://www.synthesia.io/pricing", sourceType: "official_pricing", verifiedAt: "2027-01-02", detail: { resetCycle: "monthly", requiresCard: false, basis: "official" } },
    startingPrice: { value: { amountMinor: 1900, currency: "USD", period: "month", basis: "Starter 常规价 $19/mo（首月促销$9、年付折$14 均为限时口径，不作起步价）" }, status: "verified", sourceUrl: "https://www.synthesia.io/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: { value: "allowed", status: "verified", sourceUrl: "https://www.synthesia.io/features/ai-voice-generator/chinese", sourceType: "official_product", verifiedAt: "2026-12-16", note: "可商用须合条款；stock avatar 视频不得用于付费推广/广告，custom avatar 不受此限。据官方条款、以原文为准" },
    chineseSupport: { value: "140+语言与声音，有 Chinese TTS 产品页", status: "verified", sourceUrl: "https://www.synthesia.io/features/ai-voice-generator/chinese", sourceType: "official_product", verifiedAt: "2026-12-16" },
    watermarkExport: { value: "Basic 带 Synthesia logo/水印；Starter 起去 logo、无水印", status: "verified", sourceUrl: "https://www.synthesia.io/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
  },
  // —— 轮次10扩容第一批（2026-12-16 官网核验记录转录，verify-a/c）：
  // 只入官网原文可证字段；官网内部口径冲突字段降 pending 并注明冲突，
  // 不整表照抄。key 与 pricing-overrides 同键法（host）。
  {
    key: "pictory.ai",
    name: "Pictory",
    pricingModel: { value: "订阅+AI credits/分钟额度：Free trial/Starter/Professional/Teams/Enterprise", status: "verified", sourceUrl: "https://pictory.ai/pricing/", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "14天免费试用：300 credits（至多10分钟）、3个视频、单视频≤5分钟、免信用卡，下载带水印", status: "verified", sourceUrl: "https://pictory.ai/pricing/", sourceType: "official_pricing", verifiedAt: "2027-01-02", detail: { resetCycle: "once", requiresCard: false, basis: "official" } },
    startingPrice: { value: { amountMinor: 2500, currency: "USD", period: "month", basis: "Starter 年付折月 $25/mo（月付 $29/mo），至多30分钟/月" }, status: "verified", sourceUrl: "https://pictory.ai/pricing/", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://pictory.ai/text-to-video", sourceType: "official_product", verifiedAt: "2026-12-16", note: "视频含素材库 stock/图片/音乐 cleared for commercial use，自有上传素材权利自负；试用档商用范围官网未单独明示。据官网、以原文为准" },
    chineseSupport: { value: "Premium（ElevenLabs）声音语言含 Chinese；170+声音/29+语言", status: "verified", sourceUrl: "https://pictory.ai/blog/product-update-brand-kit", sourceType: "official_product", verifiedAt: "2026-12-16" },
    watermarkExport: { value: "试用含 Pictory branding、720p；付费档无 branding、1080p", status: "verified", sourceUrl: "https://pictory.ai/pricing/", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
  },
  {
    key: "invideo.io",
    name: "InVideo",
    pricingModel: { value: "订阅按席位+credits：Starter/Plus/Max/Enterprise，credits 不结转", status: "verified", sourceUrl: "https://invideo.io/pricing/", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "Free $0，credits 官网帮助页仅标 Limited、未给具体数；免费额度达上限后等下周重置", status: "verified", sourceUrl: "https://invideo.io/help/billing/plan-limits/", sourceType: "official_help", verifiedAt: "2027-01-02", detail: { resetCycle: "weekly", requiresCard: null, basis: "official" } },
    startingPrice: { value: { amountMinor: 2000, currency: "USD", period: "month", basis: "Starter 常规价 $20/席/月（帮助页口径）；定价页年付促销折 $10/席/月不作常规起步价" }, status: "verified", sourceUrl: "https://invideo.io/help/billing/subscriptions-and-refunds/", sourceType: "official_help", verifiedAt: "2026-12-16" },
    cnAvailability: pending("条款称免费功能可能仅在部分地区/限时提供，可用地区清单未声明"),
    commercialUse: { value: "allowed", status: "verified", sourceUrl: "https://invideo.io/terms-of-service/", sourceType: "official_terms", verifiedAt: "2026-12-16", note: "条款授予对 Outputs 的永久、全球、免版税使用/复制/分发/商业化许可，受 Licensed Content 条款限制；无付费档输出可能带水印或使用限制。据官方条款、以原文为准" },
    chineseSupport: pending("所查官网页未逐项声明中文支持"),
    watermarkExport: { value: "无付费档生成输出可能带可见水印/使用限制、不得擅自去除；各档水印/分辨率细节官网未明示", status: "verified", sourceUrl: "https://invideo.io/terms-of-service/", sourceType: "official_terms", verifiedAt: "2026-12-16" },
  },
  {
    key: "captions.ai",
    name: "Captions",
    pricingModel: { value: "订阅+credits：Free/Max/Frontier", status: "verified", sourceUrl: "https://captions.ai/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: pending("官网口径冲突：定价页 AI credits 标 None，帮助中心称 60–200 lifetime credits 不刷新，待实测复核"),
    startingPrice: { value: { amountMinor: 2999, currency: "USD", period: "month", basis: "Max $29.99/mo（500 credits/月、2席）；USD、按所在地计税、仅反映 iOS 计划价" }, status: "verified", sourceUrl: "https://captions.ai/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("可用地区清单官网未声明，不推断直连"),
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://captions.ai/tools/prompt-to-video", sourceType: "official_product", verifiedAt: "2026-12-16", note: "官网称订阅含全部创作的完整商用权；免费档商用范围所查页未明示。据官网、以原文为准" },
    chineseSupport: { value: "字幕语言含 Cantonese、Chinese (simplified)、Chinese (traditional)；字幕100+语言", status: "verified", sourceUrl: "https://captions.ai/help/docs/captions", sourceType: "official_help", verifiedAt: "2026-12-16" },
    watermarkExport: pending("官网口径冲突：帮助中心称 Free 导出无水印，更新页称免费用户可带 Captions 水印导出，待实测复核"),
  },
  {
    key: "descript.com",
    name: "Descript",
    pricingModel: { value: "免费档+按人订阅：Hobbyist/Creator/Business/Enterprise", status: "verified", sourceUrl: "https://www.descript.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "Free $0：1 media hour/月、100 AI credits（一次性）、导出720p带水印、无需信用卡", status: "verified", sourceUrl: "https://www.descript.com/lp/audio-transcription", sourceType: "official_product", verifiedAt: "2027-01-02", note: "重置周期指 media hour 月额度；100 AI credits 为一次性，见文案", detail: { resetCycle: "monthly", requiresCard: false, basis: "official" } },
    startingPrice: { value: { amountMinor: 1600, currency: "USD", period: "month", basis: "Hobbyist $16/人/月为年付展示价（官网标注较月付省至多35%）；月付价官网所读页未明示" }, status: "verified", sourceUrl: "https://www.descript.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: pending("所查定价/产品页未明示输出商用授权条款"),
    chineseSupport: pending("官网称 Business translate/dub 30+ languages，未逐项点名中文"),
    watermarkExport: { value: "Hobbyist 导出1080p无水印、Creator 4K无水印；Free 720p，水印官网所读页未明示", status: "verified", sourceUrl: "https://www.descript.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
  },
  {
    key: "pika.art",
    name: "Pika",
    pricingModel: { value: "免费档+订阅+credit packs 充值", status: "verified", sourceUrl: "https://pika.art/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "Free $0：每月 credits 为 0、仅靠 credit packs 生成；导出无水印", status: "verified", sourceUrl: "https://pika.art/pricing", sourceType: "official_pricing", verifiedAt: "2027-01-02", detail: { resetCycle: "unknown", requiresCard: null, basis: "official" } },
    startingPrice: { value: { amountMinor: 1000, currency: "USD", period: "month", basis: "Starter 月付 $10/月（年付折 $8/月、$96/年），600 credits/月" }, status: "verified", sourceUrl: "https://pika.art/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://pika.art/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16", note: "对比表与 FAQ 明示 Starter 起含 commercial license；Free 商用官网两处口径冲突（页首卡片与对比表不一致），待复核。据官网、以原文为准" },
    chineseSupport: pending("所查官网页未逐项声明中文支持"),
    watermarkExport: { value: "全档导出无水印（对比表与 FAQ 明示，含 Free）；导出分辨率限制官网所读页未明示", status: "verified", sourceUrl: "https://pika.art/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
  },
  {
    key: "d-id.com",
    name: "D-ID",
    pricingModel: { value: "订阅按分钟/credits：Trial/Lite/Pro/Advanced/Enterprise，1 credit 至多15秒视频、分钟不累积", status: "verified", sourceUrl: "https://www.d-id.com/pricing/studio/", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: pending("14天免费试用额度官网口径冲突：博客称含3分钟用量，帮助中心另有 unlimited use 表述，待复核"),
    startingPrice: pending("定价页核验时未呈现价格数字，博客数字不作定价页证据，待人工复核结算页"),
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://help.d-id.com/hc/en-us/articles/31350883819537-What-are-the-copyright-and-commercial-use-rights-for-my-videos", sourceType: "official_help", verifiedAt: "2026-12-16", note: "Trial/Lite/Build 仅个人使用；Pro/Advanced/Enterprise/Launch/Scale 可商用（广告/营销/商务内容）。据官方帮助、以原文为准" },
    chineseSupport: { value: "克隆声音多语含 Chinese；官网称120+语言，主生成语言清单未逐项核到中文", status: "verified", sourceUrl: "https://help.d-id.com/hc/en-us/articles/30706505397137-How-do-I-clone-my-voice", sourceType: "official_help", verifiedAt: "2026-12-16" },
    watermarkExport: { value: "Trial 全屏水印；Trial/Lite 带 D-ID logo 水印；Pro/Advanced 带 generic AI 水印；Enterprise 可定制 AI 水印但不可去除", status: "verified", sourceUrl: "https://www.d-id.com/faqs/", sourceType: "official_help", verifiedAt: "2026-12-16" },
  },
  // —— 轮次11扩容第二批·国产组（2026-12-16 官网核验记录转录，verify-b）：
  // 只入官网原文可证字段；API 按秒/按次计费三款（通义万相/智谱清影/腾讯混元）
  // 与 schema 周期枚举冲突，暂不入表待扩 schema；海螺价格冲突、必剪/度加
  // 证据不足不入。地区可用官网未点名，一律 pending，不由中文站推断。
  {
    key: "vidu.com",
    name: "Vidu",
    pricingModel: { value: "订阅+积分：免费版/标准版/专业版/旗舰版，积分仅付费用户可购、不可兑换会员/转赠/提现", status: "verified", sourceUrl: "https://www.vidu.com/zh/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16", note: "证据为 vidu.com 定价页；vidu.cn 国内站口径未核，不混用" },
    freeQuota: { value: "免费版 $0/月：Q4 模型 540P 消耗 2 积分/秒、免费创建 10 个主体；登录赠送积分数额官网未明示", status: "verified", sourceUrl: "https://www.vidu.com/zh/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    startingPrice: { value: { amountMinor: 825, currency: "USD", period: "month", basis: "标准版限时活动价 $8.25/月（划线 $10）、按年支付 $99、800 积分/月；下单前以结算页为准", promo: true }, status: "verified", sourceUrl: "https://www.vidu.com/zh/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-21" },
    cnAvailability: pending("官网未声明可用地区清单，不推断直连"),
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://www.vidu.com/zh/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16", note: "定价页付费档权益列「生成内容可商用」；免费版是否含商用官网未明示。据官网、以原文为准" },
    chineseSupport: { value: "官网有 /zh/ 中文定价页", status: "verified", sourceUrl: "https://www.vidu.com/zh/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    watermarkExport: { value: "付费档对比表列「无水印下载」；免费版水印情况官网未明示", status: "verified", sourceUrl: "https://www.vidu.com/zh/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
  },
  {
    key: "klingai.com",
    name: "可灵AI",
    pricingModel: { value: "会员订阅+灵感值：黄金/铂金/钻石/黑钻等档，连续包年/包季/包月", status: "verified", sourceUrl: "https://klingai.com/app/membership", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: pending("会员页对比表有「每日免费灵感值」行，非会员列数值核验时未完整呈现，不写数额"),
    startingPrice: { value: { amountMinor: 5800, currency: "CNY", period: "month", basis: "黄金会员续费价 ¥58/月（试用7天后自动续费、首月 ¥46、首购优惠仅1次），660 灵感值/月" }, status: "verified", sourceUrl: "https://klingai.com/app/membership", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: { value: "direct", status: "verified", sourceUrl: "https://apps.apple.com/cn/app/%E5%8F%AF%E7%81%B5ai-ai%E5%9B%BE%E7%89%87-%E8%A7%86%E9%A2%91%E5%88%9B%E4%BD%9C%E5%B7%A5%E5%85%B7/id6670396916", sourceType: "official_product", verifiedAt: "2026-12-17", note: "中国区 App Store 可下载（提供者北京快手科技有限公司、0 CNY、简体中文），国内站 klingai.com 人民币会员口径；证据层级为官方渠道上架+国内站销售，其他地区官网未公布，不推导功能完整度" },
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://klingai.com/app/membership", sourceType: "official_pricing", verifiedAt: "2026-12-16", note: "会员权益列「生成内容可商用」；非会员商用范围所查页未明示。据官网、以原文为准" },
    chineseSupport: { value: "官网中文会员页与中文用户政策页", status: "verified", sourceUrl: "https://klingai.com/docs/user-policy", sourceType: "official_terms", verifiedAt: "2026-12-16" },
    watermarkExport: { value: "会员作品去品牌水印；非会员或未经书面许可不得擅自去除/篡改品牌水印", status: "verified", sourceUrl: "https://klingai.com/docs/user-policy", sourceType: "official_terms", verifiedAt: "2026-12-16" },
  },
  {
    key: "jimeng.jianying.com",
    name: "即梦AI",
    pricingModel: { value: "会员订阅+积分：基础会员含每月 725 积分（活动页口径）", status: "verified", sourceUrl: "https://jimeng.jianying.com/tools/jimeng-monthly-membership", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "提供免费试用积分，具体数量因账号和地区而异（官网 FAQ）；新客任务最高 235 积分为 14 天活动口径，非长期额度", status: "verified", sourceUrl: "https://jimeng.jianying.com/tools/seedance-2-0", sourceType: "official_product", verifiedAt: "2026-12-16" },
    startingPrice: { value: { amountMinor: 3300, currency: "CNY", period: "month", basis: "基础会员连续包月首月活动价 ¥33（低至4.8折、可随时取消）；续费价活动页未完整呈现，下单前以结算页为准", promo: true }, status: "verified", sourceUrl: "https://jimeng.jianying.com/tools/jimeng-monthly-membership", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: { value: "direct", status: "verified", sourceUrl: "https://apps.apple.com/cn/app/%E5%8D%B3%E6%A2%A6ai-%E6%8A%96%E9%9F%B3%E6%97%97%E4%B8%8Bai%E5%9B%BE%E7%89%87%E5%92%8C%E8%A7%86%E9%A2%91%E5%B7%A5%E5%85%B7/id6503676563", sourceType: "official_product", verifiedAt: "2026-12-17", note: "中国区 App Store 可下载（提供者深圳市脸萌科技有限公司、免费+人民币内购、简体中文），国内站 jimeng.jianying.com 人民币会员口径；证据层级为官方渠道上架+国内站销售，其他地区官网未公布" },
    commercialUse: { value: "allowed", status: "verified", sourceUrl: "https://jimeng.jianying.com/tools/seedance-2-0", sourceType: "official_product", verifiedAt: "2026-12-16", note: "官网 FAQ：遵守服务协议及适用规则前提下可用于商品展示、品牌广告和商业内容创作；参考图片/音乐/肖像/商标等素材须自有权利或取得授权。据官网、以原文为准" },
    chineseSupport: { value: "官网中文产品页，含中文提示词示例", status: "verified", sourceUrl: "https://jimeng.jianying.com/tools/seedance-2-0", sourceType: "official_product", verifiedAt: "2026-12-16" },
    watermarkExport: pending("所查官网页未声明水印/导出限制"),
  },
  {
    key: "pixverse.ai",
    name: "PixVerse",
    pricingModel: { value: "订阅+Credits：Daily Credits 每日 00:00 UTC 刷新当日过期，Membership Credits 每30天刷新，Bonus Credits 不过期", status: "verified", sourceUrl: "https://app.pixverse.ai/subscribe", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: pending("可登录领取 Daily Credits、可用 free Credits 体验，具体数额官网未明示"),
    startingPrice: pending("订阅页列 Standard 96/Pro 288/Premium 576/Ultra 1788 USD 但未标计费周期，不写为月价/年价，待结算页复核"),
    cnAvailability: pending("官网未声明可用地区清单，不推断直连"),
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://pixverse.ai/en/terms-of-paid-service", sourceType: "official_terms", verifiedAt: "2026-12-16", note: "付费服务下自研模型 outputs 可 unrestricted commercial use（不得开发竞争产品/服务）；第三方模型受其提供方规则约束、素材权利须自备。据官方条款、以原文为准" },
    chineseSupport: pending("所查为英文官网页，未逐项声明中文支持"),
    watermarkExport: { value: "订阅会员无水印下载、最高 4K；无订阅不可去水印，其他方式生成默认带水印", status: "verified", sourceUrl: "https://app.pixverse.ai/subscribe", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
  },
  // —— 轮次16扩容第三批·超级羊毛最小实验第一切片（2026-12-16 官网核验）：
  // 13→21 条。30 为上限非凑数目标（轮次16反证线）：官网未公布额度数字/
  // 未点名中文/地区者一律 pending，不用第三方填充。ElevenLabs 官网抓取被
  // 拦截、必剪/度加/通义万相/智谱清影无官网原文，本批不入。
  {
    key: "runwayml.com",
    name: "Runway",
    pricingModel: { value: "freemium+订阅积分：Free/Standard/Pro/Max/Team", status: "verified", sourceUrl: "https://app.runwayml.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "Free 一次性 125 credits，不刷新、不过期、不可买积分，限部分模型、5GB 存储", status: "verified", sourceUrl: "https://help.runwayml.com/hc/en-us/articles/50404627334547-Free-plan-details", sourceType: "official_help", verifiedAt: "2027-01-02", detail: { resetCycle: "once", requiresCard: null, basis: "official" } },
    startingPrice: { value: { amountMinor: 1500, currency: "USD", period: "month", basis: "Standard 月付 $15/月（年付折 $12/月），625 credits/月" }, status: "verified", sourceUrl: "https://app.runwayml.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: { value: "allowed", status: "verified", sourceUrl: "https://help.runwayml.com/hc/en-us/articles/18927776141715-Usage-rights", sourceType: "official_help", verifiedAt: "2026-12-16", note: "官网称产出可商用变现（含 YouTube/产品广告），未按档位限制。据官网、以原文为准" },
    chineseSupport: pending("所查官网页未点名中文"),
    watermarkExport: { value: "Free 生成视频带 Runway 水印；Standard 起无水印", status: "verified", sourceUrl: "https://help.runwayml.com/hc/en-us/articles/50404627334547-Free-plan-details", sourceType: "official_help", verifiedAt: "2026-12-16" },
  },
  {
    key: "lumalabs.ai",
    name: "Luma",
    pricingModel: { value: "订阅积分制（Dream Machine/Ray2 已弃用，现 Ray3.2）", status: "verified", sourceUrl: "https://lumalabs.ai/llm-info", sourceType: "official_product", verifiedAt: "2026-12-16" },
    freeQuota: pending("官网定价页无 Free 档，仅称各档含 free trial credits，未给额度数字"),
    startingPrice: { value: { amountMinor: 3000, currency: "USD", period: "month", basis: "Plus 月付 $30/月（年付折 $25/月、$300/年），10,000 credits" }, status: "verified", sourceUrl: "https://lumalabs.ai/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://lumalabs.ai/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16", note: "Plus 起列 Commercial use；免费试用额度商用官网未声明。据官网、以原文为准" },
    chineseSupport: pending("所查官网页未点名中文"),
    watermarkExport: pending("所查官网定价页未声明水印规则"),
  },
  {
    key: "hailuoai.video",
    name: "Hailuo AI",
    pricingModel: { value: "freemium+订阅积分，另售积分 $1/70 credits", status: "verified", sourceUrl: "https://hailuoai.video/doc/payment-policy.html", sourceType: "official_terms", verifiedAt: "2026-12-16", note: "证据为国际站付款政策页（页标注更新 2025-07-14，时效偏旧）；中文站口径未核，不混用" },
    freeQuota: { value: "新用户一次性欢迎积分包，发放后 3 天过期；额度数字官网条款未写", status: "verified", sourceUrl: "https://hailuoai.video/doc/payment-policy.html", sourceType: "official_terms", verifiedAt: "2026-12-16" },
    startingPrice: { value: { amountMinor: 1499, currency: "USD", period: "month", basis: "Standard $14.99/月，1,000 credits/月（条款页口径，更新 2025-07-14，下单前以结算页为准）" }, status: "verified", sourceUrl: "https://hailuoai.video/doc/payment-policy.html", sourceType: "official_terms", verifiedAt: "2026-12-16" },
    cnAvailability: pending("本条目为国际站 hailuoai.video，官网未声明可用地区；国内版海螺AI为另一入口（中国区 App Store id6742046771、hailuoai.com），账号/价格口径不混用，不推断国际站直连"),
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://hailuoai.video/doc/payment-policy.html", sourceType: "official_terms", verifiedAt: "2026-12-16", note: "付费订阅期生成并下载的内容含商用权；免费产出商用未声明。据官网、以原文为准" },
    chineseSupport: pending("国际站条款未点名中文支持"),
    watermarkExport: { value: "免费下载带水印；Standard 起无水印下载", status: "verified", sourceUrl: "https://hailuoai.video/doc/payment-policy.html", sourceType: "official_terms", verifiedAt: "2026-12-16" },
  },
  {
    key: "capcut.com",
    name: "CapCut",
    pricingModel: { value: "freemium+订阅（AI credits）", status: "verified", sourceUrl: "https://www.capcut.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16", note: "证据为 CapCut 国际版；剪映国内版未核，不合并" },
    freeQuota: { value: "Free $0：免费模板+基础剪辑工具；AI credits 额度官网未列", status: "verified", sourceUrl: "https://www.capcut.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    startingPrice: { value: { amountMinor: 1999, currency: "USD", period: "month", basis: "个人档 Pro $19.99/月，1,200 AI credits/月、1TB；团队档 $12.49/月/席为席位口径不混；计划可用性随地区/平台变化" }, status: "verified", sourceUrl: "https://www.capcut.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网称计划可用性随地区/平台变化，可用地区清单未声明"),
    commercialUse: { value: "separate_license", status: "verified", sourceUrl: "https://www.capcut.com/clause/material-license-agreement", sourceType: "official_terms", verifiedAt: "2026-12-16", note: "素材分非商用与带 commercial use 标记的双用途素材，混用非商用素材则整片仅限非商用，授权按每次导出计；付费档不等于素材可商用。据官网、以原文为准" },
    chineseSupport: pending("所查 CapCut 官网页未点名中文"),
    watermarkExport: pending("所查官网定价页未声明免费导出水印规则"),
  },
  {
    key: "heygen.com",
    name: "HeyGen",
    pricingModel: { value: "freemium+订阅积分", status: "verified", sourceUrl: "https://www.heygen.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "Free $0：3 条视频/月、每条≤1分钟、带水印、免信用卡", status: "verified", sourceUrl: "https://www.heygen.com/pricing", sourceType: "official_pricing", verifiedAt: "2027-01-02", detail: { resetCycle: "monthly", requiresCard: false, basis: "official" } },
    startingPrice: { value: { amountMinor: 2900, currency: "USD", period: "month", basis: "Creator 月付 $29/月（年付折 $24/月），600 credits/月" }, status: "verified", sourceUrl: "https://www.heygen.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://help.heygen.com/en/articles/8300187-heygen-terms-and-conditions", sourceType: "official_terms", verifiedAt: "2026-12-16", note: "付费档/API 产出可商用，Free 产出仅个人非商用且升级不追溯授权。据官网、以原文为准" },
    chineseSupport: pending("官网只写语言总数（Free 30+/Creator 175+），未点名中文"),
    watermarkExport: { value: "Free 带水印；Creator 起去 HeyGen 品牌标识", status: "verified", sourceUrl: "https://www.heygen.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
  },
  {
    key: "krea.ai",
    name: "Krea",
    pricingModel: { value: "freemium+订阅 compute units", status: "verified", sourceUrl: "https://www.krea.ai/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "Free $0：100 compute units/天、免信用卡；不含全部视频模型与商用许可", status: "verified", sourceUrl: "https://www.krea.ai/pricing", sourceType: "official_pricing", verifiedAt: "2027-01-02", detail: { resetCycle: "daily", requiresCard: false, basis: "official" } },
    startingPrice: { value: { amountMinor: 900, currency: "USD", period: "month", basis: "Basic 月付 $9/月（年付折 $5.25/月），5,000 units/月；美元标价、折扣前" }, status: "verified", sourceUrl: "https://www.krea.ai/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://www.krea.ai/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16", note: "Basic 起含商用许可（营销/广告/产品/客户工作）；Free 不含。据官网、以原文为准" },
    chineseSupport: pending("所查官网页未点名中文"),
    watermarkExport: pending("所查官网定价页未声明水印规则"),
  },
  {
    key: "magnific.com",
    name: "Magnific (formerly Freepik)",
    pricingModel: { value: "freemium+订阅积分", status: "verified", sourceUrl: "https://www.magnific.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    freeQuota: { value: "免费档自有模型 AI 生图≤20张/天、素材下载10/天、无积分余额；视频免费额度官网未给，不写成视频免费", status: "verified", sourceUrl: "https://www.magnific.com/ai/docs/plans-and-pricing", sourceType: "official_help", verifiedAt: "2027-01-02", detail: { resetCycle: "daily", requiresCard: null, basis: "official" } },
    startingPrice: { value: { amountMinor: 2000, currency: "USD", period: "month", basis: "Premium 月付 $20/月（年付折 $14.50/月），20,000 credits/月；价格不含 VAT/本地税" }, status: "verified", sourceUrl: "https://www.magnific.com/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://www.magnific.com/ai/docs/plans-and-pricing", sourceType: "official_help", verifiedAt: "2026-12-16", note: "Free 仅个人使用且须署名，Premium 起含商用许可。据官网、以原文为准" },
    chineseSupport: pending("所查官网页未点名中文"),
    watermarkExport: pending("所查官网页未声明水印；免费档署名要求不等于水印，不混"),
  },
  {
    key: "filmora.wondershare.com",
    name: "Wondershare Filmora",
    pricingModel: { value: "免费版+年付订阅/买断，AI Credits 单独计量", status: "verified", sourceUrl: "https://filmora.wondershare.com/product-facts.html", sourceType: "official_product", verifiedAt: "2026-12-16" },
    freeQuota: { value: "免费桌面版基础剪辑，AI Credits 为 None", status: "verified", sourceUrl: "https://filmora.wondershare.com/product-facts.html", sourceType: "official_product", verifiedAt: "2026-12-16" },
    startingPrice: { value: { amountMinor: 4999, currency: "USD", period: "year", basis: "Basic 年付 Windows $49.99/年（macOS $69.99/年），美国价不含税、无 AI Credits" }, status: "verified", sourceUrl: "https://filmora.wondershare.com/product-facts.html", sourceType: "official_product", verifiedAt: "2026-12-16" },
    cnAvailability: pending("官网未声明可用地区，不推断直连"),
    commercialUse: { value: "separate_license", status: "verified", sourceUrl: "https://filmora.wondershare.com/product-facts.html", sourceType: "official_product", verifiedAt: "2026-12-16", note: "多数创意素材可商用但须逐项看 Commercially available/Non-Commercial Use 标签，且软件许可须允许该用途。据官网、以原文为准" },
    chineseSupport: pending("官网只写语音转文字/文字转语音语言总数，未点名中文"),
    watermarkExport: { value: "免费桌面版导出带 Filmora 水印，无水印导出须付费许可", status: "verified", sourceUrl: "https://filmora.wondershare.com/product-facts.html", sourceType: "official_product", verifiedAt: "2026-12-16" },
  },
  {
    key: "create.wan.video",
    name: "通义万相 Wan（国际站）",
    pricingModel: { value: "freemium+订阅积分（Free/Pro/Premium）；购买仅适用于 create.wan.video，API 另购", status: "verified", sourceUrl: "https://create.wan.video/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-17", note: "证据为国际站定价页；国内站人民币定价未核，不混用" },
    freeQuota: { value: "Free $0：同时提交1个视频、1张图片，每日签到领免费积分（积分数量官网未公布）", status: "verified", sourceUrl: "https://create.wan.video/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-17" },
    startingPrice: { value: { amountMinor: 1000, currency: "USD", period: "month", basis: "Pro 月付 $10/月（年付折 $5/月），300 credits/月，官网称最高约60个视频" }, status: "verified", sourceUrl: "https://create.wan.video/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-17" },
    cnAvailability: pending("国际站未声明可用地区；国内站为另一入口，账号/支付口径未核，不推断"),
    commercialUse: pending("定价页只写付费档去水印下载，未声明生成内容商用授权，不由去水印推断可商用"),
    chineseSupport: pending("所查国际站定价页未点名中文支持范围"),
    watermarkExport: { value: "Pro/Premium 含去水印下载；Free 水印规则定价页未明示", status: "verified", sourceUrl: "https://create.wan.video/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-17" },
  },
  {
    key: "bcut.bilibili.cn",
    name: "必剪",
    pricingModel: { value: "免费下载（iOS/Android/Windows/macOS）；官网未列付费档或会员价", status: "verified", sourceUrl: "https://bcut.bilibili.cn", sourceType: "official_product", verifiedAt: "2026-12-17" },
    freeQuota: { value: "中国区 App Store 标免费（0 CNY），未列 App 内购买；官网未公布额度数字", status: "verified", sourceUrl: "https://apps.apple.com/cn/app/id1299589486", sourceType: "official_product", verifiedAt: "2026-12-17" },
    startingPrice: pending("官网未公布付费档价格，不填 0 冒充起步价"),
    cnAvailability: { value: "direct", status: "verified", sourceUrl: "https://apps.apple.com/cn/app/id1299589486", sourceType: "official_product", verifiedAt: "2026-12-17", note: "中国区 App Store 可下载、官网 .cn 域名并公示 ICP 备案；其他地区官网未公布" },
    commercialUse: pending("官网与商店页未公布模板/音乐/字体等素材商用授权，免费下载不等于素材可商用"),
    chineseSupport: { value: "简体中文和繁体中文（App Store 语言栏）", status: "verified", sourceUrl: "https://apps.apple.com/cn/app/id1299589486", sourceType: "official_product", verifiedAt: "2026-12-17" },
    watermarkExport: pending("所查官网与商店页未声明导出水印规则"),
  },
  {
    key: "aigc.baidu.com",
    name: "度加创作工具",
    pricingModel: { value: "部分服务免费+积分消耗制（任务免费领积分/付费购买积分包）", status: "verified", sourceUrl: "https://aigc.baidu.com/agreement", sourceType: "official_terms", verifiedAt: "2026-12-17", note: "Web 端具体积分包价格官网公开页未公布；App 内购买为另一口径不混用" },
    freeQuota: { value: "可通过任务免费领积分；免费积分数额官网公开页未公布", status: "verified", sourceUrl: "https://aigc.baidu.com/agreement", sourceType: "official_terms", verifiedAt: "2026-12-17" },
    startingPrice: pending("Web 端积分包价格官网未公布，不以 App 内购买价冒充"),
    cnAvailability: { value: "direct", status: "verified", sourceUrl: "https://aigc.baidu.com/agreement", sourceType: "official_terms", verifiedAt: "2026-12-17", note: "协议适用中国法律、功能需登录百度账号；大陆以外可用范围官网未公布" },
    commercialUse: { value: "separate_license", status: "verified", sourceUrl: "https://aigc.baidu.com/agreement", sourceType: "official_terms", verifiedAt: "2026-12-17", note: "协议以非商业目的使用为限，商业活动须百度事先书面授权；生成内容商用边界据协议原文、以原文为准" },
    chineseSupport: { value: "简体中文（App Store 语言栏含简体中文和英语，官网与协议为中文）", status: "verified", sourceUrl: "https://aigc.baidu.com", sourceType: "official_product", verifiedAt: "2026-12-17" },
    watermarkExport: pending("所查官网与协议未声明导出水印规则"),
  },
  // —— 轮次18扩容第四批·国产API/剪辑组（2026-12-17 官网核验）：24→27 条。
  // API 按次/按秒计费与 startingPrice 周期枚举（month/year/one_time）冲突，
  // 起步价降 pending 并在 pricingModel 写明单价口径，不把按次价冒充月价。
  // ElevenLabs 官网抓取被拦截、零字段可入，本批不入、不以第三方填充。
  {
    key: "bigmodel.cn",
    name: "智谱清影（智谱AI开放平台）",
    pricingModel: { value: "API按量计费、视频按次：CogVideoX-2 0.5元/次、CogVideoX-3 1元/次", status: "verified", sourceUrl: "https://docs.bigmodel.cn/cn/guide/start/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-17" },
    freeQuota: { value: "CogVideoX-Flash 视频生成免费；额度上限/并发官网定价页未公布", status: "verified", sourceUrl: "https://docs.bigmodel.cn/cn/guide/start/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-17" },
    startingPrice: pending("API按次计费（最低0.5元/次）与月/年/买断周期枚举冲突，不冒充订阅起步价；单价见 pricingModel"),
    cnAvailability: { value: "direct", status: "verified", sourceUrl: "https://docs.bigmodel.cn/cn/terms/user-agreement", sourceType: "official_terms", verifiedAt: "2026-12-17", note: "协议主体为北京智谱华章科技股份有限公司、国内站 bigmodel.cn；大陆以外可用范围官网未公布" },
    commercialUse: { value: "paid_only", status: "verified", sourceUrl: "https://docs.bigmodel.cn/cn/terms/user-agreement", sourceType: "official_terms", verifiedAt: "2026-12-17", note: "非付费功能仅限非商业个人研究学习，付费功能支付对价后按授权商用；免费 CogVideoX-Flash 生成不可商用。据协议原文、以原文为准" },
    chineseSupport: { value: "官网文档/定价/协议均为中文", status: "verified", sourceUrl: "https://docs.bigmodel.cn/cn/guide/start/pricing", sourceType: "official_pricing", verifiedAt: "2026-12-17" },
    watermarkExport: pending("所查定价页与协议未声明水印规则"),
  },
  {
    key: "tongyi.aliyun.com",
    name: "通义万相（百炼API）",
    pricingModel: { value: "百炼API按量计费、按视频秒数×分辨率：wan2.5-t2v-preview 中国（北京）480P 0.3元/秒、720P 0.6元/秒、1080P 1元/秒（该模型口径，非全系列最低价断言）", status: "verified", sourceUrl: "https://help.aliyun.com/en/model-studio/wan2-5-t2v", sourceType: "official_pricing", verifiedAt: "2026-12-17", note: "消费端 tongyi.aliyun.com/wanxiang 定价未读到，不混用；与国际站 create.wan.video 为不同入口" },
    freeQuota: { value: "首次开通百炼发放各模型新人免费额度，有效期90天、仅华北2（北京）地域、需实名；当前 Wan 具体免费秒数官网未保证", status: "verified", sourceUrl: "https://help.aliyun.com/zh/model-studio/new-free-quota", sourceType: "official_help", verifiedAt: "2026-12-17" },
    startingPrice: pending("API按秒计费与月/年/买断周期枚举冲突，不冒充订阅起步价；单价见 pricingModel"),
    cnAvailability: { value: "direct", status: "verified", sourceUrl: "https://help.aliyun.com/en/model-studio/wan2-5-t2v", sourceType: "official_pricing", verifiedAt: "2026-12-17", note: "官网点名 China (Beijing) 地域定价；其他地区口径未核" },
    commercialUse: { value: "allowed", status: "verified", sourceUrl: "https://terms.alicdn.com/legal-agreement/terms/common_platform_service/20230728213935489/20230728213935489.html", sourceType: "official_terms", verifiedAt: "2026-12-17", note: "合成内容知识产权归用户，对外商业化须自担评估并确保输入输出合法；禁转售模型或用输出训练竞品。据协议原文、以原文为准" },
    chineseSupport: { value: "官网中文帮助页（百炼免费额度页）", status: "verified", sourceUrl: "https://help.aliyun.com/zh/model-studio/new-free-quota", sourceType: "official_help", verifiedAt: "2026-12-17" },
    watermarkExport: pending("所查官网页未声明导出水印；协议对用户发布非真实信息的标识义务不等于平台水印，不混"),
  },
  {
    key: "capcut.cn",
    name: "剪映（国内版）",
    pricingModel: { value: "免费基础+会员订阅（VIP/SVIP/AI Ultra，连续包月/包年）+云盘包+积分；具体收费以购买界面标价为准", status: "verified", sourceUrl: "https://www.capcut.cn/", sourceType: "official_product", verifiedAt: "2026-12-17", note: "证据为国内版官网与会员协议；与 CapCut 国际版 capcut.com 为不同条目，不合并" },
    freeQuota: { value: "普通账号有免费云空间，容量以产品界面公示为准；免费AI额度官网未公布", status: "verified", sourceUrl: "https://www.capcut.cn/", sourceType: "official_product", verifiedAt: "2026-12-17" },
    startingPrice: pending("官网未公布会员金额、协议称以购买界面标价为准，不以第三方价格填充，待客户端购买页实测"),
    cnAvailability: { value: "direct", status: "verified", sourceUrl: "https://www.capcut.cn/", sourceType: "official_product", verifiedAt: "2026-12-17", note: "素材许可限中国大陆地区合法使用、主体为深圳市脸萌科技有限公司；大陆以外官网未公布" },
    commercialUse: { value: "separate_license", status: "verified", sourceUrl: "https://sf1-cdn-tos.douyinstatic.com/obj/ies-hotsoon-draft/vco/f72e9cd9-cc19-4db7-ba74-0794833ce854.html", sourceType: "official_terms", verifiedAt: "2026-12-17", note: "未标记素材仅个人非商业，带商业/商用标记素材才授有限商业用途，混合使用按最小授权。据素材许可原文、以原文为准" },
    chineseSupport: { value: "中文官网", status: "verified", sourceUrl: "https://www.capcut.cn/", sourceType: "official_product", verifiedAt: "2026-12-17" },
    watermarkExport: pending("所查官网与协议未声明导出水印规则，第三方说法冲突不采信"),
  },
  // —— 轮次38扩容第五批·国内入口组（2026-12-17 官网核验，#844）：
  // 27→30 条、cnAvailability=direct 7→10。只入官网原文可证字段；
  // 海螺网页价/免费额度、Vidu 国内定价页 JS 正文未取得原文者一律 pending，
  // 不用第三方数字填充，不借国际站口径。direct 证据范围逐条写明。
  {
    key: "hailuoai.com",
    name: "海螺AI（国内版）",
    pricingModel: { value: "免费服务+付费订阅会员（基础/标准/尊享等）+贝壳积分包内购；订阅贝壳按月发放、每次有效期一个月", status: "verified", sourceUrl: "https://hailuoai.com/video/doc/zh/payment-policy.html", sourceType: "official_terms", verifiedAt: "2026-12-17", note: "证据为国内版付费服务协议与中国区 App Store；与国际站 hailuoai.video 为不同条目，不合并" },
    freeQuota: pending("有免费服务（用户协议2.5），免费贝壳数/额度只在 JS 定价页或登录后展示，未取得官网原文，不采信第三方说法"),
    startingPrice: { value: { amountMinor: 6500, currency: "CNY", period: "month", basis: "基础会员-月度 ¥65.00 为中国区 iOS 内购口径（年度 ¥619.00）；hailuoai.com 网页端会员价未取得官网原文，网页价与 iOS 价是否一致未核，下单前以结算页为准" }, status: "verified", sourceUrl: "https://apps.apple.com/cn/app/%E6%B5%B7%E8%9E%BAai-%E8%A7%86%E9%A2%91%E5%88%9C%E4%BD%9C%E5%B7%A5%E5%85%B7/id6742046771", sourceType: "official_product", verifiedAt: "2026-12-17" },
    cnAvailability: { value: "direct", status: "verified", sourceUrl: "https://apps.apple.com/cn/app/%E6%B5%B7%E8%9E%BAai-%E8%A7%86%E9%A2%91%E5%88%9C%E4%BD%9C%E5%B7%A5%E5%85%B7/id6742046771", sourceType: "official_product", verifiedAt: "2026-12-17", note: "中国区 App Store 正式上架（提供者上海极智无界科技有限公司、人民币内购），用户协议主体同为该公司、签订地上海市徐汇区、适用中华人民共和国法律；证据层级为官方渠道上架+国内主体协议，不证明所有网络环境连通性" },
    commercialUse: pending("国内版协议未见「付费可商用」明示：使用许可为个人非商业、输出权益归用户两口径并存，商用授权范围无法由原文确证，不移植国际站口径"),
    chineseSupport: { value: "简体中文、繁体中文、英语（App Store 语言栏）；官网与协议为中文", status: "verified", sourceUrl: "https://apps.apple.com/cn/app/%E6%B5%B7%E8%9E%BAai-%E8%A7%86%E9%A2%91%E5%88%9C%E4%BD%9C%E5%B7%A5%E5%85%B7/id6742046771", sourceType: "official_product", verifiedAt: "2026-12-17" },
    watermarkExport: { value: "默认对所有生成内容添加显式+隐式 AI 生成标识，未经书面同意不得遮挡/删除标识与水印；付费会员去水印权益官网未取得原文", status: "verified", sourceUrl: "https://hailuoai.com/video/doc/zh/user-agreement.html", sourceType: "official_terms", verifiedAt: "2026-12-17", note: "AI 合成标识（法规要求）与品牌水印为两回事，不混" },
  },
  {
    key: "vidu.cn",
    name: "Vidu（国内版）",
    pricingModel: { value: "套餐制（个人版/企业版）；具体档位、积分与月/年付口径官网定价页正文未取得，不写 freemium/订阅+积分", status: "verified", sourceUrl: "https://www.vidu.cn", sourceType: "official_product", verifiedAt: "2026-12-17", note: "证据为 vidu.cn 官网首页；与 vidu.com 海外站美元定价为不同口径，不混用" },
    freeQuota: pending("国内站免费积分/赠送额度无官网原文（定价页 JS 渲染未取得正文），第三方说法冲突且多源自 vidu.com 口径，不填充"),
    startingPrice: pending("国内站档位金额/币种/周期待官网定价页原文；第三方转述数字不作证据，开放平台 API 积分单价不误作 C 端起价"),
    cnAvailability: { value: "direct", status: "verified", sourceUrl: "https://platform.vidu.cn/vidu-stream/doc/user-policy", sourceType: "official_terms", verifiedAt: "2026-12-17", note: "国内域名 vidu.cn 门户+开放平台协议主体北京生成无界科技有限公司+实名手机号/身份证注册+适用中华人民共和国大陆地区法律；证据范围为面向大陆的官方服务入口，大陆网络直连可达性与人民币支付通道未实测、官网原文未取得" },
    commercialUse: pending("C 端免费/付费档商用权益未取得官网原文；开放平台 API 协议「可为商业目的使用」仅覆盖 API 口径，不平移 C 端，不借 vidu.com 条款"),
    chineseSupport: { value: "中文官网界面、中文开放平台文档与协议、微信群入口；中文客服与中文提示词理解官网未明示", status: "verified", sourceUrl: "https://www.vidu.cn", sourceType: "official_product", verifiedAt: "2026-12-17" },
    watermarkExport: pending("C 端各档水印/去水印权益在定价页正文，未取得原文；开放平台深度合成标识义务为合规标识、非品牌水印，不替代填写"),
  },
  {
    key: "hunyuan.tencent.com",
    name: "腾讯混元",
    pricingModel: { value: "腾讯云 API 按量付费（后付费日结+预付费资源包）：原平台生文刊例 Hunyuan-a13b 输入0.5元、输出2元/百万tokens，生图后付费0.5元/张（示例口径）；新购已迁移 TokenHub，现价待官方页复核", status: "verified", sourceUrl: "https://main.qcloudimg.com/raw/document/product/pdf/1729_105924_cn.pdf", sourceType: "official_pricing", verifiedAt: "2026-12-17", note: "hunyuan.tencent.com 为模型家族展示站、无消费者订阅价，本条按混元大模型+腾讯云 API 接入口径；不混混元AI视频独立站与开源权重许可证口径" },
    freeQuota: { value: "首次开通一次性免费资源包（有效期1年）：生文指定模型共享100万tokens、Hunyuan-embedding 另100万tokens；混元生图50次、文生图轻量版50次；开通需腾讯云实名认证", status: "verified", sourceUrl: "https://main.qcloudimg.com/raw/document/product/pdf/1729_105924_cn.pdf", sourceType: "official_pricing", verifiedAt: "2026-12-17" },
    startingPrice: pending("API按token/张按量计费与月/年/买断周期枚举冲突，不冒充订阅起步价；单价见 pricingModel，且新购已迁移 TokenHub"),
    cnAvailability: { value: "direct", status: "verified", sourceUrl: "https://hunyuan.tencent.com", sourceType: "official_product", verifiedAt: "2026-12-17", note: "国内官方中文站+腾讯云人民币计费+文档版权主体腾讯云计算（北京）有限责任公司+算法备案公示；仅证明大陆官方入口与人民币 API 售卖口径，不保证每个模型/地域均可开通" },
    commercialUse: pending("已读官方页仅生图「有权自主处理生成图像」，全模态（生文/视频/3D）商用授权未明示、服务条款全文未取得，不外推，开源权重协议不适用于 API 口径"),
    chineseSupport: { value: "官方定位中文理解与创作；生图中文语义理解，翻译模型支持中文/繁体/粤语", status: "verified", sourceUrl: "https://main.qcloudimg.com/raw/document/product/pdf/1729_97729_cn.pdf", sourceType: "official_product", verifiedAt: "2026-12-17" },
    watermarkExport: { value: "混元生图默认带 AI 生成标识、显式水印内容可调整，不得去除标识冒充人为制作；生文/视频导出标识规则未取得官方原文", status: "verified", sourceUrl: "https://main.qcloudimg.com/raw/document/product/pdf/1729_106035_cn.pdf", sourceType: "official_help", verifiedAt: "2026-12-17", note: "仅生图口径，不外推全模态" },
  },
];

export function findCuratedToolFacts(key: string): ToolFactRecord | null {
  return CURATED_TOOL_FACTS.find((r) => r.key === key) ?? null;
}

export interface ToolFactFieldSummary {
  field: string;
  verifiedFresh: number;
  verifiedStale: number;
  pending: number;
  unavailable: number;
}

export interface ToolFactsSummary {
  records: number;
  fields: ToolFactFieldSummary[];
  /** 全部 verified 字段中最早/最晚核验日期；无 verified 时 null。不报伪精确统计。 */
  oldestVerifiedAt: string | null;
  newestVerifiedAt: string | null;
  /** 任一字段已过期（stale）的记录 key，复核队列入口。 */
  staleRecordKeys: string[];
}

/**
 * 事实层聚合摘要（战略轮次15）：供聚合页/复核队列消费的纯函数。
 * 依据轮次15知识线：先建保鲜监测再扩量——扩容前必须能一眼看出
 * 每字段新鲜/过期/待核验分布与最旧核验日期，过期面不藏。
 * 只计数不推断：pending 不算覆盖，stale 不算新鲜。
 */
export function summarizeToolFacts(
  records: ToolFactRecord[] = CURATED_TOOL_FACTS,
  now: Date = new Date(),
): ToolFactsSummary {
  const fields = TOOL_FACT_FIELDS.map((field) => {
    const s: ToolFactFieldSummary = { field, verifiedFresh: 0, verifiedStale: 0, pending: 0, unavailable: 0 };
    for (const r of records) {
      const fact = r[field as keyof ToolFactRecord] as ToolFact<unknown>;
      if (fact.status === "verified") {
        if (isToolFactStale(field, fact, now)) s.verifiedStale += 1;
        else s.verifiedFresh += 1;
      } else if (fact.status === "pending") s.pending += 1;
      else s.unavailable += 1;
    }
    return s;
  });
  let oldest: string | null = null;
  let newest: string | null = null;
  const staleRecordKeys: string[] = [];
  for (const r of records) {
    let hasStale = false;
    for (const field of TOOL_FACT_FIELDS) {
      const fact = r[field as keyof ToolFactRecord] as ToolFact<unknown>;
      if (fact.status === "verified" && fact.verifiedAt) {
        if (!oldest || fact.verifiedAt < oldest) oldest = fact.verifiedAt;
        if (!newest || fact.verifiedAt > newest) newest = fact.verifiedAt;
        if (isToolFactStale(field, fact, now)) hasStale = true;
      }
    }
    if (hasStale) staleRecordKeys.push(r.key);
  }
  return { records: records.length, fields, oldestVerifiedAt: oldest, newestVerifiedAt: newest, staleRecordKeys };
}
