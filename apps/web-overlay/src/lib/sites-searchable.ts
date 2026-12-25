import type { HubSite } from '@/lib/navhub-api/types'

/**
 * 目录筛选的瘦身投影（/sites 首屏 60 条 + 懒加载全量索引共用同一份定义）。
 *
 * 为什么单独成文件：页面（服务端）投影当前页 60 条、索引接口
 * （GET /api/sites-index）投影全量、网格（客户端）消费索引，三处必须
 * 同形；各写一份迟早漂移（字段增删只改一处，筛选召回静默缩水）。
 *
 * 七字段口径：filterSitesByQuery 读 title/url/description/tags（四路
 * 匹配，砍 description/tags = 搜索召回静默缩水，不许为瘦身砍），
 * 卡片渲染读 id/title/description/url/iconKey，详情链接读 slug
 * （规范形态 /site/{slug}，缺失退 id，见 lib/seo/site-url）。
 * 整份 HubSite（relations/actions/liveMetrics/health/facets…）下发
 * 是 /sites HTML 2.35MB 的病灶（2026-12-26 公网实测 RSC 2.09MB /
 * 约 6,821 条全量 prop），投影 + 懒加载后每页只付当前页 60 条。
 */
export type SearchableSite = Pick<
  HubSite,
  'id' | 'slug' | 'title' | 'url' | 'description' | 'tags' | 'iconKey'
>

export function projectSearchableSites(all: HubSite[]): SearchableSite[] {
  return all.map((site) => ({
    id: site.id,
    slug: site.slug,
    title: site.title,
    url: site.url,
    description: site.description,
    tags: site.tags,
    iconKey: site.iconKey,
  }))
}

/**
 * GET /api/sites-index 的响应形状。truncated/failed 与目录页
 * loadSitesPage 同口径：取数不完整时客户端文案必须说「已取回」，
 * 不许把半截集合说成全站；failed=true 时 sites 可能为空，
 * 调用方如实呈现失败，绝不冒充「全站 0 个匹配」。
 */
export type SitesIndexPayload = {
  sites: SearchableSite[]
  totalSites: number
  truncated: boolean
  failed: boolean
}

function isSearchableSite(value: unknown): value is SearchableSite {
  if (typeof value !== 'object' || value === null) return false
  const site = value as Record<string, unknown>
  return typeof site.id === 'string' && site.id !== '' && typeof site.title === 'string'
}

/**
 * 索引 payload 的运行时校验：网络数据不可信，畸形响应（代理错误页、
 * 形状漂移）必须判失败走重试/深度搜索出口，而不是把坏数据当全量
 * 筛出假阴性「未匹配到」。
 */
export function parseSitesIndexPayload(value: unknown): SitesIndexPayload | null {
  if (typeof value !== 'object' || value === null) return null
  const payload = value as Record<string, unknown>
  if (!Array.isArray(payload.sites)) return null
  if (!payload.sites.every(isSearchableSite)) return null
  return {
    sites: payload.sites,
    totalSites:
      typeof payload.totalSites === 'number' ? payload.totalSites : payload.sites.length,
    truncated: payload.truncated === true,
    failed: payload.failed === true,
  }
}
