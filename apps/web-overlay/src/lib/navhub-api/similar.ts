/**
 * NavHub 中枢 API 客户端子模块：SimilarSites 多信号相似发现。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import type { DegradedHandler } from '../degrade'
import { degrade, readSignal } from './core'
import type { HubAlternativeHealthGate, HubAlternativeTier, HubSite } from './types'

/* ---------------------- SimilarSites 多信号相似发现 ---------------------- */

export type HubSimilarScopeFilter = 'all' | 'same-category' | 'cross-category'
export type HubSimilarSortBy = 'similarity' | 'popularity' | 'latency' | 'tags'
export type HubSimilarPricingTier = 'open-source' | 'free' | 'freemium' | 'paid' | 'unknown'
export type HubSimilarScenarioGroup =
  | 'featured'
  | 'ai-dev'
  | 'productivity'
  | 'media'
  | 'cloud-biz'
  | 'commerce'

export interface HubSimilarDecisionAttributes {
  cnDirect: boolean
  pricing: HubSimilarPricingTier
  noLogin: boolean
  zhNative: boolean
  isTrending: boolean
}

export interface HubSimilarAppliedConstraints {
  rawQuery: string
  baseQuery: string
  cnDirectOnly?: boolean
  openSourceOnly?: boolean
  freeOnly?: boolean
  noLoginOnly?: boolean
  zhNativeOnly?: boolean
  labels: string[]
}

export interface HubSimilarExternalPreview {
  url: string
  host: string
  title: string | null
  description: string | null
  liveFetched: boolean
}

export interface HubSimilarSignalBreakdown {
  tags: number
  semantic: number
  category: number
  facets: number
  graph: number
}

export interface HubSimilarSiteMatch {
  site: HubSite
  categoryName: string | null
  parentCategoryName: string | null
  displayTarget?: string
  similarityPercent: number
  siteRank: number
  categoryRank: number
  sameCategory: boolean
  sameParentCategory: boolean
  relationType: string | null
  relationNote: string | null
  isOpenSource: boolean
  isHealthy: boolean
  isSameBrand: boolean
  sharedTags: string[]
  uniqueTags: string[]
  sharedFacets: string[]
  reasons: string[]
  /** 平替分级：alternative 边=A「对标平替」，无边=C「同类站点」；老中枢缺字段不升级宣称 */
  tier?: HubAlternativeTier
  claimLabel?: string
  healthGate?: HubAlternativeHealthGate
  matchSummary?: string
  decision?: HubSimilarDecisionAttributes
  breakdown: HubSimilarSignalBreakdown
}

export interface HubSimilarTargetProfile {
  site: HubSite
  categoryName: string | null
  parentCategoryName: string | null
  displayTarget?: string
  siteRank: number
  totalActiveSites: number
  categoryRank: number
  categoryTotal: number
  isOpenSource: boolean
  decision?: HubSimilarDecisionAttributes
}

export interface HubSimilarSitesSummary {
  totalFound: number
  sameCategoryCount: number
  crossCategoryCount: number
  openSourceCount: number
  healthyCount: number
  sameBrandCount: number
  cnDirectCount?: number
  freeCount?: number
  noLoginCount?: number
  zhNativeCount?: number
  trendingCount?: number
  topSharedTags: Array<{ tag: string; count: number }>
  categories: Array<{ id: string; name: string; count: number }>
  signalMode: 'hybrid-vector' | 'hybrid-lexical'
}

export interface HubSimilarSitesReport {
  matchType: 'exact-site' | 'matched-site' | 'topic-discovery'
  query: string
  target: HubSimilarTargetProfile | null
  summary: HubSimilarSitesSummary
  items: HubSimilarSiteMatch[]
  /** 返回集至少一条 usableClaim 才成立的「仍可正常使用」宣称资格（core 同口径） */
  carryoverUsable?: boolean
  ecosystemItems?: HubSimilarSiteMatch[]
  appliedConstraints?: HubSimilarAppliedConstraints | null
  externalPreview?: HubSimilarExternalPreview | null
}

export interface HubSimilarQueryParams {
  limit?: number
  scope?: HubSimilarScopeFilter
  categoryId?: string
  openSource?: boolean
  healthyOnly?: boolean
  excludeSameBrand?: boolean
  tag?: string
  sort?: HubSimilarSortBy
}

export interface HubSimilarSuggestion {
  id: string
  title: string
  url: string
  displayTarget?: string
  iconKey: string | null
  description: string | null
  categoryName: string | null
  tags: string[]
  scenarioGroup?: Exclude<HubSimilarScenarioGroup, 'featured'>
  decision?: HubSimilarDecisionAttributes
  similarCount?: number
  topAlternatives?: Array<{
    id: string
    title: string
    url: string
    iconKey: string | null
    similarityPercent: number
    /** suggestions 恒 tier=C「同类站点」，永不冒充 A */
    tier?: HubAlternativeTier
    claimLabel?: string
    healthGate?: HubAlternativeHealthGate
  }>
}

// 拼相似站点查询串：只传非默认值的筛选条件
function buildSimilarSearchParams(params?: HubSimilarQueryParams): string {
  const sp = new URLSearchParams()
  if (params?.limit) sp.set('limit', String(params.limit))
  if (params?.scope && params.scope !== 'all') sp.set('scope', params.scope)
  if (params?.categoryId) sp.set('categoryId', params.categoryId)
  if (params?.openSource) sp.set('openSource', '1')
  if (params?.healthyOnly) sp.set('healthyOnly', '1')
  if (params?.excludeSameBrand) sp.set('excludeSameBrand', '1')
  if (params?.tag) sp.set('tag', params.tag)
  if (params?.sort && params.sort !== 'similarity') sp.set('sort', params.sort)
  return sp.toString()
}

/** 指定站点的多信号相似站分析报告（走 Next BFF：原生中枢优先 + 零停机无缝降级） */
export async function fetchSiteSimilarInsights(
  siteId: string,
  params?: HubSimilarQueryParams,
  onDegraded?: DegradedHandler,
  signal?: AbortSignal,
): Promise<HubSimilarSitesReport | null> {
  return degrade<HubSimilarSitesReport | null>(
    null,
    async () => {
      const sp = new URLSearchParams(buildSimilarSearchParams(params))
      sp.set('mode', 'insights')
      sp.set('siteId', siteId)
      const res = await fetch(`/api/similar?${sp.toString()}`, {
        headers: { accept: 'application/json' },
        signal: readSignal(signal),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as HubSimilarSitesReport
    },
    onDegraded,
    signal,
  )
}

/** 输入任意网址/域名/站点名/关键词查找相似站点（SimilarSites 风格） */
export async function lookupSimilarSites(
  query: string,
  params?: HubSimilarQueryParams,
  onDegraded?: DegradedHandler,
  signal?: AbortSignal,
): Promise<HubSimilarSitesReport | null> {
  const q = query.trim()
  if (!q) return null
  return degrade<HubSimilarSitesReport | null>(
    null,
    async () => {
      const sp = new URLSearchParams(buildSimilarSearchParams(params))
      sp.set('mode', 'lookup')
      sp.set('q', q)
      const res = await fetch(`/api/similar?${sp.toString()}`, {
        headers: { accept: 'application/json' },
        signal: readSignal(signal),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as HubSimilarSitesReport
    },
    onDegraded,
    signal,
  )
}

/** 获取 /similar 发现页精选种子站 */
export async function fetchSimilarSuggestions(
  limit = 12,
  onDegraded?: DegradedHandler,
  signal?: AbortSignal,
): Promise<{ totalActiveSites: number; items: HubSimilarSuggestion[] }> {
  return degrade(
    { totalActiveSites: 0, items: [] },
    async () => {
      const res = await fetch(`/api/similar?mode=suggestions&limit=${limit}`, {
        headers: { accept: 'application/json' },
        signal: readSignal(signal),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as { totalActiveSites: number; items: HubSimilarSuggestion[] }
    },
    onDegraded,
    signal,
  )
}
