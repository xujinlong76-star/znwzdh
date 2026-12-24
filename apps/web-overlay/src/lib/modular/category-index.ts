/**
 * 首页 flight 分片：分类轻量索引（2026-11-26 perf/flight-shard-1126）。
 *
 * 背景：首页初始 RSC flight 下发全部 4,824 个站点的全量数据（约 2.3MB），
 * 首屏只渲染前 4 个分类。本模块把「分类元数据」与「站点记录」拆开：
 * - 服务端（page.tsx）只把前 N 个分类的全量数据放进 flight，其余分类只
 *   下发一条轻量索引（id / 标题 / 站点数 / 子分类结构，不含任何站点记录）；
 * - 客户端用索引渲染占位块与侧栏，未下发的分类在滚动到视口时
 *   （LazyMountSection）或被功能需要时（工作区筛选、场景应用）再按需取数。
 *
 * 索引条目不含站点记录：13 个分类 + 约 50 个子分类的元数据合计只有几 KB，
 * 相对 2MB 的全量数据可忽略。站点数用 NavigationItem.totalCount 承载
 * （该字段此前未被数据管线使用，见 types/navigation.ts），
 * countCategorySites / estimateTruncatedSectionHeight 在条目无 items 时
 * 优先读 totalCount，保证占位块的数字与高度与真实分类一致。
 */
import type { NavigationCategory, NavigationItem, NavigationSubItem } from '@/types/navigation'
import { countCategorySites } from './category-counts'
import { countCountableItems } from '../site-counts'

/** 首页分类轻量索引：一个分类一条，不含站点记录。 */
export interface HomeCategoryIndexEntry {
  id: string
  title: string
  enabled: boolean
  icon?: string
  /** 该分类下全部站点数（直接条目 + 各子分类条目之和）。 */
  totalCount: number
  subCategories: Array<{ id: string; title: string; totalCount: number }>
}

export type HomeCategoryIndex = HomeCategoryIndexEntry[]

/**
 * 从已处理的全量导航树派生轻量索引（服务端 page.tsx 用）。
 * 只取渲染占位/侧栏/取数所需的元数据，绝不带站点记录。
 */
export function buildHomeCategoryIndex(navigationItems: NavigationItem[]): HomeCategoryIndex {
  return navigationItems.map((cat) => ({
    id: cat.id,
    title: cat.title,
    enabled: cat.enabled !== false,
    icon: cat.icon,
    totalCount: countCategorySites(cat),
    subCategories: (cat.subCategories ?? []).map((sub) => ({
      id: sub.id,
      title: sub.title,
      // 子分类占位计数同走 active 口径（计数单一源），与顶级 totalCount 一致。
      totalCount: countCountableItems(sub.items),
    })),
  }))
}

/**
 * 把索引条目展开成 NavigationItem 占位（无站点记录，仅 totalCount + 结构）。
 *
 * 占位要点：
 * - 顶级 items 置 []（明确「直接条目尚未加载」）；
 * - 子分类 items 置 undefined（不是 []）：侧栏用 `!sub.items || sub.items.length > 0`
 *   过滤子分类，[] 会把子分类整个滤掉，undefined 才能保留子分类行；
 * - totalCount 同时写在顶级与子分类上，供 countCategorySites /
 *   estimateTruncatedSectionHeight 在无 items 时读数。
 */
export function categoryIndexToStub(entry: HomeCategoryIndexEntry): NavigationItem {
  const subCategories: NavigationCategory[] = entry.subCategories.map((sub) => ({
    id: sub.id,
    title: sub.title,
    parentId: entry.id,
    enabled: true,
    items: undefined,
    totalCount: sub.totalCount,
  }))
  return {
    id: entry.id,
    title: entry.title,
    icon: entry.icon,
    enabled: entry.enabled,
    totalCount: entry.totalCount,
    items: [],
    subCategories,
  }
}

/**
 * 判断一个分类对象是不是索引占位（无站点记录、只有 totalCount）。
 * 接受最小结构（NavigationItem 与 combineAndSortCategories 的
 * CategoryNode 均满足），不依赖具体分类类型。
 */
export function isCategoryIndexStub(
  category:
    | {
        totalCount?: unknown
        items?: unknown[] | null
        subCategories?: Array<{ items?: unknown[] | null }> | null
      }
    | undefined
    | null,
): boolean {
  if (!category) return false
  if (typeof category.totalCount !== 'number') return false
  const direct = category.items?.length ?? 0
  if (direct > 0) return false
  for (const sub of category.subCategories ?? []) {
    if ((sub.items?.length ?? 0) > 0) return false
  }
  return true
}

/**
 * 初始分类「预览裁剪」（2026-12-23 首页 HTML 2.0MB 瘦身）。
 *
 * 背景：flight 分片只裁到「前 2 个分类」，但这 2 个分类的全量站点
 * （实测 1,912 站）仍整包进 flight，且 PPR shell+resume 双份序列化，
 * 合计 1.58MB，占首页 HTML 2.0MB 的 79%；首屏每组只渲染
 * cardsPerGroup（默认 4）/预览上限 16 张，其余记录纯属预载。
 *
 * 裁剪：直属组与每个子分类只留前 keepPerGroup 条（默认 16 =
 * 各展示模式预览上限，首屏渲染一张不少），
 * 真实总数写回 totalCount（分类与子分类同口径，countCategorySites
 * 与展开按钮读它，数字不缩水）。被裁掉的记录在用户展开/筛选/聚焦
 * 时经既有 GET /api/home/navigation?category= 取全量替换
 * （navigation-content 的 loadCategory 对 partial 分类不短路）。
 * keepPerGroup<=0 表示不裁剪（旧行为，env 回滚口）。
 */
export function trimInitialCategory(
  category: NavigationItem,
  keepPerGroup: number,
): NavigationItem {
  if (!Number.isFinite(keepPerGroup) || keepPerGroup <= 0) return category
  const keep = Math.floor(keepPerGroup)
  let trimmed = false
  const trimItems = (items: NavigationSubItem[] | undefined) => {
    if (Array.isArray(items) && items.length > keep) {
      trimmed = true
      return items.slice(0, keep)
    }
    return items
  }
  const items = trimItems(category.items)
  const subCategories = (category.subCategories ?? []).map((sub) => ({
    ...sub,
    totalCount: countCountableItems(sub.items),
    items: trimItems(sub.items),
  }))
  if (!trimmed) return category
  return {
    ...category,
    previewTrimmed: true as const,
    totalCount: countCategorySites(category),
    items,
    subCategories,
  }
}

/**
 * 判断分类是否为「预览裁剪」的 partial 态（previewTrimmed 标记，
 * 不用条目数与 totalCount 比——两者口径不同会误判）。partial 不是 stub（有真实预览记录可渲染），
 * 但展开/筛选/工作区等需要全量的动作必须先取数替换。
 */
export function isPartialCategory(
  category: { previewTrimmed?: unknown } | undefined | null,
): boolean {
  return category?.previewTrimmed === true
}

/** 与 navigation-category-section.tsx 的 MANY_SUBCATEGORIES_THRESHOLD 保持一致。 */
export const HOME_MANY_SUBCATEGORIES_THRESHOLD = 8

export interface FirstScreenTrimOptions {
  /**
   * 首页编辑精选带（HomeEditorialSpotlight）需从首个分类 subCategories.slice(1)
   * 取前 spotlightCount 个非空子类的首条启用站点；非首分类传 0。
   */
  spotlightCount?: number
  /** 默认折叠子分类阈值（默认 8，与渲染层一致）。 */
  manySubcategoriesThreshold?: number
}

/**
 * 首页首屏精准裁剪（2026-12-24 首页 1.09MB → <600KB 瘦身）。
 *
 * 实测根因：旧版 trimInitialCategory(cat, 16) 给「AI 工具」22 个子类与
 * 「后端云与运维」27 个子类各留 16 站（合计 783 站 / 311.9KB 原始 JSON /
 * 362.4KB 转义 flight，双份序列化 ~725KB），而首屏默认折叠子类仅渲染
 * 首个启用非空子类（加首分类编辑精选带 4 站，实际仅 12–36 站）。
 *
 * 策略：
 * - keepPerGroup<=0（env 回滚口）：原样返回全量；
 * - 子分类数 ≤ threshold：退回 trimInitialCategory（每组留 keepPerGroup）；
 * - 子分类数 > threshold：
 *   - 首个启用非空子类（与 defaultSubCatIdFor 同判据）保留前 keepPerGroup 站；
 *   - 首分类若 spotlightCount>0，从 subCategories.slice(1) 依次各留 1 条启用站
 *     直到凑齐 spotlightCount 条（与 HomeEditorialSpotlight 取数逐字对齐）；
 *   - 其余未展开子分类置 `items: undefined`（保留真实 `totalCount` 与结构，
 *     tab 栏与全部下拉完整可见；点击切换/展开/筛选时触发既有按需取数替换）。
 */
export function trimInitialCategoryForFirstScreen(
  category: NavigationItem,
  keepPerGroup: number,
  options: FirstScreenTrimOptions = {},
): NavigationItem {
  if (!Number.isFinite(keepPerGroup) || keepPerGroup <= 0) return category
  const subs = category.subCategories ?? []
  const threshold = options.manySubcategoriesThreshold ?? HOME_MANY_SUBCATEGORIES_THRESHOLD
  if (subs.length <= threshold) {
    return trimInitialCategory(category, keepPerGroup)
  }

  const keep = Math.floor(keepPerGroup)
  const firstActiveIdx = subs.findIndex(
    (sub) => Array.isArray(sub.items) && sub.items.length > 0 && sub.enabled !== false,
  )
  let spotlightRemaining = Math.max(0, Math.floor(options.spotlightCount ?? 0))
  const spotlightKeepIdx = new Map<number, NavigationSubItem>()
  if (spotlightRemaining > 0) {
    for (let i = 1; i < subs.length && spotlightRemaining > 0; i++) {
      if (i === firstActiveIdx) continue
      const candidate = (subs[i].items ?? []).find((it) => it && it.enabled !== false)
      if (candidate) {
        spotlightKeepIdx.set(i, candidate)
        spotlightRemaining -= 1
      }
    }
  }

  let trimmed = false
  let items = category.items
  if (Array.isArray(items) && items.length > keep) {
    trimmed = true
    items = items.slice(0, keep)
  }

  const subCategories = subs.map((sub, idx) => {
    const fullCount = countCountableItems(sub.items)
    if (idx === firstActiveIdx) {
      if (Array.isArray(sub.items) && sub.items.length > keep) {
        trimmed = true
        return { ...sub, totalCount: fullCount, items: sub.items.slice(0, keep) }
      }
      return { ...sub, totalCount: fullCount }
    }
    const spotlightItem = spotlightKeepIdx.get(idx)
    if (spotlightItem) {
      if ((sub.items?.length ?? 0) > 1) trimmed = true
      return { ...sub, totalCount: fullCount, items: [spotlightItem] }
    }
    if ((sub.items?.length ?? 0) > 0) {
      trimmed = true
    }
    return {
      ...sub,
      totalCount: fullCount,
      items: undefined,
    }
  })

  if (!trimmed) return category
  return {
    ...category,
    previewTrimmed: true as const,
    totalCount: countCategorySites(category),
    items,
    subCategories,
  }
}
