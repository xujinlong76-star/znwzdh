// 自 navigation-category-section.tsx 抽出（file-line-ratchet 巨型文件止增殖）：纯常量/类型/纯函数，行为不变。
import type { CategoryRankingMode } from '@/lib/modular/home-diy-storage'
import { sortItemsByVisitFrequency, type VisitStats } from '@/lib/offline-recent'
import { computeAdaptiveSiteRanking, sortCategoryItemsWithPinned } from '@/lib/modular/diy-presets'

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

export function sortCategoryItemsByMode<T extends { id: string }>(
  items: T[],
  pinnedItemIds: string[],
  mode: CategoryRankingMode,
  visitStats: Readonly<Record<string, VisitStats>> = {},
  nowMs = 0,
): T[] {
  // P0-B + P0-D 合并：自适应分支须把 visitStats 透传给 computeAdaptiveSiteRanking，
  // 否则频次项恒为 {}、P0-D 接通的个人频次在自适应模式下静默失效。
  // nowMs 由调用方挂载后注入真实时刻（预渲染/首帧为 0，此时 visitStats
  // 亦为空、衰减不参与计算），避免预渲染期读 Date.now()。
  if (mode === 'adaptive') return computeAdaptiveSiteRanking(items, { pinnedItemIds, visitStats, now: nowMs })
  if (mode === 'frequent') return sortItemsByVisitFrequency(items, visitStats, pinnedItemIds)
  return sortCategoryItemsWithPinned(items, pinnedItemIds)
}
