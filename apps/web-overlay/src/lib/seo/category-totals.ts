/**
 * 类目站点数的后代聚合（纯函数，页面与 sitemap 共用）。
 *
 * 上游给的计数都按**单个类目自身**统计：中枢 `/api/categories/counts` 是
 * `GROUP BY category_id`，sitemap 侧的 `countCategorySites` 同理。新树里站点只挂
 * 叶子（G2：一级根只做导航不承载站点），所以直接用那份原始计数，18 个一级根会
 * 全部读成 0 站——根页、首页目录带、`/category` 总览会一致地把每个根判成薄分类。
 *
 * 深度按权威树是 2，实现不依赖这个前提：带环保护的记忆化 DFS。存量库里
 * `parent_id` 自指/互指的脏行只会让那一支少算，不会栈溢出。
 * `counts` 为 null（中枢取数失败）时返回 null：调用方要保持降级，
 * 而不是把全树当 0 站。
 */

/** 只用到 id 与 parentId，类目行（HubCategory / CategoryRef）都能直接传进来 */
export interface CountableNode {
  id: string
  parentId?: string | null
}

/**
 * 自底向上汇总每个类目的后代站点数（含自身直接计数与全部子孙）。
 * @param nodes 类目节点（含 id 与 parentId）
 * @param counts 各类目直接站点数；为空返回 null
 * @returns 类目 id 到后代总数的映射；遇环时环上节点按 0 计避免死循环
 */
/**
 * 脏计数净化（2026-12-31 fixall）：计数只认正安全整数。loader 的
 * `Number(row.sites) || 0` 放行 Infinity/负数/小数，聚合后会让薄分类
 * 假达标进 sitemap（Infinity）或让达标根被负数抵消/NaN 判薄
 * （noindex/出 sitemap）。脏值按 0 计、不编数，与 sumCategoryCounts
 * 及 #1837 meta 计数守卫同口径。
 */
function cleanCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

export function descendantSiteCounts(
  nodes: readonly CountableNode[],
  counts: Map<string, number> | null,
): Map<string, number> | null {
  if (!counts) return null
  const children = new Map<string, string[]>()
  for (const node of nodes) {
    if (!node.parentId) continue
    const siblings = children.get(node.parentId)
    // 同一父级下重复节点行只登记一次，防同一叶子被双算抬高根计数
    if (siblings) {
      if (!siblings.includes(node.id)) siblings.push(node.id)
    } else children.set(node.parentId, [node.id])
  }
  const totals = new Map<string, number>()
  const path = new Set<string>()
  const sum = (id: string): number => {
    const cached = totals.get(id)
    if (cached !== undefined) return cached
    if (path.has(id)) return 0
    path.add(id)
    let total = cleanCount(counts.get(id))
    for (const child of children.get(id) ?? []) total += sum(child)
    path.delete(id)
    totals.set(id, total)
    return total
  }
  for (const node of nodes) sum(node.id)
  return totals
}

/**
 * 逐类计数求和 = 在架活跃站点总数（首页「收录」口径）。
 *
 * 输入契约只有一种形状：`loadActiveCategoryCounts` 归一化后的
 * `Map<string, number>`（loader 已把 `/api/categories/counts` 的
 * `{counts:[{categoryId, sites}]}` 转成 Map，取数失败返回 null）。
 * 站点只挂叶子、根在原始计数里恒为 0，所以 Map 全部值求和就是总数，
 * 不需要再走 descendantSiteCounts 聚合（那是给「按根展示」用的）。
 *
 * 形状归一化（2026-12-02 崩溃修复）：W292 首页改动误把 Map 当数组行
 * 形状调用 `.reduce((sum, r) => sum + r.sites)`，Map 没有 reduce →
 * 首页运行时 TypeError 整页 500。求和一律走这里：只认 Map 契约形状，
 * null/undefined/任何非契约形状一律返回 0——调用方据此退回原文案
 * （homeMetaDescription 的 <=0 降级），绝不崩页、绝不编数。
 * Map 里的脏值（非有限/负数/小数）按 0 计，不污染总和。
 */
export function sumCategoryCounts(counts: Map<string, number> | null | undefined): number {
  if (!(counts instanceof Map)) return 0
  let total = 0
  for (const value of counts.values()) {
    total += cleanCount(value)
  }
  return total
}
