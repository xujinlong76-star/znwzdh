/**
 * 条目级「是否在架」判据（2026-12-18 立，2026-12-29 订正适用范围）。
 *
 * 注意：导航树条目没有 status 字段（data-loader 白名单丢弃），本判据
 * 对树恒真、数不出 broken/pending——首页分类展示计数因此改读中枢
 * active Map（lib/modular/category-counts），本文件只供带 status 的
 * 数据面（/sites 列表、图谱、精选数）与树计数回退使用。
 *
 * 背景：同一批站点在不同页面报出不同总数——首页侧栏数导航树条目
 * （含 broken）、目录带数中枢 active、图谱数导航树全量（含
 * broken+pending）、/sites 数 active 列表。2026-12-18 公网实测：
 * AI 工具 1294 vs 1277，图谱 6832 vs /sites 6779，差额正是
 * broken 47 + pending 6。
 *
 * 规则：凡是向用户展示的「收录/分类/图谱总数」，只数在架站点
 * （enabled 且 status=active）；旧数据无 status 字段时视为在架，
 * 不因字段缺失把真实站点从计数里丢掉。broken/pending 是编辑与
 * 巡检中间态，不进任何展示总数——与 /sites、分类页、中枢
 * categorySiteCounts 的 SQL 判据（deleted_at IS NULL AND
 * status='active' AND enabled）一致。
 */
export interface CountableSiteItem {
  enabled?: boolean | null
  status?: string | null
}

/** 该条目是否计入展示总数（active 在架口径）。 */
export function isCountableSiteItem(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false
  const it = item as CountableSiteItem
  if (it.enabled === false) return false
  return it.status === undefined || it.status === null || it.status === 'active'
}

/** 一组条目中计入展示总数的条数。 */
export function countCountableItems(items: readonly unknown[] | null | undefined): number {
  if (!items) return 0
  let n = 0
  for (const item of items) if (isCountableSiteItem(item)) n += 1
  return n
}

/**
 * 名次钳制：rank 恒落在 [1, total]。服务端集合与本地集合短暂不一致
 * （缓存错位、站点刚下架）时曾出现「第 11 位 · 共 10 站」；展示层
 * 钳制兜底，total<=0 或非有限时返回 null（不编名次）。
 */
export function clampRank(
  rank: { rank: number; total: number } | null | undefined,
): { rank: number; total: number } | null {
  if (!rank || !Number.isFinite(rank.rank) || !Number.isFinite(rank.total)) return null
  const total = Math.floor(rank.total)
  if (total <= 0) return null
  return { rank: Math.min(Math.max(1, Math.floor(rank.rank)), total), total }
}

/**
 * 分位（排在 X% 的站点之前）：唯一公式，/sites 本地种子与详情页
 * 服务端信号共用。total<10 不报分位（样本太小）；结果钳制 [0,100]。
 */
export function rankPercentile(rank: number, total: number): number | null {
  const clamped = clampRank({ rank, total })
  if (!clamped || clamped.total < 10) return null
  const pct = Math.round(((clamped.total - clamped.rank) / clamped.total) * 1000) / 10
  return Math.min(100, Math.max(0, pct))
}
