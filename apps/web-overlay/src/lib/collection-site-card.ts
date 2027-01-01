import type { HubCollectionDetailSite } from './navhub-api/collections'

/**
 * 合集详情页首屏卡片投影（每小时维护 2026-12-24 06:28，#844）。
 *
 * /collections/[slug] 服务端把完整 HubCollectionDetailSite（约 28
 * 字段：categoryId/tags/status/health/titleEn/descriptionEn/
 * screenshotKey/visitCount/trendScore/facets/时间戳等）原样经 props
 * 进 RSC flight，与 SSR 卡片 HTML 内容重复下发；线上实测
 * /collections/ai-coding 161,431B、/collections/editors-picks
 * 212,445B、/collections/agentic-ai 182,449B（2026-12-24 06:35
 * CST）。CollectionDetailView 实际只读 id/slug/title/url/iconKey/
 * description/collectionNote（slug 供 siteDetailPath 构造规范内链，
 * 丢弃会使合集页内链退回 /site/{uuid} 多一跳重定向）（筛选、卡片、收藏、复制链接、书签
 * 导出、路线图打卡全量核对），其余字段首屏不可见、不该付费。
 *
 * 客户端重试（fetchCollectionDetail 回填）同样过本投影，岛内
 * state 只有一种形状，不出现首帧瘦身/重试全量的类型分叉。
 */
export type CollectionSiteCard = Pick<
  HubCollectionDetailSite,
  'id' | 'slug' | 'url' | 'title' | 'description' | 'iconKey' | 'collectionNote'
>

/** 单站投影：只保留合集卡片与筛选真正消费的字段 */
export function projectCollectionSiteCard(site: HubCollectionDetailSite): CollectionSiteCard {
  return {
    id: site.id,
    slug: site.slug ?? null,
    url: site.url,
    title: site.title,
    description: site.description,
    iconKey: site.iconKey,
    collectionNote: site.collectionNote,
  }
}

/** 批量投影（首屏 initialSites 与重试回填共用） */
export function projectCollectionSiteCards(
  sites: HubCollectionDetailSite[],
): CollectionSiteCard[] {
  return sites.map(projectCollectionSiteCard)
}
