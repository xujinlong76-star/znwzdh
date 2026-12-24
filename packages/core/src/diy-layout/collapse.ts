/**
 * 分类手风琴折叠状态算法 (Accordion Collapse)。
 */

export function toggleCollapsedCategory(collapsedIds: string[], id: string): string[] {
  if (collapsedIds.includes(id)) {
    return collapsedIds.filter((item) => item !== id)
  }
  return [...collapsedIds, id]
}

// 全部折叠：返回去重后的全部分类 id
export function collapseAllCategories(allCategoryIds: string[]): string[] {
  return Array.from(new Set(allCategoryIds))
}

// 全部展开：返回空列表（无折叠分类）
export function expandAllCategories(): string[] {
  return []
}
