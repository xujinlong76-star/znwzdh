import type {
  HubSimilarSiteMatch,
  HubSimilarSitesReport,
  HubSimilarTargetProfile,
} from './navhub-api/similar'
import type { HubSite } from './navhub-api/types'

/**
 * 相似报告首屏投影（fixall 2026-12-24 06:17，#844）。
 *
 * /similar/[domain] 服务端把整份报告经 props 下发：items 36 条 +
 * ecosystemItems 约 61 条 + target，每条 match 内嵌完整 HubSite
 * （descriptionEn/screenshotKey/visitCount/facets/relations/
 * createdAt 等约 20 字段），与 SSR 卡片 HTML 内容重复、再进 RSC
 * flight。线上实测 /similar/chatgpt.com 554,870B（脚本/flight
 * 274KB，未消费字段各出现 98 次）、/similar/notion.so 547,129B、
 * /similar/github.com 550,883B（2026-12-24 06:2x CST）。
 *
 * 客户端岛（similar-hub-client / similar-sites-explorer /
 * similar-compare-dialog / similar-helpers 决策兜底）实际只读
 * site 的 id/slug/url/title/titleEn/description/iconKey/tags/
 * categoryId/trendScore 与 health.ok/latencyMs、
 * liveMetrics.openSource；match/target 其余字段（breakdown/
 * sharedTags/decision/rank 等）是卡片真渲染内容，保留。
 *
 * 客户端重取（lookupSimilarSites / fetchSiteSimilarInsights
 * 回填）同样过本投影，岛内 state 只有一种形状，不出现首帧
 * 瘦身/重取全量的类型分叉。完整 HubSite 结构上可赋给
 * SimilarSiteCard，站外调用方传全量报告不破。
 */
export type SimilarSiteCard = Pick<
  HubSite,
  | 'id'
  | 'slug'
  | 'url'
  | 'title'
  | 'titleEn'
  | 'description'
  | 'iconKey'
  | 'tags'
  | 'categoryId'
  | 'trendScore'
> & {
  health?: { ok: boolean; latencyMs?: number | null }
  liveMetrics?: { openSource?: boolean }
}

export type SimilarMatchCard = Omit<HubSimilarSiteMatch, 'site'> & {
  site: SimilarSiteCard
}

export type SimilarTargetCard = Omit<HubSimilarTargetProfile, 'site'> & {
  site: SimilarSiteCard
}

export type SimilarReportCard = Omit<
  HubSimilarSitesReport,
  'target' | 'items' | 'ecosystemItems'
> & {
  target: SimilarTargetCard | null
  items: SimilarMatchCard[]
  ecosystemItems?: SimilarMatchCard[]
}

/** 单站投影：只保留相似卡片/横评/决策兜底真正消费的字段 */
export function projectSimilarSiteCard(site: HubSite): SimilarSiteCard {
  return {
    id: site.id,
    slug: site.slug,
    url: site.url,
    title: site.title,
    titleEn: site.titleEn,
    description: site.description,
    iconKey: site.iconKey,
    tags: site.tags,
    categoryId: site.categoryId,
    trendScore: site.trendScore,
    health: site.health
      ? { ok: site.health.ok, latencyMs: site.health.latencyMs }
      : undefined,
    liveMetrics: site.liveMetrics
      ? { openSource: site.liveMetrics.openSource }
      : undefined,
  }
}

function projectMatch(match: HubSimilarSiteMatch): SimilarMatchCard {
  return { ...match, site: projectSimilarSiteCard(match.site) }
}

/** 整份报告投影（首屏 initialReport 与客户端重取回填共用） */
export function projectSimilarReport(
  report: HubSimilarSitesReport,
): SimilarReportCard {
  return {
    ...report,
    target: report.target
      ? { ...report.target, site: projectSimilarSiteCard(report.target.site) }
      : null,
    items: report.items.map(projectMatch),
    ecosystemItems: report.ecosystemItems?.map(projectMatch),
  }
}
