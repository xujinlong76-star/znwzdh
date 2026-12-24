/**
 * 站点决策数据（详情页首屏五件套 + 热度信号，U-4/U-8）。
 *
 * 全部信号来自站内真实数据，缺数据一律回 null/0 让前端明说，绝不编造：
 *  - 价格：facets.pricing 受控词（free/freemium/paid/open_source）；
 *    unknown 或缺失 = 尚未核实 → pricing null（前端显示「暂无价格信息」）。
 *    站内没有公开的结构化起步价（site_prices 是用户个人对照数据），
 *    这里只报付费模式档位，不 invent 金额。
 *  - 名次：分类内按公开列表同序（sort, trend_score, id）计算，
 *    与用户在分类页看到的顺序逐字一致；分位只在 total>=10 时给
 *    （小样本分位是假精确）。
 *  - 收藏量：favorites 表未删除行真实计数。
 *  - 健康与趋势：sites.health_* 即时状态 + health_checks 最近 30 次；
 *    历史不足 3 次趋势回 null（不造曲线）；从未巡检 ok 回 null。
 *  - 核验诚实标注（战略轮次4）：巡检结果带新鲜度分级（7 天 SLA，
 *    过期标 stale 不冒充当前状态）；价格档位是站内分面标注、无逐条
 *    核验日期，verifiedAt 明示 null、basis 明示来源，不冒充已核验。
 *  - 截图：screenshotKey 原样透传（当前无采集写入，绝大多数为 null，
 *    前端走「图标 + 暂无截图」真实占位）。
 *  - 核验事实（战略轮次8）：tool-facts 种子记录按站点 URL 键命中才透传
 *    逐字段信封（status/来源/核验日期/过期标记）；未命中回 null，
 *    前端不渲染核验区——无核验记录绝不冒充已核验。pending 字段
 *    value 恒 null、明示待核验，过期（TTL）标 stale 降级展示。
 *  - 全网知名度（战略轮次14）：popularity-data.json 五源合成排名档位
 *    （Top100/1千/1万/10万/100万/100万名外/无公开证据）分档透传，
 *    带数据日期、超 60 天标 stale；只报档位不报精确分，更不冒充
 *    月访问量（第三方流量估算误差大、口径易误读，见轮次14报告）。
 *    未命中数据文件回 null，不显示人气信号。
 */
import {
  CONTROLLED_FACETS,
  TOOL_FACT_FIELDS,
  findCuratedToolFacts,
  isToolFactStale,
  siteDedupeKey,
  toolVerificationLevel,
  type Site,
  type ToolFact,
  type ToolVerificationLevel,
} from "@navhub/core";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AppContext } from "./context.ts";
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

/** 巡检新鲜度：fresh=SLA 内，stale=已过期（结果仅供参考），unchecked=从未巡检 */
export type HealthFreshness = "fresh" | "stale" | "unchecked";

export interface SiteDecision {
  pricing: {
    value: string;
    label: string;
    /** 逐条核验时间戳（ms）；站内分面标注无核验日期时为 null，不冒充已核验 */
    verifiedAt: number | null;
    /** 标注依据：site_facet=站内分面标注（非官网逐条核验） */
    basis: "site_facet";
  } | null;
  categoryRank: { rank: number; total: number; percentile: number | null } | null;
  favoritesCount: number;
  health: {
    ok: boolean | null;
    httpStatus: number | null;
    latencyMs: number | null;
    lastCheckedAt: number | null;
    /** 距上次巡检的毫秒数；从未巡检为 null，未来时间戳按 0 计（时钟偏差不报负龄） */
    checkedAgeMs: number | null;
    freshness: HealthFreshness;
    checks: number;
    okRate: number | null;
    trend: "stable" | "flaky" | "down" | null;
  };
  screenshotKey: string | null;
  visitCount: number;
  /** 逐字段核验事实（tool-facts 种子命中才有）；未命中 null，不冒充已核验 */
  toolFacts: SiteToolFacts | null;
  /** 全网知名度档位（五源合成排名分档）；未命中数据文件 null，不冒充人气 */
  popularity: SitePopularity | null;
  /** 信任徽标：仅真实信号派生，无信号为空数组，绝不凑数/放宽口径 */
  trustBadges: TrustBadge[];
}

export interface TrustBadge {
  kind: "health_fresh" | "health_stable" | "verified_facts" | "popularity" | "favorites";
  label: string;
  evidence: string;
}

/** popularity 出信任徽标的强排名档（Top 100万内）；T6/T0/未知档一律不出 */
const POPULARITY_BADGE_TIERS = new Set(["T1_top100", "T2_top1k", "T3_top10k", "T4_top100k", "T5_top1m"]);

/**
 * 豆包单7/单8 复核的三处 star 增速异常仓库：只作内部异常标记，服务端
 * 单源拦截 popularity 徽标（详情与卡面同口径），绝不对外定性或羞辱。
 * 取证日期 2026-12-21。此前拦截只在未合入分支的客户端，可被绕过且与
 * 详情矛盾，2026-12-24 下沉至此（㉚链路核查 §3.1）。
 */
const INTERNAL_STAR_ANOMALY_REPOS: readonly string[] = [
  "github.com/farion1231/cc-switch",
  "github.com/thedotmack/claude-mem",
  "github.com/deepseek-ai/deepseek-harness",
];

function normalizeRepoKey(url?: string | null): string {
  const raw = (url ?? "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = u.pathname.toLowerCase().replace(/\.git$/, "").replace(/\/+$/, "");
    return `${host}${path}`;
  } catch {
    return raw.toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/\.git$/, "").replace(/\/+$/, "");
  }
}

/** 内部异常标记（仅内部判断用，绝不渲染成对外指控文案） */
export function isInternalTrustAnomalyRepo(url?: string | null): boolean {
  const key = normalizeRepoKey(url);
  if (!key) return false;
  return INTERNAL_STAR_ANOMALY_REPOS.some((repo) => key === repo || key.startsWith(`${repo}/`));
}

/**
 * 信任徽标派生（纯函数，服务端单源）：每枚都指得回真实字段；全0/过期/
 * 无证据一律不出徽标。详情（D3）与卡面（D1）同源不同密度——卡面走
 * cardTrustBadgesOf 子集，客户端只渲染不重算。siteUrl 供三仓拦截。
 */
export function trustBadgesOf(d: Omit<SiteDecision, "trustBadges">, siteUrl?: string | null): TrustBadge[] {
  const out: TrustBadge[] = [];
  if (d.health.ok === true && d.health.freshness === "fresh" && d.health.lastCheckedAt) {
    out.push({ kind: "health_fresh", label: "近期巡检可达", evidence: `lastCheckedAt=${new Date(d.health.lastCheckedAt).toISOString()}` });
  }
  // health_stable 同样须当前可达且巡检新鲜：陈旧巡检（stale）或当前已宕（ok=false）
  // 时历史 stable 不得出徽标，否则与宕机/过期状态并列误导。
  if (d.health.ok === true && d.health.freshness === "fresh" && d.health.trend === "stable" && d.health.checks >= TREND_MIN_CHECKS && d.health.okRate !== null) {
    out.push({ kind: "health_stable", label: "巡检稳定", evidence: `checks=${d.health.checks} okRate=${d.health.okRate}` });
  }
  // verified 须带可解析的 verifiedAt：无核验日期不算已核验（纵深防御，
  // 不只靠种子 validateToolFactRecord 守卫）。
  const verified = (d.toolFacts?.fields ?? []).filter(
    (f) => f.status === "verified" && !f.stale && f.verifiedAt !== null && Number.isFinite(Date.parse(f.verifiedAt)),
  );
  if (verified.length > 0) {
    out.push({ kind: "verified_facts", label: `${verified.length} 项事实已核验`, evidence: verified.map((f) => f.field).join(",") });
  }
  // popularity 徽标口径：仅强排名档 T1–T5（全球 Top 100万内）且数据未过期；
  // T6「100万名外」是弱排名、T0 无证据，均不出信任徽标（知名度块仍照常展示档位）。
  if (d.popularity && POPULARITY_BADGE_TIERS.has(d.popularity.tier) && !d.popularity.stale && !isInternalTrustAnomalyRepo(siteUrl)) {
    out.push({ kind: "popularity", label: d.popularity.bandLabel, evidence: `dataDate=${d.popularity.dataDate}` });
  }
  if (d.favoritesCount > 0) {
    out.push({ kind: "favorites", label: `${d.favoritesCount} 位用户收藏`, evidence: "favorites table count" });
  }
  return out;
}

/** 卡面（D1）徽标子集：只结论词。单次巡检 health_fresh 与收藏数不上卡。 */
const CARD_TRUST_BADGE_KINDS = new Set<TrustBadge["kind"]>(["health_stable", "verified_facts", "popularity"]);

/** 卡面徽标 = 详情徽标子集（同源保证：卡面 kind ⊆ 详情 kind） */
export function cardTrustBadgesOf(d: Omit<SiteDecision, "trustBadges">, siteUrl?: string | null): TrustBadge[] {
  return trustBadgesOf(d, siteUrl).filter((b) => CARD_TRUST_BADGE_KINDS.has(b.kind));
}

/** popularity 数据保鲜告警阈值：generatedAt 距今超 50 天须重建（60 天 stale 硬限前预警） */
export const POPULARITY_DATA_WARN_MS = 50 * 24 * 60 * 60 * 1000;

/** 数据文件是否已进入保鲜告警期（非法日期同样告警，不静默全灭） */
export function popularityDataWarning(generatedAt: string, now: Date = new Date()): boolean {
  const generatedMs = Date.parse(generatedAt);
  if (!Number.isFinite(generatedMs)) return true;
  return now.getTime() - generatedMs > POPULARITY_DATA_WARN_MS;
}

/**
 * 保鲜稳定前缀行（纯函数，线226 D6）：龄 ≤50 天回 null；>50 天
 * popularity-data-warning: generatedAt=<iso> ageDays=<floor>（超50天须重建，
 * 60天后徽标熄灭）；>60 天只打 popularity-data-stale: 一行替代 warning
 * （互斥不双行）；非法/缺失日期 warning 不静默。恰 50/60 天不触发（> 语义）。
 * /api/health warnings 与 scripts/check-popularity-freshness.mjs 同格式。
 */
export function popularityWarningLine(
  generatedAt: string | null | undefined,
  now: Date = new Date(),
): string | null {
  const generatedMs = typeof generatedAt === "string" ? Date.parse(generatedAt) : NaN;
  if (!Number.isFinite(generatedMs)) {
    return "popularity-data-warning: generatedAt=invalid ageDays=unknown（超50天须重建，60天后徽标熄灭）";
  }
  const ageMs = now.getTime() - generatedMs;
  const ageDays = Math.max(0, Math.floor(ageMs / (24 * 60 * 60 * 1000)));
  if (ageMs > POPULARITY_STALE_MS) {
    return `popularity-data-stale: generatedAt=${generatedAt} ageDays=${ageDays}（popularity 数据已过期、徽标熄灭，须重建）`;
  }
  if (ageMs > POPULARITY_DATA_WARN_MS) {
    return `popularity-data-warning: generatedAt=${generatedAt} ageDays=${ageDays}（超50天须重建，60天后徽标熄灭）`;
  }
  return null;
}

/**
 * popularity 数据保鲜访问器：复用 loadPopularityTiers 缓存（进程内不失效，
 * 数据更新靠 both 部署重启）。文件不可读/日期非法 → generatedAt=null、
 * ageDays=null、warning=true 不静默；ageDays=floor((now-generatedAt)/86400000)。
 */
export function popularityDataFreshness(now: Date = new Date()): {
  generatedAt: string | null;
  ageDays: number | null;
  warning: boolean;
  stale: boolean;
} {
  const data = loadPopularityTiers();
  const generatedMs = data ? Date.parse(data.generatedAt) : NaN;
  if (!data || !Number.isFinite(generatedMs)) {
    return { generatedAt: null, ageDays: null, warning: true, stale: false };
  }
  const ageMs = now.getTime() - generatedMs;
  return {
    generatedAt: data.generatedAt,
    ageDays: Math.max(0, Math.floor(ageMs / (24 * 60 * 60 * 1000))),
    warning: ageMs > POPULARITY_DATA_WARN_MS,
    stale: ageMs > POPULARITY_STALE_MS,
  };
}

/** 全网知名度透传形：只给档位与数据日期，不给精确分、不冒充访问量 */
export interface SitePopularity {
  tier: string;
  bandLabel: string;
  /** 数据文件生成日期 YYYY-MM-DD */
  dataDate: string;
  /** 数据超 60 天：展示须降级为「已过期，仅供参考」 */
  stale: boolean;
  basis: "public_rank_composite";
}

/** 核验事实单字段透传形：信封原样 + 服务端算好的过期标记 */
export interface SiteToolFactField {
  field: string;
  status: "verified" | "pending" | "unavailable";
  value: unknown;
  verifiedAt: string | null;
  sourceUrl: string | null;
  note: string | null;
  /** verified 但超 TTL：展示须降级为「已过期，待复核」 */
  stale: boolean;
}

export interface SiteToolFacts {
  level: ToolVerificationLevel;
  fields: SiteToolFactField[];
}

/**
 * 按站点 URL 命中 tool-facts 种子记录：先试 host+path 全键，
 * 再试 host 键（种子现为 host 键）。未命中回 null。
 */
export function toolFactsOf(site: Pick<Site, "url">, now: Date = new Date()): SiteToolFacts | null {
  const key = siteDedupeKey(site.url ?? "");
  if (!key) return null;
  const host = key.split(/[/?]/)[0] ?? "";
  const record = findCuratedToolFacts(key) ?? (host && host !== key ? findCuratedToolFacts(host) : null);
  if (!record) return null;
  return {
    level: toolVerificationLevel(record, now),
    fields: TOOL_FACT_FIELDS.map((field: string) => {
      const fact = record[field as keyof typeof record] as ToolFact<unknown>;
      return {
        field,
        status: fact.status,
        value: fact.value ?? null,
        verifiedAt: fact.verifiedAt ?? null,
        sourceUrl: fact.sourceUrl ?? null,
        note: fact.note ?? null,
        stale: isToolFactStale(field, fact, now),
      };
    }),
  };
}

const PRICING_LABELS: Record<string, string> = Object.fromEntries(
  (CONTROLLED_FACETS.find((f) => f.key === "pricing")?.options ?? [])
    .filter((o) => o.value !== "unknown")
    .map((o) => [o.value, o.label]),
);

/** 趋势判定需要的最少巡检次数：少于此数只报当前状态，不报趋势 */


export const TREND_MIN_CHECKS = 3;
/** 分位需要的最少分类站数 */
export const PERCENTILE_MIN_TOTAL = 10;
/** 可用性巡检新鲜度 SLA：超过 7 天未巡检，结果降级为 stale（战略审计数据标准） */
export const HEALTH_FRESHNESS_SLA_MS = 7 * 24 * 60 * 60 * 1000;

/** 新鲜度分级（纯函数）：未巡检=unchecked，SLA 内=fresh，超期=stale；未来时间戳按刚巡检计 */
export function healthFreshnessOf(
  lastCheckedAt: number | null,
  now: number = Date.now(),
): { freshness: HealthFreshness; checkedAgeMs: number | null } {
  if (lastCheckedAt === null) return { freshness: "unchecked", checkedAgeMs: null };
  const checkedAgeMs = Math.max(0, now - lastCheckedAt);
  return {
    freshness: checkedAgeMs <= HEALTH_FRESHNESS_SLA_MS ? "fresh" : "stale",
    checkedAgeMs,
  };
}

/** 知名度档位标签：与 popularity-data.json score_tier 同口径，分档不报精确分 */
export const POPULARITY_BAND_LABELS: Record<string, string> = {
  T1_top100: "全球网站排名 Top 100 档",
  T2_top1k: "全球网站排名 Top 1千 档",
  T3_top10k: "全球网站排名 Top 1万 档",
  T4_top100k: "全球网站排名 Top 10万 档",
  T5_top1m: "全球网站排名 Top 100万 档",
  T6_beyond1m: "全球网站排名 100万名外",
  T0_no_evidence: "暂无公开排名证据",
};
/** 知名度数据新鲜度上限：超 60 天降级（排名数据月度更新，过期不冒充当前） */
export const POPULARITY_STALE_MS = 60 * 24 * 60 * 60 * 1000;

/** 档位+生成日期 → 透传形（纯函数）；未知 tier 或日期非法回 null，不编造 */
export function popularityBandOf(
  tier: string,
  generatedAt: string,
  now: Date = new Date(),
): SitePopularity | null {
  const bandLabel = Object.hasOwn(POPULARITY_BAND_LABELS, tier)
    ? POPULARITY_BAND_LABELS[tier]
    : undefined;
  const generatedMs = Date.parse(generatedAt);
  if (!bandLabel || !Number.isFinite(generatedMs)) return null;
  return {
    tier,
    bandLabel,
    dataDate: /^\d{4}-\d{2}-\d{2}/.test(generatedAt) ? generatedAt.slice(0, 10) : new Date(generatedMs).toISOString().slice(0, 10),
    stale: now.getTime() - generatedMs > POPULARITY_STALE_MS,
    basis: "public_rank_composite",
  };
}

interface PopularityDataFile {
  generatedAt: string;
  entries: Array<{ id: string; url: string; tier: string }>;
}
let popularityCache: { generatedAt: string; byId: Map<string, string>; byUrl: Map<string, string> } | null | undefined;
function loadPopularityTiers() {
  if (popularityCache !== undefined) return popularityCache;
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const data = JSON.parse(readFileSync(join(here, "popularity-data.json"), "utf8")) as PopularityDataFile;
    const byId = new Map<string, string>();
    const byUrl = new Map<string, string>();
    for (const e of data.entries ?? []) {
      if (e.id) byId.set(e.id, e.tier);
      if (e.url) byUrl.set(e.url.replace(/\/+$/, ""), e.tier);
    }
    popularityCache = { generatedAt: data.generatedAt, byId, byUrl };
  } catch {
    popularityCache = null;
  }
  return popularityCache;
}

/** 按站点 id（优先）或 URL 命中知名度档位；未命中/文件不可读回 null */
export function popularityOf(
  site: Pick<Site, "id" | "url">,
  now: Date = new Date(),
): SitePopularity | null {
  const data = loadPopularityTiers();
  if (!data) return null;
  const tier = data.byId.get(site.id) ?? data.byUrl.get((site.url ?? "").replace(/\/+$/, ""));
  return tier ? popularityBandOf(tier, data.generatedAt, now) : null;
}

function pricingOf(facets: Record<string, string[]>): SiteDecision["pricing"] {
  const pricingValue = (facets.pricing?.[0] ?? "").trim().toLowerCase();
  const pricingLabel = Object.hasOwn(PRICING_LABELS, pricingValue) ? PRICING_LABELS[pricingValue] : undefined;
  return pricingLabel
    ? { value: pricingValue, label: pricingLabel, verifiedAt: null, basis: "site_facet" }
    : null;
}

function rankWithPercentile(
  rank: { rank: number; total: number } | null,
): SiteDecision["categoryRank"] {
  if (!rank || !Number.isFinite(rank.rank) || !Number.isFinite(rank.total)) return null;
  const total = Math.floor(rank.total);
  if (total <= 0) return null;
  // 排名不超总量：集合错位时钳制（与 web lib/site-counts 同公式）。
  const clampedRank = Math.min(Math.max(1, Math.floor(rank.rank)), total);
  return {
    rank: clampedRank,
    total,
    percentile:
      total >= PERCENTILE_MIN_TOTAL
        ? Math.min(100, Math.max(0, Math.round(((total - clampedRank) / total) * 1000) / 10))
        : null,
  };
}

function healthSummary(
  site: Site,
  checks: Array<{ ok: boolean }>,
  now: number = Date.now(),
): Pick<
  SiteDecision["health"],
  "ok" | "lastCheckedAt" | "checkedAgeMs" | "freshness" | "checks" | "okRate" | "trend"
> {
  const lastCheckedAt = site.health?.lastCheckedAt ?? null;
  const { freshness, checkedAgeMs } = healthFreshnessOf(lastCheckedAt, now);
  const checksCount = checks.length;
  const okRate =
    checksCount >= TREND_MIN_CHECKS
      ? checks.filter((c) => c.ok).length / checksCount
      : null;
  const trend: SiteDecision["health"]["trend"] =
    okRate === null ? null : okRate >= 0.9 ? "stable" : okRate >= 0.5 ? "flaky" : "down";
  return {
    // 从未巡检（lastCheckedAt 为空）时 health.ok 是列默认值 false，
    // 不能把「没测过」说成「打不开」——回 null 让前端显示「尚未巡检」。
    ok: lastCheckedAt === null ? null : Boolean(site.health?.ok),
    lastCheckedAt,
    checkedAgeMs,
    freshness,
    checks: checksCount,
    okRate,
    trend,
  };
}

export async function resolveSiteDecision(ctx: AppContext, site: Site): Promise<SiteDecision> {
  const [facets, rank, favoritesCount, checks] = await Promise.all([
    ctx.repo.getSiteFacets(site.id).catch(() => ({}) as Record<string, string[]>),
    ctx.repo.categoryRankOf(site).catch(() => {
      // 名次信号读取失败按无名次降级：单项信号不拖垮整站决策
      return null;
    }),
    ctx.repo.favoriteCountOf(site.id).catch(() => {
      // 收藏数信号读取失败按 0 降级：单项信号不拖垮整站决策
      return 0;
    }),
    ctx.repo.recentHealthChecks(site.id, 30).catch(() => []),
  ]);

  const pricing = pricingOf(facets);
  const categoryRank = rankWithPercentile(rank);
  const summary = healthSummary(site, checks);

  const base = {
    pricing,
    categoryRank,
    favoritesCount,
    health: {
      ok: summary.ok,
      httpStatus: site.health?.httpStatus ?? null,
      latencyMs: site.health?.latencyMs ?? null,
      lastCheckedAt: summary.lastCheckedAt,
      checkedAgeMs: summary.checkedAgeMs,
      freshness: summary.freshness,
      checks: summary.checks,
      okRate: summary.okRate,
      trend: summary.trend,
    },
    screenshotKey: site.screenshotKey ?? null,
    visitCount: typeof site.visitCount === "number" ? site.visitCount : 0,
    toolFacts: toolFactsOf(site),
    popularity: popularityOf(site),
  };
  return { ...base, trustBadges: trustBadgesOf(base, site.url) };
}

/** 卡片信号（批量端点）：卡面信号 + 服务端单源信任徽标，口径与单站决策逐字一致 */
export interface SiteCardSignal {
  pricing: SiteDecision["pricing"];
  categoryRank: SiteDecision["categoryRank"];
  health: Pick<
    SiteDecision["health"],
    "ok" | "lastCheckedAt" | "checkedAgeMs" | "freshness" | "checks" | "okRate" | "trend"
  >;
  /** 全网知名度档位（与单站 popularityOf 同源）；未命中 null */
  popularity: SitePopularity | null;
  /** 卡面信任徽标（详情 trustBadges 子集，服务端派生，客户端只渲染） */
  trustBadges: TrustBadge[];
}

/**
 * 批量卡片信号（首页/分类卡回填）：价格取站点行已水合的 facets
 * （与 getSiteFacets 同表同口径），名次与巡检走批量查询。
 * 调用方负责可见性过滤；这里只对传入的站点算信号。
 */
export async function resolveSiteCardSignalsBatch(
  ctx: AppContext,
  sites: Site[],
): Promise<Record<string, SiteCardSignal>> {
  if (sites.length === 0) return {};
  const [ranks, checksById] = await Promise.all([
    ctx.repo.categoryRanksOf(sites).catch(() => new Map<string, { rank: number; total: number } | null>()),
    ctx.repo.recentHealthChecksBatch(sites.map((s) => s.id), 30).catch(() => new Map()),
  ]);
  const out: Record<string, SiteCardSignal> = {};
  for (const site of sites) {
    const pricing = pricingOf(site.facets ?? {});
    const categoryRank = rankWithPercentile(ranks.get(site.id) ?? null);
    const summary = healthSummary(site, checksById.get(site.id) ?? []);
    const popularity = popularityOf(site);
    // 卡面徽标与详情同一派生函数：favoritesCount 批量不查（卡面子集本就
    // 不含 favorites），toolFacts 走种子命中（与单站同源），其余逐字一致。
    const trustBadges = cardTrustBadgesOf(
      {
        pricing,
        categoryRank,
        favoritesCount: 0,
        health: {
          ok: summary.ok,
          httpStatus: site.health?.httpStatus ?? null,
          latencyMs: site.health?.latencyMs ?? null,
          lastCheckedAt: summary.lastCheckedAt,
          checkedAgeMs: summary.checkedAgeMs,
          freshness: summary.freshness,
          checks: summary.checks,
          okRate: summary.okRate,
          trend: summary.trend,
        },
        screenshotKey: site.screenshotKey ?? null,
        visitCount: typeof site.visitCount === "number" ? site.visitCount : 0,
        toolFacts: toolFactsOf(site),
        popularity,
      },
      site.url,
    );
    setOwnRecordValue(out, site.id, {
      pricing,
      categoryRank,
      health: summary,
      popularity,
      trustBadges,
    });
  }
  return out;
}
