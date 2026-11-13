/**
 * 站点总数口径统一（全站逐页审计 P0-③）。
 *
 * 唯一事实源：中枢 GET /api/stats（packages/store 的 repo.stats()，一次 COUNT 扫表）：
 *  sites = 未删除的全部站点（全库），broken = 待修复，pending = 待审核，
 *  active = sites - broken - pending（在架）。
 *
 * 三个展示页共用这套口径，不再各说各话：
 *  /sites 不再用分页取回的 all.length 冒充全库总数；
 *  /import 不再只写去重索引数；
 *  /custom 的健康小卡不再只写全库数。
 * 取不到时返回 null，调用方降级为只写自己手头有的数，绝不编数字。
 */
export interface SiteTotals {
  /** 全库：未删除的全部站点 */
  total: number
  /** 在架：total - broken - pending */
  active: number
  /** 待修复 */
  broken: number
  /** 待审核 */
  pending: number
}

/** /api/stats 原样透传的统计子集（字段缺失/脏值都按未知处理，不抛异常）。 */
export interface SiteStatsLike {
  sites?: unknown
  broken?: unknown
  pending?: unknown
}

function finiteCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

export function siteTotalsFromStats(stats: SiteStatsLike | null | undefined): SiteTotals | null {
  if (!stats || typeof stats.sites !== 'number' || !Number.isFinite(stats.sites) || stats.sites < 0) return null
  const broken = finiteCount(stats.broken)
  const pending = finiteCount(stats.pending)
  return {
    total: stats.sites,
    active: Math.max(0, stats.sites - broken - pending),
    broken,
    pending,
  }
}

/** 最后一页的条数（余数；整除时为整页）。total <= 0 时返回 0。 */
export function lastPageCount(total: number, pageSize: number): number {
  if (total <= 0 || pageSize <= 0) return 0
  const r = total % pageSize
  return r === 0 ? pageSize : r
}
