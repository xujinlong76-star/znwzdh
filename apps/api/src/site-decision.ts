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
  isValidToolFactDate,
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

/** 豆包单7/单8 复核的 3 处异常增速仓库（与前端 trust-badge.ts 同口径：禁发 popularity 徽标） */
const INTERNAL_STAR_ANOMALY_REPOS: readonly string[] = [
  "github.com/farion1231/cc-switch",
  "github.com/thedotmack/claude-mem",
  "github.com/deepseek-ai/deepseek-harness",
];

function normalizeAnomalyRepoKey(url?: string | null): string {
  const raw = (url ?? "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.toLowerCase().replace(/\.git$/, "").replace(/\/+$/, "")}`;
  } catch {
    return raw.toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/\.git$/, "").replace(/\/+$/, "");
  }
}

function isInternalTrustAnomalyRepo(url?: string | null): boolean {
  const key = normalizeAnomalyRepoKey(url);
  return Boolean(key) && INTERNAL_STAR_ANOMALY_REPOS.some((repo) => key === repo || key.startsWith(`${repo}/`));
}

function isNonAliveHttpStatus(httpStatus?: number | null): boolean {
  if (typeof httpStatus !== "number" || !Number.isFinite(httpStatus)) return false;
  return httpStatus === 401 || httpStatus === 403 || httpStatus === 429 || httpStatus === 404 || httpStatus === 410 || httpStatus === 451 || (httpStatus >= 500 && httpStatus <= 599);
}

/** 信任徽标派生（纯函数）：每枚都指得回真实字段；全0/过期/反爬/broken/异常仓/无证据一律不出徽标 */
export function trustBadgesOf(
  d: Omit<SiteDecision, "trustBadges">,
  meta?: { url?: string | null; status?: string | null },
): TrustBadge[] {
  const out: TrustBadge[] = [];
  const aliveFresh =
    meta?.status !== "broken" &&
    d.health.ok === true &&
    d.health.freshness === "fresh" &&
    Boolean(d.health.lastCheckedAt) &&
    !isNonAliveHttpStatus(d.health.httpStatus);
  if (aliveFresh && d.health.lastCheckedAt) {
    out.push({ kind: "health_fresh", label: "近期巡检可达", evidence: `lastCheckedAt=${new Date(d.health.lastCheckedAt).toISOString()}` });
  }
  // health_stable 同样须当前可达、未标 broken、非反爬/死链码且巡检新鲜。
  if (aliveFresh && d.health.trend === "stable" && d.health.checks >= TREND_MIN_CHECKS && d.health.okRate !== null) {
    out.push({ kind: "health_stable", label: "巡检稳定", evidence: `checks=${d.health.checks} okRate=${d.health.okRate}` });
  }
  // verified 须带真实日历日期 verifiedAt 与 https sourceUrl（纵深防御）。
  const verified = (d.toolFacts?.fields ?? []).filter(
    (f) => f.status === "verified" && !f.stale && isValidToolFactDate(f.verifiedAt) && typeof f.sourceUrl === "string" && f.sourceUrl.startsWith("https://"),
  );
  if (verified.length > 0) {
    out.push({ kind: "verified_facts", label: `${verified.length} 项事实已核验`, evidence: verified.map((f) => f.field).join(",") });
  }
  // popularity 徽标口径：仅强排名档 T1–T5 且未过期且非异常增速仓库。
  if (d.popularity && POPULARITY_BADGE_TIERS.has(d.popularity.tier) && !d.popularity.stale && !isInternalTrustAnomalyRepo(meta?.url)) {
    out.push({ kind: "popularity", label: d.popularity.bandLabel, evidence: `dataDate=${d.popularity.dataDate}` });
  }
  if (d.favoritesCount > 0) {
    out.push({ kind: "favorites", label: `${d.favoritesCount} 位用户收藏`, evidence: "favorites table count" });
  }
  return out;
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
  /** 证据等级：composite=多源合成，manual=人工校核（含子站降权/App保底），no_evidence=无公开证据 */
  sourceKind?: "composite" | "manual" | "no_evidence";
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
  entries: Array<{ id: string; url: string; tier: string; source?: string }>;
}
interface PopularityTierEntry {
  tier: string;
  sourceKind: "composite" | "manual" | "no_evidence";
}
function popularitySourceKindOf(tier: string, source?: string): "composite" | "manual" | "no_evidence" {
  if (tier === "T0_no_evidence" || /no_public_rank_evidence/i.test(source ?? "")) return "no_evidence";
  if (/manual/i.test(source ?? "")) return "manual";
  return "composite";
}
let popularityCache: { generatedAt: string; byId: Map<string, PopularityTierEntry>; byUrl: Map<string, PopularityTierEntry> } | null | undefined;
function loadPopularityTiers() {
  if (popularityCache !== undefined) return popularityCache;
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const data = JSON.parse(readFileSync(join(here, "popularity-data.json"), "utf8")) as PopularityDataFile;
    const byId = new Map<string, PopularityTierEntry>();
    const byUrl = new Map<string, PopularityTierEntry>();
    for (const e of data.entries ?? []) {
      const entry: PopularityTierEntry = { tier: e.tier, sourceKind: popularitySourceKindOf(e.tier, e.source) };
      if (e.id) byId.set(e.id, entry);
      if (e.url) byUrl.set(e.url.replace(/\/+$/, ""), entry);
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
  const hit = data.byId.get(site.id) ?? data.byUrl.get((site.url ?? "").replace(/\/+$/, ""));
  if (!hit) return null;
  const band = popularityBandOf(hit.tier, data.generatedAt, now);
  return band ? { ...band, sourceKind: hit.sourceKind } : null;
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
  return { ...base, trustBadges: trustBadgesOf(base, { url: site.url, status: site.status }) };
}

/** 卡片信号（批量端点）：含卡面价格/名次/健康趋势及多源知名度档位，口径与单站决策逐字一致 */
export interface SiteCardSignal {
  pricing: SiteDecision["pricing"];
  categoryRank: SiteDecision["categoryRank"];
  health: Pick<
    SiteDecision["health"],
    "ok" | "lastCheckedAt" | "checkedAgeMs" | "freshness" | "checks" | "okRate" | "trend"
  >;
  popularity: SiteDecision["popularity"];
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
    setOwnRecordValue(out, site.id, {
      pricing: pricingOf(site.facets ?? {}),
      categoryRank: rankWithPercentile(ranks.get(site.id) ?? null),
      health: healthSummary(site, checksById.get(site.id) ?? []),
      popularity: popularityOf(site),
    });
  }
  return out;
}
