import type { HubSite } from '@/lib/navhub-api/types'
import { clampMetaTitle } from './meta-title'
import { siteMetaDescription, type MetaFactField } from './site-description'

/**
 * 详情页 meta 单源组装（2026-12-25 线253 brief B期 PR1）：meta/OG 与
 * JSON-LD 两调用点只经此函数出参，标题模板与摘要口径不再双处维护。
 * JSON-LD 侧只取 description、name 保持 site.title 原文（调用方负责）；
 * 两处 categoryName 来源不同（meta 侧 resolveDetailCategoryName、
 * JSON-LD 侧 context.category?.title）但谓词等价，守卫三例钉死。
 * SEO 不造假：不写任何评分字段，不编造评分/排名/流量，
 * factFields 只走既有核验通道。
 */
export interface DetailMetaInput {
  site: Pick<HubSite, 'title' | 'description' | 'seoDescription' | 'tags'> & {
    url?: string | null
    actions?: HubSite['actions']
  }
  categoryName: string | null
  factFields?: MetaFactField[] | null
  /** broken 站失效明示（brokenSiteNotice.summary）：标题加【已失效】、摘要居首 */
  brokenSummary?: string | null
  /**
   * 预留不消费（C期 PR2 title 消歧接线，线208）：同名组计数由数据侧
   * 透传后在此消费，本 PR 只定入参形状，不做消歧、不宣称清零。
   */
  titleDupCount?: number
}

export function detailMeta(input: DetailMetaInput): { title: string; description: string } {
  const site = input.site
  const categoryName = input.categoryName?.trim() || null
  const brokenSummary = input.brokenSummary?.trim() || null
  const title = clampMetaTitle(
    brokenSummary
      ? `【已失效】${site.title} · ${categoryName ?? '站点详情'}`
      : `${site.title} · ${categoryName ?? '站点详情'}`,
  )
  const description = siteMetaDescription(site, categoryName, input.factFields, {
    brokenSummary,
  })
  return { title, description }
}
