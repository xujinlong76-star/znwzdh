/**
 * 插件市场 SSR 种子的补块计划（纯函数，页面服务端取数与测试共用）。
 *
 * `/api/plugins` 单页上限 100，首屏种子封顶 48（/plugins 慢页方案A，2026-12-17：默认种子 120→48，
 * 公网实测页 1.56MB/TTFB 7-10s；48 条单块即够、不再补块，内链靠 sitemap+
 * 分类页+客户端分页补，体积守卫 ≤700KB）。第一块没装满
 * 页 = 中枢没有更多，不再按 total 补发（错位 offset 会取回重复项）。
 */
export const MARKET_LIST_PAGE_SIZE = 100
export const MARKET_SSR_LIMIT = 48

/**
 * 筛选视图（kind/q/非默认 sort/星标）的 SSR 种子上限：只种首屏一页。
 *
 * 深测 1217 公网实测：?kind=workspace-preset / ?sort=popular / ?sort=rating
 * 冷缓存时按默认视图口径一次取 100 条（响应含非 site-pack 的 manifest，
 * 体积大），中枢慢于 hubGet 的 10s 超时 → initialItems=null → 页面只剩
 * 骨架空壳、无空状态文案，用户看到空白页。筛选视图本就 noindex,follow，
 * 不需要全量种子保详情内链；种 24 条（与客户端 PAGE_SIZE 同页大小）
 * 把响应压到约四分之一，其余走既有「加载更多」客户端分页。
 * 默认视图 48（方案A 降档，可索引页内链与体积平衡）。
 */
export const MARKET_FILTERED_SEED_LIMIT = 24

/** 按视图选种子上限：筛选视图 24，默认视图 48。 */
export function marketSeedLimitForView(hasFilter: boolean): number {
  return hasFilter ? MARKET_FILTERED_SEED_LIMIT : MARKET_SSR_LIMIT
}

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
