/**
 * 相似生态分类分布分段（纯函数）：Top 5 分类 + 其余汇总，
 * 百分比最大余数法归一到 100（独立舍入 + 下限曾合计 101%）。
 * 4% 只作色条 min-width（渲染处），不进图例百分比数字。
 */
export interface DistributionSegment {
  id: string
  name: string
  count: number
  pct: number
  color: string
}

export function computeCategoryDistribution(
  categories: ReadonlyArray<{ id: string; name: string; count: number }>,
  total: number,
  colors: readonly string[],
): DistributionSegment[] {
  if (categories.length <= 1 || total <= 0) return []
  const top = categories.slice(0, 5)
  const covered = top.reduce((sum, c) => sum + c.count, 0)
  const raw = top.map((c, idx) => ({
    id: c.id,
    name: c.name,
    count: c.count,
    color: colors[idx % colors.length] ?? 'bg-muted-foreground',
  }))
  if (total - covered > 0) {
    raw.push({ id: '__other__', name: '其他领域', count: total - covered, color: 'bg-muted-foreground' })
  }
  const exact = raw.map((s) => (s.count / total) * 100)
  const pcts = exact.map((v) => Math.floor(v))
  let rest = 100 - pcts.reduce((sum, v) => sum + v, 0)
  const order = exact
    .map((v, idx) => ({ idx, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac)
  for (const { idx } of order) {
    if (rest <= 0) break
    pcts[idx] = (pcts[idx] ?? 0) + 1
    rest -= 1
  }
  return raw.map((s, idx) => ({ ...s, pct: pcts[idx] ?? 0 }))
}
