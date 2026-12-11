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
 *  - 截图：screenshotKey 原样透传（当前无采集写入，绝大多数为 null，
 *    前端走「图标 + 暂无截图」真实占位）。
 */
import { CONTROLLED_FACETS, type Site } from "@navhub/core";
import type { AppContext } from "./context.ts";

export interface SiteDecision {
  pricing: { value: string; label: string } | null;
  categoryRank: { rank: number; total: number; percentile: number | null } | null;
  favoritesCount: number;
  health: {
    ok: boolean | null;
    httpStatus: number | null;
    latencyMs: number | null;
    lastCheckedAt: number | null;
    checks: number;
    okRate: number | null;
    trend: "stable" | "flaky" | "down" | null;
  };
  screenshotKey: string | null;
  visitCount: number;
}

const PRICING_LABELS: Record<string, string> = Object.fromEntries(
  (CONTROLLED_FACETS.find((f) => f.key === "pricing")?.options ?? [])
    .filter((o) => o.value !== "unknown")
    .map((o) => [o.value, o.label]),
);

/** 趋势判定需要的最少巡检次数：少于此数只报当前状态，不报趋势 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export const TREND_MIN_CHECKS = 3;
/** 分位需要的最少分类站数 */
export const PERCENTILE_MIN_TOTAL = 10;

function pricingOf(facets: Record<string, string[]>): SiteDecision["pricing"] {
  const pricingValue = (facets.pricing?.[0] ?? "").trim().toLowerCase();
  const pricingLabel = Object.hasOwn(PRICING_LABELS, pricingValue) ? PRICING_LABELS[pricingValue] : undefined;
  return pricingLabel ? { value: pricingValue, label: pricingLabel } : null;
}

function rankWithPercentile(
  rank: { rank: number; total: number } | null,
): SiteDecision["categoryRank"] {
  if (!rank) return null;
  return {
    rank: rank.rank,
    total: rank.total,
    percentile:
      rank.total >= PERCENTILE_MIN_TOTAL
        ? Math.round(((rank.total - rank.rank) / rank.total) * 1000) / 10
        : null,
  };
}

function healthSummary(
  site: Site,
  checks: Array<{ ok: boolean }>,
): Pick<SiteDecision["health"], "ok" | "lastCheckedAt" | "checks" | "okRate" | "trend"> {
  const lastCheckedAt = site.health?.lastCheckedAt ?? null;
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

  return {
    pricing,
    categoryRank,
    favoritesCount,
    health: {
      ok: summary.ok,
      httpStatus: site.health?.httpStatus ?? null,
      latencyMs: site.health?.latencyMs ?? null,
      lastCheckedAt: summary.lastCheckedAt,
      checks: summary.checks,
      okRate: summary.okRate,
      trend: summary.trend,
    },
    screenshotKey: site.screenshotKey ?? null,
    visitCount: typeof site.visitCount === "number" ? site.visitCount : 0,
  };
}

/** 卡片信号（批量端点）：只含卡面三信号，口径与单站决策逐字一致 */
export interface SiteCardSignal {
  pricing: SiteDecision["pricing"];
  categoryRank: SiteDecision["categoryRank"];
  health: Pick<SiteDecision["health"], "ok" | "lastCheckedAt" | "checks" | "okRate" | "trend">;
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
    });
  }
  return out;
}
