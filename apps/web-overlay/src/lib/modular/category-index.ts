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
 * cardsPerGroup（默认 4）/各模式预览上限（6–16 张），其余记录纯属预载。
 *
 * 裁剪：直属组与每个子分类只留前 keepPerGroup 条（2026-12-26 起
 * 默认 6，只盖住 SSR 首帧 4 卡与低密度模式预览；宽屏 standard 预览
 * 8、icon-wall 16 等超过已下发张数时，由分区组件按
 * partialPreviewHasShortfall 判定缺口、自动经既有
 * GET /api/home/navigation?category= 取全量替换，并渲染加载/失败
 * 重试态——代价是这部分用户首屏多一次分类取数，flight 瘦身收益
 * 对其打折），真实总数写回 totalCount（分类与子分类同口径，
 * countCategorySites 与展开按钮读它，数字不缩水）。被裁掉的记录
 * 也在用户展开/筛选/聚焦时经同一通道取全量替换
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

/**
 * partial 分类的可见组是否存在「预览缺口」：某组真实总数多于已下发
 * 条数、且当前展示模式的预览张数 previewLimit 超过已下发条数。
 * 命中时分区组件必须自动取全量替换，否则首屏卡片静默停在已下发
 * 张数（默认 6），宽屏 standard（预览 8）还会出现 4+2 孤儿行，
 * icon-wall（预览 16）只剩 6 张——2026-12-26 RSC 瘦身独立复核
 * NOT VERIFIED @81cc73f2 的核心问题。delivered 用「隐藏过滤后
 * 可见条数」口径：用户隐藏了已下发中的站时预览缩水，同样要补位。
 * previewLimit 非有限正数（列数未知/全量模式）不判定缺口，避免
 * SSR 首帧与全量态误触发；已下发即全量（delivered>=total）不触发，
 * 保住小分类的 flight 瘦身收益。
 */
export function partialPreviewHasShortfall(
  groups: ReadonlyArray<{ delivered: number; total: number }>,
  previewLimit: number,
): boolean {
  if (!Number.isFinite(previewLimit) || previewLimit <= 0) return false
  return groups.some((g) => g.total > g.delivered && g.delivered < previewLimit)
}
