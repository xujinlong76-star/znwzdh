import { cacheLife, cacheTag } from 'next/cache'
import { hubGet } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { loadCategories, loadActiveCategoryCounts, categoryDisplayName } from '@/lib/server/categories'
import { descendantSiteCounts, sumCategoryCounts } from './category-totals'
import { categoryUrlKey, isHiddenCategory } from './category-url'
import {
  buildLlmsMarkdown,
  type LlmsCategoryEntry,
  type LlmsPluginEntry,
} from './llms-format'

export { buildLlmsMarkdown }

export async function renderLlmsDocument(origin: string, full: boolean): Promise<string> {
  'use cache'
  cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })
  cacheTag(HUB_CACHE_TAG)

  const [rawCategories, rawCounts, hotSitesRes, pluginsRes] = await Promise.all([
    loadCategories(300),
    loadActiveCategoryCounts(300),
    full ? hubGet<Array<{ id: string; title: string; url: string; description?: string | null }>>('/api/sites?status=active&limit=100', 0) : Promise.resolve(null),
    full ? hubGet<{ items?: LlmsPluginEntry[] }>('/api/plugins?limit=30&sort=featured', 0) : Promise.resolve(null),
  ])

  const counts = rawCategories && rawCounts ? descendantSiteCounts(rawCategories, rawCounts) : null
  const totalActiveSites = rawCounts ? sumCategoryCounts(rawCounts) : 0
  const categories: LlmsCategoryEntry[] = (rawCategories ?? [])
    .filter((c) => c.enabled !== false && !isHiddenCategory(c))
    .map((c) => {
      const isRoot = !c.parentId
      const count = isRoot ? (counts?.get(c.id) ?? 0) : (rawCounts?.get(c.id) ?? 0)
      return {
        id: c.id,
        slug: categoryUrlKey(c),
        title: categoryDisplayName(c, rawCategories ?? []),
        count,
        isRoot,
        parentId: c.parentId ?? null,
      }
    })

  return buildLlmsMarkdown({
    origin,
    full,
    totalActiveSites,
    categories,
    topSites: Array.isArray(hotSitesRes) ? hotSitesRes : undefined,
    plugins: Array.isArray(pluginsRes?.items) ? pluginsRes.items : undefined,
  })
}
