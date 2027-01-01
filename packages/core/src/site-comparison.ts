/**
 * 跨站对照：纯函数组装（Batch 4 Phase 1 第 1 项）。
 *
 * 只接 plain 数据（Site + 收藏备注/标签），不碰仓储、不发请求、不调 LLM：
 * REST（GET /api/compare）与 MCP（compare_sites）各自取数后共用这一份组装，
 * 两端不再复制维度逻辑。
 *
 * 七个维度（设计 §3.1 六维 + P2-2 价格数值格）：
 *   pricing     计费方式：site_facets.pricing，中文 label 走 getFacetOptionLabel；
 *               `unknown` 如实显示“未标注”，不推断。
 *   price       价格数值：用户手工填写或官方页抓取的 site_prices 记录；
 *               四件套（金额/货币/周期/核实日期）缺一件不出数值，pricing
 *               定性档照旧兜底；90 天标 stale、180 天降级 expired（见
 *               getPriceStaleness / priceCell）；不参与任何排序、打分、推荐。
 *   platform    支持平台：site_facets.platform（多值，中文 label 数组）。
 *   form        形态：site_facets.form（多值，中文 label 数组）。
 *   maintenance 是否还在维护：Site.health.lastCheckedAt + ok；
 *               “未验证”只能看 lastCheckedAt == null——health_ok 为 NULL 时
 *               ok 会折为 false，与巡检失败不可区分，绝不能用 ok === false 推断。
 *               来源标注“健康巡检”+时间戳。
 *   note        我的备注：favorites.note 原文（U-7 公开模式 favorite 为
 *               null 时为空，绝不借用任何人的收藏内容）。
 *   migration   迁移成本：用户填写；第一期无独立字段，来源为用户备注/标签
 *               （有备注用备注原文，无备注用标签）；两者都空则留空标“未验证”，不编造。
 *   rank        分类内名次（U-7）：调用方按热度分（trendScore，近 7 天点击
 *               与收藏衰减）在分类可见站内算好传入；没算则留空。
 *   favorites   收藏量（U-7）：全站收藏计数；0 是真实数据，未计数才留空。
 *   tags        标签（U-7）：site.tags 原文。
 *   summary     简介要点（U-7）：site.description 原文，不改写、不生成
 *               优缺点；空简介留空。
 *
 * 每个格子 `{ value, source, verified, verifiedAt }`：缺失时 value 为 null、
 * verified 为 false、verifiedAt 为 null，前端据此渲染“未验证”。不设 winner、
 * 不排名、不打分。
 */
import { getFacetOptionLabel } from "./facets.ts";
import { isBotBlockedHealthRecord } from "./probe-policy.ts";
import { siteDedupeKey, type Site } from "./types.ts";
import {
  findCuratedToolFacts,
  FREE_QUOTA_RESET_LABELS,
  isToolFactStale,
  type ToolFact,
} from "./tool-facts.ts";

/** 对照表里的一个格子：值 + 来源 + 是否已验证 + 来源数据的核实时间（毫秒戳）。 */
export interface ComparisonCell {
  value: string | string[] | null;
  source: string;
  verified: boolean;
  verifiedAt: number | null;
  /** 仅 maintenance 格：健康巡检原始时间戳（与 verifiedAt 相同，单独列出供调用方直接取用）。 */
  lastCheckedAt?: number | null;
  /**
   * 仅 price 格：90–180 天未核实的“可能过期”标记（verified 仍为 true）。
   * expired（>180 天）时 verified 为 false、stale 不置位，值仍保留供灰显。
   */
  stale?: boolean;
  /** 仅 price 格：该价格的官方定价页 URL（有它前端才启用“从官方定价页抓取”）。 */
  sourceUrl?: string | null;
  /**
   * 仅 price 格：编辑表单回填用的原始记录字段（快照冻结时一并存下，
   * 值与 value 里的格式化串同源，不另作他用）。
   */
  amountMinor?: number;
  currency?: string;
  period?: string;
  freeTierLimit?: string | null;
}

/** 一站的对照行：十一个维度各一格（Phase 1 六格 + P2-2 价格数值格 + U-7 公开四格）。 */
export interface SiteComparisonItem {
  siteId: string;
  title: string;
  url: string;
  pricing: ComparisonCell;
  platform: ComparisonCell;
  form: ComparisonCell;
  maintenance: ComparisonCell;
  note: ComparisonCell;
  migration: ComparisonCell;
  price: ComparisonCell;
  /** U-7：分类内名次（热度分在分类可见站内排名，调用方算好传入）。 */
  rank: ComparisonCell;
  /** U-7：全站收藏量（favorites 表计数，0 是真实数据）。 */
  favorites: ComparisonCell;
  /** U-7：站点标签（site.tags 原文）。 */
  tags: ComparisonCell;
  /** U-7：简介要点（site.description 原文，空则为空）。 */
  summary: ComparisonCell;
  /** 战略轮次26：tool-facts 核验五格（免费额度/国内可用/商用/中文/水印导出），未命中或 pending 为空。 */
  freeQuota: ComparisonCell;
  /** 2027-01-02：免费额度重置周期/绑卡（结构化 detail），无 detail 为空。 */
  freeQuotaReset: ComparisonCell;
  cnAvailability: ComparisonCell;
  commercialUse: ComparisonCell;
  chineseSupport: ComparisonCell;
  watermarkExport: ComparisonCell;
}

/** 价格数值记录的 plain 形态（store 的 SitePriceRecord 的对照子集，不依赖 store 包）。 */
export interface SitePriceEntry {
  amountMinor: number;
  currency: string;
  period: string;
  freeTierLimit: string | null;
  sourceType: "manual" | "official_scrape";
  sourceUrl: string | null;
  verifiedAt: number;
}

/** 组装所需的收藏侧 plain 数据（FavoriteRecord 的对照子集，不依赖 store 包）。 */
export interface SiteComparisonFavorite {
  siteId: string;
  note: string | null;
  tags: string[] | null;
  updatedAt: number;
}

export interface SiteComparisonInput {
  site: Site;
  /**
   * 调用者的收藏侧数据。U-7 公开模式传 null：note/migration 两格为空，
   * 其余公开维度照常组装——公开模式绝不借用任何人的收藏内容。
   */
  favorite: SiteComparisonFavorite | null;
  /** 本站的价格数值记录（无记录传 null/undefined → price 格“未验证”）。 */
  price?: SitePriceEntry | null;
  /** U-7：分类内名次（调用方按热度分在分类可见站内算好）；不传 → rank 格为空。 */
  categoryRank?: { rank: number; total: number } | null;
  /** U-7：全站收藏量（调用方计数）；不传 → favorites 格为空。0 是真实数据。 */
  favoriteCount?: number | null;
}

const FACET_SOURCE = "站点分面";
const NOTE_SOURCE = "我的备注";
const HEALTH_SOURCE = "健康巡检";
const PRICE_MANUAL_SOURCE = "手工填写";
const PRICE_SCRAPE_SOURCE = "官方定价页";
const RANK_SOURCE = "热度分排名（近 7 天点击与收藏）";
const FAVORITES_SOURCE = "收藏记录";
const TAGS_SOURCE = "站点标签";
const SUMMARY_SOURCE = "站点简介";
const TOOL_FACTS_SOURCE = "官网核验（tool-facts）";

/** 价格过期三档（Batch 4 Phase 2 P2-2，服务端算，REST / MCP / 快照三端一致）。 */
export type PriceStaleness = "fresh" | "stale" | "expired";

export const PRICE_FRESH_DAYS = 90;
export const PRICE_STALE_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 价格核实新鲜度：age ≤ 90 天 → fresh；90 天 < age ≤ 180 天 → stale；
 * age > 180 天 → expired。边界锁：90 天整 = fresh，180 天整 = stale，
 * 180 天 +1ms = expired。now 默认 Date.now()，测试可注入。
 */
export function getPriceStaleness(verifiedAt: number, now: number = Date.now()): PriceStaleness {
  const age = now - verifiedAt;
  if (age <= PRICE_FRESH_DAYS * DAY_MS) return "fresh";
  if (age <= PRICE_STALE_DAYS * DAY_MS) return "stale";
  return "expired";
}

const PRICE_CURRENCY_SYMBOLS: Record<string, string> = {
  CNY: "¥",
  USD: "$",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
  HKD: "HK$",
  AUD: "A$",
  CAD: "C$",
  SGD: "S$",
  KRW: "₩",
};

/** 无小数位货币（最小单位即本位）：金额不除以 100。 */
const PRICE_ZERO_DECIMAL_CURRENCIES = new Set(["JPY", "KRW"]);

const PRICE_PERIOD_SUFFIXES: Record<string, string> = {
  month: "/月",
  year: "/年",
  once: "/次",
  usage: "/用量",
};

/** 金额格式化：去尾零（1990 → 19.9，2000 → 20，1999 → 19.99）。 */
function formatPriceAmount(amountMinor: number, currency: string): string {
  if (PRICE_ZERO_DECIMAL_CURRENCIES.has(currency)) return String(amountMinor);
  const major = amountMinor / 100;
  return Number.isInteger(major) ? String(major) : major.toFixed(2).replace(/0$/, "");
}

/**
 * 价格数值格式化（core 纯函数，三端共用，不在前端各写一份）：
 * 例：`¥19.9/月 · 免费档100次/月`。未列出的货币走 currency 代码本身。
 */
export function formatSitePrice(entry: SitePriceEntry): string {
  const symbol = PRICE_CURRENCY_SYMBOLS[entry.currency] ?? entry.currency;
  const suffix = PRICE_PERIOD_SUFFIXES[entry.period] ?? "";
  const base = `${symbol}${formatPriceAmount(entry.amountMinor, entry.currency)}${suffix}`;
  const freeTier = entry.freeTierLimit?.trim();
  return freeTier ? `${base} · 免费档${freeTier}` : base;
}

/**
 * 价格数值格：四件套（amount / currency / period / verifiedAt）缺一件
 * → 不出价格格（未验证），`pricing` 定性档照旧兜底。
 * fresh → verified: true；stale → verified: true + stale: true；
 * expired → verified: false，值仍保留（灰显用），source 与 verifiedAt 保留。
 */
function priceCell(price: SitePriceEntry | null | undefined, now: number): ComparisonCell {
  const source = price?.sourceType === "official_scrape" ? PRICE_SCRAPE_SOURCE : PRICE_MANUAL_SOURCE;
  if (
    !price ||
    !Number.isFinite(price.amountMinor) ||
    !price.currency?.trim() ||
    !price.period?.trim() ||
    !Number.isFinite(price.verifiedAt)
  ) {
    return { value: null, source, verified: false, verifiedAt: null, sourceUrl: price?.sourceUrl ?? null };
  }
  const staleness = getPriceStaleness(price.verifiedAt, now);
  const detail = {
    amountMinor: price.amountMinor,
    currency: price.currency,
    period: price.period,
    freeTierLimit: price.freeTierLimit,
  };
  if (staleness === "expired") {
    return {
      value: formatSitePrice(price),
      source,
      verified: false,
      verifiedAt: price.verifiedAt,
      sourceUrl: price.sourceUrl,
      ...detail,
    };
  }
  return {
    value: formatSitePrice(price),
    source,
    verified: true,
    verifiedAt: price.verifiedAt,
    ...(staleness === "stale" ? { stale: true } : {}),
    sourceUrl: price.sourceUrl,
    ...detail,
  };
}

// 未验证的空格子：值为空、verified 为 false
function unverifiedCell(source: string): ComparisonCell {
  return { value: null, source, verified: false, verifiedAt: null };
}

// 计费方式格：unknown/缺失如实显示“未标注”；其余取分面 label，verified 取站点更新时间
function pricingCell(site: Site): ComparisonCell {
  const raw = site.facets?.pricing?.map((v) => v.trim().toLowerCase()).filter(Boolean) ?? [];
  const value = raw[0];
  // unknown / 缺失都如实显示“未标注”：pricing 是 derivePricing 保证每站必有的
  // 数据完备性标记，unknown = 尚未核实标注，不是“免费”。
  if (!value || value === "unknown") {
    return { value: getFacetOptionLabel("pricing", "unknown"), source: FACET_SOURCE, verified: false, verifiedAt: null };
  }
  // 分面没有独立的核实时间戳：取站点记录最后更新时间作来源日期。
  return { value: getFacetOptionLabel("pricing", value), source: FACET_SOURCE, verified: true, verifiedAt: site.updatedAt };
}

// 多值分面格（支持平台/产品形态）：值为空时返回未验证格
function multiFacetCell(site: Site, key: "platform" | "form"): ComparisonCell {
  const values = site.facets?.[key]?.map((v) => v.trim().toLowerCase()).filter(Boolean) ?? [];
  if (values.length === 0) return unverifiedCell(FACET_SOURCE);
  return {
    value: values.map((v) => getFacetOptionLabel(key, v)),
    source: FACET_SOURCE,
    verified: true,
    verifiedAt: site.updatedAt,
  };
}

// 维护状态格：只信 lastCheckedAt；从未巡检或被 WAF 拦截时返回未验证格
function maintenanceCell(site: Site): ComparisonCell {
  const lastCheckedAt = site.health?.lastCheckedAt ?? null;
  if (lastCheckedAt == null) {
    // 从未巡检过：verified 只能看 lastCheckedAt，ok 此时恒为 false（NULL 折叠），
    // 绝不能据此写成“已停更”或“不可达”。
    return { value: null, source: HEALTH_SOURCE, verified: false, verifiedAt: null, lastCheckedAt: null };
  }
  if (isBotBlockedHealthRecord(site.health?.error)) {
    // WAF/风控拦截（U-13）：站点在线但拒绝巡检抓取，本次没取到内容。
    // ok=false 在这里是“拒绝我们”，不是“站点已死”——写成已核实的“不可达”
    // 会把活站判死；按未验证处理（与 verify.ts 手动验证口径一致），
    // lastCheckedAt 保留，供调用方知道“上次试过是在何时”。
    return { value: null, source: HEALTH_SOURCE, verified: false, verifiedAt: null, lastCheckedAt };
  }
  return {
    value: site.health?.ok ? "可达" : "不可达",
    source: HEALTH_SOURCE,
    verified: true,
    verifiedAt: lastCheckedAt,
    lastCheckedAt,
  };
}

// 备注格：无备注返回未验证格
function noteCell(favorite: SiteComparisonFavorite | null): ComparisonCell {
  const note = favorite?.note?.trim() ? favorite.note : null;
  if (!note) return unverifiedCell(NOTE_SOURCE);
  return { value: note, source: NOTE_SOURCE, verified: true, verifiedAt: favorite!.updatedAt };
}

// 迁移成本格：无独立字段，备注原文优先、标签次之；两者都空返回未验证格
function migrationCell(favorite: SiteComparisonFavorite | null): ComparisonCell {
  // 第一期无独立字段：迁移成本只能来自用户自己写的东西（备注原文优先，标签次之）。
  // 两者都空就留空标“未验证”——没有可验证的迁移信息时，宁可空着也不编造。
  // U-7 公开模式 favorite 为 null：同样留空，绝不借用任何人的收藏内容。
  const note = favorite?.note?.trim() ? favorite.note : null;
  if (note) return { value: note, source: NOTE_SOURCE, verified: true, verifiedAt: favorite!.updatedAt };
  const tags = (favorite?.tags ?? []).map((t) => t.trim()).filter(Boolean);
  if (tags.length > 0) return { value: tags, source: "我的标签", verified: true, verifiedAt: favorite!.updatedAt };
  return unverifiedCell(NOTE_SOURCE);
}

/**
 * U-7 分类内名次格：名次由调用方按热度分算好；没算（null）就留空，不编造。
 * verifiedAt 为 null：名次是请求时聚合、没有独立核实时间戳，不编造日期
 * （也避免响应体每请求漂移打穿 etag 缓存）。
 */
function rankCell(categoryRank: { rank: number; total: number } | null | undefined): ComparisonCell {
  if (!categoryRank || !Number.isFinite(categoryRank.rank) || !Number.isFinite(categoryRank.total)) {
    return unverifiedCell(RANK_SOURCE);
  }
  return {
    value: `第 ${categoryRank.rank} 名（共 ${categoryRank.total} 站）`,
    source: RANK_SOURCE,
    verified: true,
    verifiedAt: null,
  };
}

/** U-7 收藏量格：全站收藏计数；0 是真实数据出值，未计数（null）才留空。verifiedAt 同 rank 口径。 */
function favoritesCell(favoriteCount: number | null | undefined): ComparisonCell {
  if (favoriteCount == null || !Number.isFinite(favoriteCount)) {
    return unverifiedCell(FAVORITES_SOURCE);
  }
  return { value: String(Math.max(0, Math.trunc(favoriteCount))), source: FAVORITES_SOURCE, verified: true, verifiedAt: null };
}

/** U-7 标签格：站点标签原文数组；无标签留空。 */
function tagsCell(site: Site): ComparisonCell {
  const tags = (site.tags ?? []).map((t) => String(t).trim()).filter(Boolean);
  if (tags.length === 0) return unverifiedCell(TAGS_SOURCE);
  return { value: tags, source: TAGS_SOURCE, verified: true, verifiedAt: site.updatedAt };
}

/** U-7 简介要点格：简介原文（不改写、不生成优缺点）；空简介留空。 */
function summaryCell(site: Site): ComparisonCell {
  const description = site.description?.trim() ? site.description.trim() : null;
  if (!description) return unverifiedCell(SUMMARY_SOURCE);
  return { value: description, source: SUMMARY_SOURCE, verified: true, verifiedAt: site.updatedAt };
}


const CN_LABELS: Record<string, string> = {
  direct: "国内可直连",
  needs_proxy: "需特殊网络环境",
  blocked: "国内不可用",
  unknown: "官网未声明",
};
const COMMERCIAL_LABELS: Record<string, string> = {
  allowed: "可商用",
  paid_only: "付费后可商用",
  not_allowed: "不可商用",
  separate_license: "需单独授权",
  undeclared: "官网未声明",
};

/**
 * 战略轮次26：对比页接核验事实层。按站点 URL 键命中 tool-facts
 * （与详情页 toolFactsOf 同键法）；未命中/pending/unavailable 一律空值
 * 未验证，绝不推断。verified 出值+核验日期+来源链接；超 TTL 标 stale
 * 降级（verified 保留、前端灰显，与 price 格口径一致）。不打分不排名。
 */
function toolFactCell(
  site: Site,
  field: "freeQuota" | "cnAvailability" | "commercialUse" | "chineseSupport" | "watermarkExport",
  now: number,
): ComparisonCell {
  const key = siteDedupeKey(site.url ?? "");
  const host = key.split(/[/?]/)[0] ?? "";
  const record = key
    ? (findCuratedToolFacts(key) ?? (host && host !== key ? findCuratedToolFacts(host) : null))
    : null;
  const fact = record?.[field] as ToolFact<unknown> | undefined;
  if (!fact || fact.status !== "verified" || fact.value == null) {
    return unverifiedCell(TOOL_FACTS_SOURCE);
  }
  const raw = String(fact.value);
  const value =
    field === "cnAvailability"
      ? (CN_LABELS[raw] ?? raw)
      : field === "commercialUse"
        ? (COMMERCIAL_LABELS[raw] ?? raw)
        : raw;
  return {
    value,
    source: TOOL_FACTS_SOURCE,
    verified: true,
    verifiedAt: fact.verifiedAt ? Date.parse(`${fact.verifiedAt}T00:00:00Z`) : null,
    stale: isToolFactStale(field, fact, new Date(now)) ? true : undefined,
    sourceUrl: fact.sourceUrl ?? null,
  };
}

/**
 * 2027-01-02 免费额度结构化一期：重置周期+绑卡格。只读 freeQuota.detail
 * （已核验结构），无 detail/未核验一律空值未验证，前端显「—」，不从文案猜。
 */
function freeQuotaResetCell(site: Site, now: number): ComparisonCell {
  const key = siteDedupeKey(site.url ?? "");
  const host = key.split(/[/?]/)[0] ?? "";
  const record = key
    ? (findCuratedToolFacts(key) ?? (host && host !== key ? findCuratedToolFacts(host) : null))
    : null;
  const fact = record?.freeQuota;
  if (!fact || fact.status !== "verified" || !fact.detail) {
    return unverifiedCell(TOOL_FACTS_SOURCE);
  }
  const card =
    fact.detail.requiresCard === false
      ? "免绑卡"
      : fact.detail.requiresCard === true
        ? "需绑卡"
        : "绑卡要求官网未明示";
  const basis = fact.detail.basis === "third-party" ? "（第三方口径）" : "";
  return {
    value: `${FREE_QUOTA_RESET_LABELS[fact.detail.resetCycle]} · ${card}${basis}`,
    source: TOOL_FACTS_SOURCE,
    verified: true,
    verifiedAt: fact.verifiedAt ? Date.parse(`${fact.verifiedAt}T00:00:00Z`) : null,
    stale: isToolFactStale("freeQuota", fact, new Date(now)) ? true : undefined,
    sourceUrl: fact.sourceUrl ?? null,
  };
}

/**
 * 按入参顺序组装对照行（调用方负责按请求 siteIds 顺序传入，并先做本人收藏校验）。
 * now 仅供测试注入过期边界，生产调用方不传（默认 Date.now()）。
 * 价格数值不参与任何排序、打分、推荐——本函数只拼格子。
 */
export function buildSiteComparison(items: SiteComparisonInput[], now: number = Date.now()): SiteComparisonItem[] {
  return items.map(({ site, favorite, price, categoryRank, favoriteCount }) => ({
    siteId: site.id,
    title: site.title,
    url: site.url,
    pricing: pricingCell(site),
    platform: multiFacetCell(site, "platform"),
    form: multiFacetCell(site, "form"),
    maintenance: maintenanceCell(site),
    note: noteCell(favorite),
    migration: migrationCell(favorite),
    price: priceCell(price, now),
    rank: rankCell(categoryRank),
    favorites: favoritesCell(favoriteCount),
    tags: tagsCell(site),
    summary: summaryCell(site),
    freeQuota: toolFactCell(site, "freeQuota", now),
    freeQuotaReset: freeQuotaResetCell(site, now),
    cnAvailability: toolFactCell(site, "cnAvailability", now),
    commercialUse: toolFactCell(site, "commercialUse", now),
    chineseSupport: toolFactCell(site, "chineseSupport", now),
    watermarkExport: toolFactCell(site, "watermarkExport", now),
  }));
}
