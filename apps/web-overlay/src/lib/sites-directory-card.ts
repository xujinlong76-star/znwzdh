import type { HubSite } from './navhub-api/types'

/**
 * /sites 目录页卡片投影（战略轮次190，2026-12-24，#844）。
 *
 * 线上 /sites 200/2,402,120B（2026-12-24 08:35 CST 实测，枢纽页最大）：
 * searchableSites 已是六字段投影，但当前页 initialSites 仍把 60 条完整
 * HubSite（relations/actions/liveMetrics/health/facets/titleEn/
 * descriptionEn/时间戳等）原样进 RSC flight，与 searchableSites 中
 * 同 60 条重复下发。客户端网格实际只读 id/title/url/description/
 * tags/iconKey（筛选四字段 + 卡片渲染），其余字段首屏不可见。
 *
 * 本投影与 SearchableSite 同形，initial 与筛选结果共用一种形状，
 * 不出现分叉；条数与排序不变，信号仍由 directorySignals 单独下发。
 */
export type SitesDirectoryCard = Pick<
  HubSite,
  'id' | 'title' | 'url' | 'description' | 'tags' | 'iconKey'
>

/** 批量投影（/sites 首屏 initialSites 与全量 searchableSites 共用） */
export function projectSitesDirectoryCards(all: HubSite[]): SitesDirectoryCard[] {
  return all.map((site) => ({
    id: site.id,
    title: site.title,
    url: site.url,
    description: site.description,
    tags: site.tags,
    iconKey: site.iconKey,
  }))
}
