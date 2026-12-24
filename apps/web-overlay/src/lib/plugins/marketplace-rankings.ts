import type { MarketplaceCard } from './marketplace-card';

export type RankingGroupKey = 'trending' | 'popular' | 'rating' | 'fresh'

/**
 * /hot 插件 tab 复用的四组排行（与市场页同口径、同 limit）：
 * trending = 市场默认排序「7 天飙升榜」（sort=trending），其余三组
 * 与市场首页三榜一致（popular / rating / fresh）。
 */
export type PluginRankGroups = {
  trending: MarketplaceCard[]
  popular: MarketplaceCard[]
  rating: MarketplaceCard[]
  fresh: MarketplaceCard[]
}

/**
 * 榜单 metric：只说有证据的话。
 *
 * 0 安装/0 评价时不拿“精选/审计通过”填充——全新库里种子包安装/评价
 * 全为 0，榜单前 5 照样上榜，兜底文案等于凭空发认证（F-1）。
 * 卡片上的“精选”徽章是 gated 的（仅 plugin.featured 时显示），榜单
 * 文案也必须守同一条线：没数据就说没数据。
 */
export function rankingMetric(key: RankingGroupKey, p: Pick<MarketplaceCard, 'installCount' | 'reviewCount' | 'ratingAvg' | 'publishedAt'>): string {
  // 飙升分本身不对外展示：行内只报真实安装数，与 popular 同口径；
  // 顺序（飙升 vs 安装量）由取数时的 sort 决定，不由这里决定。
  if (key === 'popular' || key === 'trending') {
    if (p.installCount > 0) return `${p.installCount} 次安装`
    return '暂无安装'
  }
  if (key === 'rating') {
    if ((p.reviewCount ?? 0) > 0) {
      return `${(p.ratingAvg ?? 0).toFixed(1)} ★ · ${p.reviewCount} 评`
    }
    return '暂无评价'
  }
  return p.publishedAt ? new Date(p.publishedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '刚刚上架'
}

/**
 * 四榜插件总数按 slug 去重（fullscan-1211 ⑧）：同一插件可同时进飙升/
 * 下载/口碑/新品多榜，四榜长度相加会把「15/20」说成比真实插件数还多。
 * 调用方传哪组榜就按哪组口径数——/hot 分母传资格过滤后的榜（D2#10），
 * 0 安装/0 评价被资格过滤的插件不计入总数。
 */
export function countUniqueRankPlugins(groups: PluginRankGroups): number {
  return new Set([
    ...groups.trending,
    ...groups.popular,
    ...groups.rating,
    ...groups.fresh,
  ].map((p) => p.slug)).size
}

/**
 * /hot 空态说明：有筛选词时说「未搜索到包含 X 的…」，无筛选词（只是当前
 * 领域没数据）时说领域空态，不把「没数据」误报成「搜不到」。
 */
export function hotEmptyDescription(filterQuery: string, searchedText: string, emptyText: string): string {
  return filterQuery.trim() ? searchedText : emptyText
}
