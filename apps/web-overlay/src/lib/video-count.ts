import type { NavigationCategory, NavigationData, NavigationItem } from '@/types/navigation'

/**
 * 视频可见计数：全站唯一口径（58q8 巡检 ③）。
 *
 * 此前各处各算各的：SSR 页 totalCount 按过滤后树长算、/api/videos 的
 * X-Total-Items 按未过滤原始文档算、中枢表行数不滤 enabled——停用
 * 条目与停用分类下的条目在有的口径里算、有的不算，/videos 与另一处
 * 显示的总数差了 25。
 *
 * 统一口径 = 用户能点到的视频数：启用分类下、启用子分类里、
 * enabled !== false 的条目（与 data-loader filterNavigationData 的
 * 可见性一致）。SSR totalCount、/api/videos 响应头与投影 totalCount、
 * 客户端概览计数都从这里派生，守卫测试锁三处相等
 * （test/video-count-parity.test.ts）。
 */

/** 单个子分类的可见视频数（子分类停用计 0） */
export function countSubCategoryVisibleVideos(sub: NavigationCategory): number {
  if (sub.enabled === false) return 0
  return (sub.items ?? []).filter((item) => item.enabled !== false).length
}

/** 单个分类的可见视频数（分类停用计 0；子分类停用其条目不计） */
export function countCategoryVisibleVideos(category: NavigationItem): number {
  if (category.enabled === false) return 0
  let n = (category.items ?? []).filter((item) => item.enabled !== false).length
  for (const sub of category.subCategories ?? []) {
    n += countSubCategoryVisibleVideos(sub)
  }
  return n
}

/** 整棵树的可见视频总数 */
export function countVisibleVideos(categories: readonly NavigationItem[]): number {
  return categories.reduce((n, c) => n + countCategoryVisibleVideos(c), 0)
}

/**
 * 给每分类/子分类补 totalCount（可见口径），条目本身不动。
 * SSR 首屏只下发每组前 10 条，客户端靠 totalCount 显示真实总数——
 * 它必须与 countVisibleVideos 同源，否则切片后数字就漂移。
 */
export function applyVideoTotalCounts(data: NavigationData): NavigationData {
  return {
    ...data,
    navigationItems: data.navigationItems.map((category) => ({
      ...category,
      totalCount: countCategoryVisibleVideos(category),
      subCategories: (category.subCategories ?? []).map((sub) => ({
        ...sub,
        totalCount: category.enabled === false ? 0 : countSubCategoryVisibleVideos(sub),
      })),
    })),
  }
}
