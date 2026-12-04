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
export const TREND_MIN_CHECKS = 3;
/** 分位需要的最少分类站数 */
export const PERCENTILE_MIN_TOTAL = 10;

export async function resolveSiteDecision(ctx: AppContext, site: Site): Promise<SiteDecision> {
  const [facets, rank, favoritesCount, checks] = await Promise.all([
    ctx.repo.getSiteFacets(site.id).catch(() => ({}) as Record<string, string[]>),
    ctx.repo.categoryRankOf(site).catch(() => null),
    ctx.repo.favoriteCountOf(site.id).catch(() => 0),
    ctx.repo.recentHealthChecks(site.id, 30).catch(() => []),
  ]);

  const pricingValue = (facets.pricing?.[0] ?? "").trim().toLowerCase();
  const pricingLabel = PRICING_LABELS[pricingValue];
  const pricing = pricingLabel ? { value: pricingValue, label: pricingLabel } : null;

  const categoryRank = rank
    ? {
        rank: rank.rank,
        total: rank.total,
        percentile:
          rank.total >= PERCENTILE_MIN_TOTAL
            ? Math.round(((rank.total - rank.rank) / rank.total) * 1000) / 10
            : null,
      }
    : null;

  const lastCheckedAt = site.health?.lastCheckedAt ?? null;
  const checksCount = checks.length;
  const okRate =
    checksCount >= TREND_MIN_CHECKS
      ? checks.filter((c) => c.ok).length / checksCount
      : null;
  const trend: SiteDecision["health"]["trend"] =
    okRate === null ? null : okRate >= 0.9 ? "stable" : okRate >= 0.5 ? "flaky" : "down";

  return {
    pricing,
    categoryRank,
    favoritesCount,
    health: {
      // 从未巡检（lastCheckedAt 为空）时 health.ok 是列默认值 false，
      // 不能把「没测过」说成「打不开」——回 null 让前端显示「尚未巡检」。
      ok: lastCheckedAt === null ? null : Boolean(site.health?.ok),
      httpStatus: site.health?.httpStatus ?? null,
      latencyMs: site.health?.latencyMs ?? null,
      lastCheckedAt,
      checks: checksCount,
      okRate,
      trend,
    },
    screenshotKey: site.screenshotKey ?? null,
    visitCount: typeof site.visitCount === "number" ? site.visitCount : 0,
  };
}
