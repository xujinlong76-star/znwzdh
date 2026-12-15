/**
 * 分类合并与排序（纯函数，可单测）。
 *
 * 从 `navigation-content.tsx` 抽出两段 useMemo：
 *  1. `customCategoriesToNavigation`：用户自建分类 → 导航树的形状
 *  2. `combineAndSortCategories`：自建分类 + 上游导航 → 归类重映射 →
 *     隐藏过滤 → 置顶/手工排序
 *
 * 原来这段逻辑内联在组件里约 90 行，含「跨分类归类重映射」这类容易写错的
 * 双阶段 map；抽成纯函数后可用普通数据直接验证。
 */

import type { NavigationCategory, NavigationItem, NavigationSubItem } from '@/types/navigation'

/** 自建分类（来自 use-home-diy 的 localStorage 结构） */
interface CustomCategoryLike {
  id: string
  title: string
  icon?: string
  items?: Array<{
    id: string
    title: string
    href: string
    icon?: string
    description?: string
  }>
}

/** 站点条目形状（兼顾 NavigationSubItem 与最小测试结构） */
type CategoryItemNode = NavigationSubItem | (Partial<NavigationSubItem> & {
  id: string
  title: string
  href: string
  icon?: string
  description?: string
  tags?: string[]
  workspaces?: string[]
})

/** 二级分类形状 */
type CategorySubNode = NavigationCategory | {
  id: string
  title: string
  icon?: string
  description?: string
  items?: CategoryItemNode[]
  [key: string]: unknown
}

/** 导航树节点（上游分类 / 自建分类统一后的形状） */
export interface CategoryNode {
  id: string
  title: string
  icon?: string
  description?: string
  isCustom?: boolean
  totalCount?: number
  partial?: boolean
  items: CategoryItemNode[]
  subCategories: CategorySubNode[]
  [key: string]: unknown
}

/** 用户自建分类 → 导航分类形状 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 容器 id 为原型名时顺序/覆盖会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export function customCategoriesToNavigation(custom: CustomCategoryLike[]): CategoryNode[] {
  return custom.map((c) => ({
    id: c.id,
    title: c.title,
    icon: c.icon,
    isCustom: true,
    items: (c.items || []).map((i) => ({
      id: i.id,
      title: i.title,
      href: i.href,
      icon: i.icon,
      description: i.description,
      enabled: true,
    })),
    subCategories: [],
  }))
}

interface CombineArgs {
  /** 自建分类（已转成导航形状） */
  custom: CategoryNode[]
  /** 上游导航分类 */
  navigation: CategoryNode[] | NavigationItem[]
  /** 站点 → 分类的归类重映射（用户在卡片上「移动到」后的覆盖） */
  siteCategoryOverrides?: Record<string, string>
  /** 被隐藏的分类 id */
  hiddenCategoryIds?: string[]
  /** 置顶的分类 id */
  pinnedCategoryIds?: string[]
  /** 手工排序结果（分类 id 数组） */
  categoryOrder?: string[]
}

interface CategoryView {
  /** 全部分类 id（含隐藏，供计数/统计用） */
  allCategoryIds: string[]
  /** id → 标题 */
  categoryTitleMap: Record<string, string>
  /** 最终渲染顺序的分类 */
  sortedCategories: CategoryNode[]
}

/**
 * 合并 + 归类重映射 + 隐藏过滤 + 排序。
 *
 * 归类重映射是双阶段 map：先把「被移走的项」从原分类摘下并计入目标分类，
 * 再把收到的项并回目标分类。单阶段 map 会漏掉后面才处理的分类。
 */
export function combineAndSortCategories(args: CombineArgs): CategoryView {
  const {
    custom,
    navigation,
    siteCategoryOverrides,
    hiddenCategoryIds = [],
    pinnedCategoryIds = [],
    categoryOrder = [],
  } = args

  const combined: CategoryNode[] = [...custom, ...(navigation as CategoryNode[])]

  const categoryTitleMap: Record<string, string> = {}
  const allCategoryIds: string[] = []
  for (const cat of combined) {
    setOwnRecordValue(categoryTitleMap, cat.id, cat.title)
    allCategoryIds.push(cat.id)
  }

  // 1. 跨分类/跨子分类归类重映射（双阶段 map：同时覆盖直属 items 与 subCategories[].items）
  let processedCombined = combined
  if (siteCategoryOverrides && Object.keys(siteCategoryOverrides).length > 0) {
    const movedMap: Record<string, CategoryItemNode[]> = {}
    const extractMoved = (items: CategoryItemNode[], currentContainerId: string): CategoryItemNode[] =>
      items.filter((item) => {
        const targetId = Object.hasOwn(siteCategoryOverrides, item.id) ? siteCategoryOverrides[item.id] : undefined
        if (targetId && targetId !== currentContainerId) {
          if (!Array.isArray(movedMap[targetId])) setOwnRecordValue(movedMap, targetId, [])
          movedMap[targetId]!.push(item)
          return false
        }
        return true
      })

    processedCombined = combined
      .map((cat) => {
        const catItems = Array.isArray(cat.items) ? cat.items : []
        const remainingDirect = extractMoved(catItems, cat.id)
        const rawSubs = Array.isArray(cat.subCategories) ? cat.subCategories : []
        const nextSubs = rawSubs.map((sub) => {
          const subItems = Array.isArray(sub.items) ? sub.items : []
          const remainingSub = extractMoved(subItems, sub.id)
          return remainingSub.length === subItems.length ? sub : { ...sub, items: remainingSub }
        })
        return { ...cat, items: remainingDirect, subCategories: nextSubs }
      })
      .map((cat) => {
        const incomingDirect = Array.isArray(movedMap[cat.id]) ? movedMap[cat.id] : []
        const currentItems = Array.isArray(cat.items) ? cat.items : []
        const rawSubs = Array.isArray(cat.subCategories) ? cat.subCategories : []
        let subsChanged = false
        const nextSubs = rawSubs.map((sub) => {
          const incomingSub = Array.isArray(movedMap[sub.id]) ? movedMap[sub.id] : []
          if (incomingSub.length === 0) return sub
          subsChanged = true
          const curSubItems = Array.isArray(sub.items) ? sub.items : []
          return { ...sub, items: [...curSubItems, ...incomingSub] }
        })
        if (incomingDirect.length === 0 && !subsChanged) return cat
        return {
          ...cat,
          items: incomingDirect.length > 0 ? [...currentItems, ...incomingDirect] : currentItems,
          subCategories: subsChanged ? nextSubs : rawSubs,
        }
      })
  }

  // 2. 隐藏过滤
  const visible = processedCombined.filter((c) => !hiddenCategoryIds.includes(c.id))

  // 3. 排序：置顶分类优先，其余按 categoryOrder，其次保留原序
  const sorted = [...visible].sort((a, b) => {
    const aPinned = pinnedCategoryIds.includes(a.id)
    const bPinned = pinnedCategoryIds.includes(b.id)
    if (aPinned && !bPinned) return -1
    if (!aPinned && bPinned) return 1

    if (categoryOrder.length > 0) {
      const aIdx = categoryOrder.indexOf(a.id)
      const bIdx = categoryOrder.indexOf(b.id)
      if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx
      if (aIdx !== -1) return -1
      if (bIdx !== -1) return 1
    }
    return 0
  })

  return { allCategoryIds, categoryTitleMap, sortedCategories: sorted }
}
