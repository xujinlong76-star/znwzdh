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

/**
 * 子分类较多的分类默认只展开第一个子类（2026-11-25 首屏优化，用户拍板「默认折叠子类」）。
 *
 * 背景：「AI 工具」有 17 个子分类 96 张卡，在「全部」视图下 17 组全部平铺，单个分类区块
 * 高 4,645px（整页 42 屏）。子分类切换条（role=tablist）本来就存在，选中某个 tab 即
 * 全量展开该组——所以「默认选中第一个子类」就能把 96 卡收成一组，其余 16 组收在切换条里，
 * 不新增任何 UI，也不改数据。
 *
 * 水合安全：判定只依赖 props（category.subCategories），服务端与客户端首帧结论一致，
 * 不读 mount / 视口 / localStorage。阈值取 8：≤8 个子类的分类保持「全部」视图不变。
 * 筛选态、聚焦直达（initialSelectedSubCatId）、编辑态都不受影响——它们各自显式传值。
 *
 * 2026-11-26 孤儿行规则豁免（主聊裁决）：选中子分类后该组是全量展开的完整列表，
 * 末行不满是自然收尾，不是布局缺陷——孤儿行断言（e2e/category-block-a11y.spec.ts）
 * 只约束收起/限量 teaser 网格。组件侧用 data-grid-expanded 显式标记完整列表
 * （与 data-grid-folded 互斥）；不要为凑整倍数向下切卡片，那会藏掉真实站点。
 */
export const MANY_SUBCATEGORIES_THRESHOLD = 8

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 容器 id 为原型名时顺序/覆盖会静默丢失；defineProperty 恒建 own 属性。 */
export function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export function defaultSubCatIdFor(category: { subCategories?: Array<{ id: string; enabled?: boolean; items?: unknown[] }> | null }): string | null {
  const subs = category.subCategories
  if (!subs || subs.length <= MANY_SUBCATEGORIES_THRESHOLD) return null
  const first = subs.find((sub) => (sub.items?.length ?? 0) > 0 && sub.enabled !== false)
  return first ? first.id : null
}
