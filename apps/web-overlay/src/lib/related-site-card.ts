import type { HubSite } from './navhub-api/types'

/**
 * 站点详情页相关区卡片投影（fixall 2026-12-24 08:17，#844）。
 *
 * /site/[id] 服务端把 6 条完整 HubSite（约 20 字段：titleEn/
 * descriptionEn/screenshotKey/categoryId/tags/visitCount/trendScore/
 * health/source/facets/时间戳等）原样经 initialRelated 进 RSC flight，
 * 与 SSR 相关区卡片 HTML 内容重复下发；详情页是 sitemap 主体
 * （7,626 URL 大头，2026-12-24 08:18 CST 线上实测），单页小、
 * 全站面大。SiteDetailView 相关区实际只读 id/title/url/iconKey/
 * description（卡片 + 对比勾选 entry），其余字段首屏不可见、不该付费。
 *
 * 客户端标签相似补位（similarByTags）仍是 HubSite[]，与本投影经
 * mergeCompareCandidates 按 id 合并——两路都满足 CompareCandidate
 * 最小形态，卡片字段同名同义，不出现形状分叉。
 */
export type RelatedSiteCard = Pick<
  HubSite,
  'id' | 'url' | 'title' | 'description' | 'iconKey'
>

/** 单站投影：只保留相关区卡片与对比勾选真正消费的字段 */
export function projectRelatedSiteCard(site: HubSite): RelatedSiteCard {
  return {
    id: site.id,
    url: site.url,
    title: site.title,
    description: site.description,
    iconKey: site.iconKey,
  }
}

/** 批量投影（首屏 initialRelated 下发） */
export function projectRelatedSiteCards(sites: HubSite[]): RelatedSiteCard[] {
  return sites.map(projectRelatedSiteCard)
}
