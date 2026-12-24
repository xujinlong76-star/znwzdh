/**
 * 插件市场 SSR 种子的补块计划（纯函数，页面服务端取数与测试共用）。
 *
 * `/api/plugins` 单页上限 100，首屏种子封顶 120：第一块装满 100 且
 * total 更大时才补块，补块只取缺的条数——不收窄 limit 会整块 100 条
 * 拼入，种子实际 200 条，击穿 120 封顶的 DOM 降载初衷。第一块没装满
 * 页 = 中枢没有更多，不再按 total 补发（错位 offset 会取回重复项）。
 */
export const MARKET_LIST_PAGE_SIZE = 100
export const MARKET_SSR_LIMIT = 120

export type MarketSeedBlock = { offset: number; limit: number }

/** 种子目标条数：total 与封顶取小，脏 total（负数/NaN）回退 0。 */
export function marketSeedWanted(total: number, limit: number = MARKET_SSR_LIMIT): number {
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.min(Math.floor(total), limit)
}

/** 第一块之后还需并发补发的块（offset/limit 对），无需补发返回空数组。 */
export function planMarketSeedBlocks(
  firstCount: number,
  total: number,
  limit: number = MARKET_SSR_LIMIT,
  pageSize: number = MARKET_LIST_PAGE_SIZE,
): MarketSeedBlock[] {
  const wanted = marketSeedWanted(total, limit)
  if (firstCount < pageSize) return []
  const blocks: MarketSeedBlock[] = []
  for (let offset = firstCount; offset < wanted; offset += pageSize) {
    blocks.push({ offset, limit: wanted - offset })
  }
  return blocks
}

/** 拼块后硬截断到封顶：补块多回的条数不进 SSR DOM。 */
export function capMarketSeedItems<T>(items: readonly T[], limit: number = MARKET_SSR_LIMIT): T[] {
  return items.slice(0, Math.max(0, limit))
}
