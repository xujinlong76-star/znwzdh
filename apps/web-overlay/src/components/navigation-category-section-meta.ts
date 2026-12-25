// 自 navigation-category-section.tsx 抽出（file-line-ratchet 巨型文件止增殖）：纯常量/类型/纯函数，行为不变。
import type { CategoryRankingMode } from '@/lib/modular/home-diy-storage'
import { sortItemsByVisitFrequency, type VisitStats } from '@/lib/offline-recent'
import { computeAdaptiveSiteRanking, sortCategoryItemsWithPinned } from '@/lib/modular/diy-presets'
import {
  classifySiteRegion,
  type RegionRankContext,
} from '@/lib/site-locale/site-locale-rank'

/**
 * 分类内排序方式切换（P0-B，2026-11-26）：三种模式全是已有排序，不编造：
 *   - adaptive 自适应热度：computeAdaptiveSiteRanking（既有）；
 *   - default 站内综合：sortCategoryItemsWithPinned（既有，置顶优先 + 收录次序）；
 *   - frequent 我的常用：sortItemsByVisitFrequency（本机点击次数，既有数据）。
 * 「最新收录」不在此列：首页 navigation.json 子项无收录日期字段、首页不取
 * 中枢数据，该模式没有可排的数据，硬上就是假功能（见 diy-presets 注释）。
 */
export const RANKING_MODE_OPTIONS: ReadonlyArray<{
  id: CategoryRankingMode
  label: string
  hint: string
}> = [
  { id: 'adaptive', label: '自适应热度', hint: '按热度与趋势加权' },
  { id: 'default', label: '站内综合', hint: '置顶优先，其余按收录次序' },
  { id: 'frequent', label: '我的常用', hint: '按本机点击次数排序' },
]

export function sortCategoryItemsByMode<
  T extends { id: string; href?: string; url?: string; tags?: readonly string[]; weight?: number; liveMetrics?: { githubStars?: number }; trendScore?: number }
>(
  items: T[],
  pinnedItemIds: string[],
  mode: CategoryRankingMode,
  visitStats: Readonly<Record<string, VisitStats>> = {},
  nowMs = 0,
  regionCtx?: RegionRankContext,
): T[] {
  // P0-B + P0-D 合并：自适应分支须把 visitStats 透传给 computeAdaptiveSiteRanking，
  // 否则频次项恒为 {}、P0-D 接通的个人频次在自适应模式下静默失效。
  // nowMs 由调用方挂载后注入真实时刻（预渲染/首帧为 0，此时 visitStats
  // 亦为空、衰减不参与计算），避免预渲染期读 Date.now()。
  if (mode === 'frequent') return sortItemsByVisitFrequency(items, visitStats, pinnedItemIds)
  if (!regionCtx || regionCtx.mode === 'none') {
    if (mode === 'adaptive') return computeAdaptiveSiteRanking(items, { pinnedItemIds, visitStats, now: nowMs })
    return sortCategoryItemsWithPinned(items, pinnedItemIds)
  }
  const pinnedSet = new Set(pinnedItemIds)
  if (mode === 'adaptive') {
    // 地区信号有界加减（本国 +6 / 全球 +3 / unknown 0 / 异国 -4）：
    // 先沿既有自适应规则排序，再加无截断的地区有界分（不将 -4 钳成 0），
    // 不越过置顶（10000+），也不压垮高 weight/trendScore/githubStars 知名站。
    const adaptive = computeAdaptiveSiteRanking(items, { pinnedItemIds, visitStats, now: nowMs })
    const halfLifeMs = 7 * 24 * 60 * 60 * 1000
    const lambda = Math.LN2 / halfLifeMs
    const scored = adaptive.map((item, idx) => {
      const pinIdx = pinnedItemIds.indexOf(item.id)
      if (pinIdx >= 0) {
        return { item, idx, score: 10000 - pinIdx * 10 }
      }
      let score = 0
      if (typeof item.weight === 'number' && item.weight > 0) score += item.weight * 2
      const stat = Object.hasOwn(visitStats, item.id) ? visitStats[item.id] : undefined
      if (stat) {
        const dt = Math.max(0, nowMs - (stat.lastVisitedAt || nowMs))
        score += stat.count * 10 * Math.exp(-lambda * dt)
      }
      if (item.liveMetrics?.githubStars) {
        score += Math.min(15, (item.liveMetrics.githubStars / 1000) * 0.5)
      }
      if (item.trendScore) score += item.trendScore * 5
      score += classifySiteRegion({ url: item.url ?? item.href, tags: item.tags }, regionCtx).popularityDelta
      return { item, idx, score }
    })
    return scored.sort((a, b) => b.score - a.score || a.idx - b.idx).map((d) => d.item)
  }
  // default 站内综合：置顶严格最前，其余按 region.tier 稳定分层（本国→全球→unknown→异国），
  // 同层严格保留策展原序，不藏不删任何 unknown 站点。
  const baseOrdered = sortCategoryItemsWithPinned(items, pinnedItemIds)
  const pinned = baseOrdered.filter((it) => pinnedSet.has(it.id))
  const unpinned = baseOrdered
    .filter((it) => !pinnedSet.has(it.id))
    .map((item, idx) => ({
      item,
      idx,
      tier: classifySiteRegion({ url: item.url ?? item.href, tags: item.tags }, regionCtx).tier,
    }))
    .sort((a, b) => a.tier - b.tier || a.idx - b.idx)
    .map((d) => d.item)
  return [...pinned, ...unpinned]
}
