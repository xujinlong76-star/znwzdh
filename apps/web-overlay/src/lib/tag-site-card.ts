import type { HubSite } from './navhub-api/types'

/**
 * 标签结果页首屏卡片投影（fixall 2026-12-24 05:47，#844）。
 *
 * /tags/[slug] 服务端取 100 条完整 HubSite（约 20 字段：titleEn/
 * descriptionEn/screenshotKey/categoryId/visitCount/trendScore/health/
 * source/facets/createdAt/updatedAt 等）原样经 props 进 RSC flight，
 * 与 SSR 卡片 HTML 内容重复下发；线上实测 /tags/开源 764,749B、
 * /tags/免费额度 748,493B（2026-12-24 05:55 CST）。TagResultsBoard
 * 实际只读 id/slug/title/url/description/iconKey/tags（筛选+卡片+收藏，
 * slug 供卡片详情链出规范 /site/{slug}、免 UUID 一跳 301）
 * 与 status（重试回填时过滤 active），其余字段首屏不可见、不该付费。
 *
 * 客户端重试（searchSites 回填）同样过本投影，岛内 state 只有一种
 * 形状，不出现首帧瘦身/重试全量的类型分叉。
 */
export type TagSiteCard = Pick<
  HubSite,
  'id' | 'slug' | 'url' | 'title' | 'description' | 'iconKey' | 'tags' | 'status'
>

/** 单站投影：只保留标签卡片与筛选真正消费的字段 */
export function projectTagSiteCard(site: HubSite): TagSiteCard {
  return {
    id: site.id,
    slug: site.slug,
    url: site.url,
    title: site.title,
    description: site.description,
    iconKey: site.iconKey,
    tags: site.tags,
    status: site.status,
  }
}

/** 批量投影（首屏 initialSites 与重试回填共用） */
export function projectTagSiteCards(sites: HubSite[]): TagSiteCard[] {
  return sites.map(projectTagSiteCard)
}
