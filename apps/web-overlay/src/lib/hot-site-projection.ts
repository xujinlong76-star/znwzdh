/**
 * /hot 站点双榜瘦身投影（2026-12-24 每小时维护，承接 #1431 /sites、
 * #1432 /videos、#1436 /brief、#1439 /marketplace 同型治理）。
 *
 * 服务端把趋势榜 + 新站榜各 30 条完整 HubSite 序列化进 flight
 * （2026-12-24 线上实测 /hot 556KB、flight 约 321K 字符），其中
 * titleEn/descriptionEn/status/source/facets/updatedAt/relations/
 * actions 与 health 的 httpStatus/latencyMs/redirectTo/error/
 * lastCheckedAt、liveMetrics 的 latestVersion/license/latencyMs
 * 渲染与筛选都不读。
 *
 * 只保留实际消费面：
 *  - 卡片渲染：id/title/description/url/iconKey/tags/visitCount
 *  - 关键词筛选：title/description/url/tags
 *  - 领域过滤（rank-mode filterByDomain）：categoryId/title/description/tags
 *  - 冷启动精选排序/徽章（curatedScore/curatedBadge）：tags/createdAt/
 *    visitCount/trendScore/description/health.ok/liveMetrics.githubStars
 *  - 热度模式判定（resolveHeatMode）：visitCount/trendScore
 * health/liveMetrics 只留被读的子字段，缺席时不带空对象。
 * 客户端重试重取（fetchTrendingMeta/fetchNewSites）同过投影，
 * 保证首帧与重取后状态同形。插件四榜不在本投影内（口径与
 * #1439 marketplace 榜单投影统一后跟进）。
 */
import type { HubSite } from '@/lib/navhub-api/types'

export interface HotSiteCard {
  id: HubSite['id']
  slug?: HubSite['slug']
  url: HubSite['url']
  title: HubSite['title']
  description?: HubSite['description']
  iconKey?: HubSite['iconKey']
  tags: HubSite['tags']
  categoryId: HubSite['categoryId']
  visitCount?: HubSite['visitCount']
  trendScore?: HubSite['trendScore']
  createdAt?: HubSite['createdAt']
  health?: { ok: boolean }
  liveMetrics?: { githubStars: number }
}

export function projectHotSite(site: HubSite): HotSiteCard {
  const card: HotSiteCard = {
    id: site.id,
    slug: site.slug,
    url: site.url,
    title: site.title,
    description: site.description,
    iconKey: site.iconKey,
    tags: site.tags,
    categoryId: site.categoryId,
    visitCount: site.visitCount,
    trendScore: site.trendScore,
    createdAt: site.createdAt,
  }
  if (site.health) card.health = { ok: site.health.ok }
  if (site.liveMetrics?.githubStars !== undefined) {
    card.liveMetrics = { githubStars: site.liveMetrics.githubStars }
  }
  return card
}

export function projectHotSites(sites: readonly HubSite[]): HotSiteCard[] {
  return sites.map(projectHotSite)
}
