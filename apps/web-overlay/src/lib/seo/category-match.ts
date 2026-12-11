/**
 * 分类引用解析与匹配（纯函数，分类页与 proxy 存在性闸共用同一口径）。
 *
 * 原实现在 category-board.tsx；A-03 v2 把真 404 判定前移到 proxy 后，
 * 两处必须逐字同口径，故抽到这里单源维护（改这里等于同时改两处）。
 */

/** ref 既可能是 slug，也可能是还没被 301 干净的 uuid（历史行甚至没有 slug） */
export function resolveCategoryAliasRef(ref: string): string {
  return ref === 'duanju' ? 'short-drama' : ref
}

/** 在中枢分类列表里按 slug→id 顺序匹配 ref（停用类目不算命中） */
export function matchCategory<T extends { id: string; slug?: string | null; enabled?: boolean }>(
  categories: T[] | null,
  ref: string,
): T | null {
  if (!categories) return null
  const resolved = resolveCategoryAliasRef(ref)
  return (
    categories.find((c) => (c.slug === ref || c.slug === resolved) && c.enabled !== false) ??
    categories.find((c) => (c.id === ref || c.id === resolved) && c.enabled !== false) ??
    null
  )
}
