/**
 * A4 决策对比台服务端取数（仅限 Server Component 调用，零进入客户端 JS）。
 *
 * 优先级：
 *   1. 直连中枢 API（/api/sites/:idOrSlug、/decision、/relations、/similar、同分类）；
 *   2. 中枢不可达或该 ref 未在中枢返回时，只读回退仓库内真实 navigation.json 种子
 *      （按 id/hubId 精确匹配，同类候选按同分类/共享标签从真实种子算出）。
 *
 * 严格遵守：不灌外部包、不编造缺失字段。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { hubGet, hubGetProbe } from '@/lib/server/hub'
import { loadSiteDecision } from '@/lib/server/site-decision'
import { loadSiteRelations } from '@/lib/server/site-relations'
import { categoryDisplayName, loadCategories, loadCategorySites, type HubCategory } from '@/lib/server/categories'
import type { HubSite } from '@/lib/navhub-api/types'
import { canonicalCompareSiteRef, type CompareDeskSuggestion } from '@/lib/compare-desk-refs'
import {
  buildCompareDeskMatrix,
  buildCompareDeskSite,
  type CompareDeskDedupedRef,
  type CompareDeskFallbackReason,
  type CompareDeskInputSite,
  type CompareDeskMatrix,
  type CompareDeskRawSite,
} from '@/lib/compare-desk'

interface NavSeedEntry {
  site: CompareDeskInputSite
  categoryTitle: string | null
}

interface NavSeedCache {
  path: string
  mtimeMs: number
  entries: NavSeedEntry[]
  byKey: Map<string, NavSeedEntry>
}

let navSeedCache: NavSeedCache | null = null

function resolveNavigationSeedPath(): string | null {
  const candidates = [
    join(process.cwd(), 'src', 'navsphere', 'content', 'navigation.json'),
    join(process.cwd(), 'apps', 'web-overlay', 'src', 'navsphere', 'content', 'navigation.json'),
    join(process.cwd(), 'apps', 'web', 'src', 'navsphere', 'content', 'navigation.json'),
  ]
  return candidates.find((p) => existsSync(p)) ?? null
}

interface RawNavItem {
  id?: string
  hubId?: string
  slug?: string
  title?: string
  href?: string
  description?: string
  icon?: string
  tags?: string[]
  enabled?: boolean
  health?: HubSite['health']
}

interface RawNavCategory {
  id?: string
  title?: string
  items?: RawNavItem[]
  subCategories?: RawNavCategory[]
}

function loadNavigationSeed(): NavSeedCache | null {
  const filePath = resolveNavigationSeedPath()
  if (!filePath) return null
  try {
    const mtimeMs = statSync(filePath).mtimeMs
    if (navSeedCache && navSeedCache.path === filePath && navSeedCache.mtimeMs === mtimeMs) {
      return navSeedCache
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { navigationItems?: RawNavCategory[] }
    const entries: NavSeedEntry[] = []
    const byKey = new Map<string, NavSeedEntry>()
    const walk = (cat: RawNavCategory) => {
      const catId = typeof cat.id === 'string' && cat.id.trim() ? cat.id.trim() : 'uncategorized'
      const catTitle = typeof cat.title === 'string' && cat.title.trim() ? cat.title.trim() : null
      for (const item of cat.items ?? []) {
        if (!item?.id || !item.title || !item.href || item.enabled === false) continue
        const site: CompareDeskInputSite = {
          id: item.id,
          ...(item.slug ? { slug: item.slug } : {}),
          title: item.title,
          url: item.href,
          description: item.description ?? null,
          iconKey: item.icon ?? null,
          tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string') : [],
          categoryId: catId,
          // navigation.json 不含实时 status/health，故意不填 status，避免误导失效与存活判定
          ...(item.health?.lastCheckedAt ? { health: item.health } : {}),
        }
        const entry: NavSeedEntry = { site, categoryTitle: catTitle }
        entries.push(entry)
        byKey.set(item.id, entry)
        if (item.hubId) byKey.set(item.hubId, entry)
        if (item.slug) byKey.set(item.slug.trim().toLowerCase(), entry)
      }
      for (const sub of cat.subCategories ?? []) walk(sub)
    }
    for (const root of parsed.navigationItems ?? []) walk(root)
    navSeedCache = { path: filePath, mtimeMs, entries, byKey }
    return navSeedCache
  } catch {
    return null
  }
}

function seedRelatedFor(
  entry: NavSeedEntry,
  seed: NavSeedCache,
): { categorySites: CompareDeskInputSite[]; similarSites: CompareDeskInputSite[] } {
  const categorySites: CompareDeskInputSite[] = []
  const selfTags = new Set((entry.site.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))
  const tagScored: Array<{ site: CompareDeskInputSite; overlap: number }> = []
  for (const other of seed.entries) {
    if (other.site.id === entry.site.id) continue
    if (other.site.categoryId === entry.site.categoryId && categorySites.length < 6) {
      categorySites.push(other.site)
    } else if (selfTags.size > 0) {
      const overlap = (other.site.tags ?? []).filter((t) => selfTags.has(t.trim().toLowerCase())).length
      if (overlap > 0) tagScored.push({ site: other.site, overlap })
    }
  }
  tagScored.sort((a, b) => b.overlap - a.overlap)
  return {
    categorySites,
    similarSites: tagScored.slice(0, 6).map((row) => row.site),
  }
}

function categoryTitleFromList(categories: HubCategory[] | null, categoryId: string | null | undefined): string | null {
  const id = (categoryId ?? '').trim()
  if (!id || !categories) return null
  const found = categories.find((c) => c.id === id && c.enabled !== false)
  return found ? categoryDisplayName(found, categories) : null
}

export const COMPARE_DESK_HUB_PROBE_TIMEOUT_MS = 10_000

async function resolveOneSite(ref: string, categories: HubCategory[] | null): Promise<CompareDeskRawSite | null> {
  const probe = await hubGetProbe<HubSite>(`/api/sites/${encodeURIComponent(ref)}`, 60, COMPARE_DESK_HUB_PROBE_TIMEOUT_MS)
  if (probe.status === 'ok' && probe.data.id) {
    const hubSite = probe.data
    const [decision, relations, similar, catRes] = await Promise.all([
      loadSiteDecision(hubSite.id).catch(() => null),
      loadSiteRelations(hubSite.id).catch(() => null),
      hubGet<HubSite[]>(`/api/sites/${encodeURIComponent(hubSite.id)}/similar?limit=6`, 300),
      hubSite.categoryId ? loadCategorySites(hubSite.categoryId, 8, 0, 300) : Promise.resolve(null),
    ])
    const categorySites = (catRes?.hits ?? [])
      .map((h) => h.site)
      .filter((s): s is HubSite => Boolean(s && s.id !== hubSite.id && s.status === 'active'))
      .slice(0, 6)
    const similarSites = Array.isArray(similar)
      ? similar.filter((s): s is HubSite => Boolean(s && s.id !== hubSite.id && s.status === 'active'))
      : []
    return {
      site: hubSite,
      decision,
      relations: Array.isArray(relations) ? relations : [],
      similarSites,
      categorySites,
      categoryTitle: categoryTitleFromList(categories, hubSite.categoryId),
      dataSource: 'hub',
      statusKnown: true,
      hubFallbackReason: null,
    }
  }

  const hubFallbackReason: CompareDeskFallbackReason =
    probe.status === 'miss' ? 'not-found-in-hub' : 'hub-unreachable'
  const seed = loadNavigationSeed()
  if (!seed) return null
  const entry = seed.byKey.get(ref) ?? seed.byKey.get(ref.toLowerCase()) ?? null
  if (!entry) return null
  const rel = seedRelatedFor(entry, seed)
  return {
    site: entry.site,
    decision: null,
    relations: [],
    categorySites: rel.categorySites,
    similarSites: rel.similarSites,
    categoryTitle: entry.categoryTitle,
    dataSource: 'navigation-seed',
    statusKnown: false,
    hubFallbackReason,
  }
}

export interface CompareDeskLoadResult {
  matrix: CompareDeskMatrix
  missingRefs: string[]
  dedupedRefs: CompareDeskDedupedRef[]
  hubDegraded: boolean
  suggestions: CompareDeskSuggestion[]
}

/** 批量加载对比台站点与可选推荐（仅真实站内数据）。 */
export async function loadCompareDeskData(refs: readonly string[], nowMs: number = Date.now()): Promise<CompareDeskLoadResult> {
  const [categories, suggestionsResult] = await Promise.all([
    loadCategories(3600),
    loadCompareDeskSuggestionsWithMeta(refs, 8),
  ])
  const resolved = await Promise.all(refs.map((ref) => resolveOneSite(ref, categories)))
  const rawSites: CompareDeskRawSite[] = []
  const missingRefs: string[] = []
  const dedupedRefs: CompareDeskDedupedRef[] = []
  const seenIds = new Map<string, { canonicalRef: string; title: string }>()
  let hubDegraded = suggestionsResult.hubDegraded
  for (let i = 0; i < refs.length; i++) {
    const reqRef = refs[i]!
    const item = resolved[i]
    if (!item) {
      missingRefs.push(reqRef)
      continue
    }
    if (item.dataSource === 'navigation-seed') hubDegraded = true
    const existing = seenIds.get(item.site.id)
    if (existing) {
      dedupedRefs.push({
        ref: reqRef,
        canonicalRef: existing.canonicalRef,
        title: existing.title,
      })
      continue
    }
    const canonicalRef = canonicalCompareSiteRef(item.site)
    seenIds.set(item.site.id, { canonicalRef, title: item.site.title })
    rawSites.push(item)
  }
  const built = rawSites.map((raw) => buildCompareDeskSite(raw, nowMs))
  return {
    matrix: buildCompareDeskMatrix(built),
    missingRefs,
    dedupedRefs,
    hubDegraded,
    suggestions: suggestionsResult.suggestions,
  }
}

async function loadCompareDeskSuggestionsWithMeta(
  excludeRefs: readonly string[],
  limit = 8,
): Promise<{ suggestions: CompareDeskSuggestion[]; hubDegraded: boolean }> {
  const exclude = new Set(excludeRefs.map((r) => r.trim().toLowerCase()))
  const [hubSites, categories] = await Promise.all([
    hubGet<HubSite[]>('/api/sites?status=active&limit=20', 300),
    loadCategories(3600),
  ])
  const out: CompareDeskSuggestion[] = []
  if (Array.isArray(hubSites) && hubSites.length > 0) {
    for (const s of hubSites) {
      if (!s?.id || !s.title || !s.url) continue
      const ref = canonicalCompareSiteRef(s)
      if (exclude.has(s.id.toLowerCase()) || exclude.has(ref.toLowerCase())) continue
      out.push({
        ref,
        id: s.id,
        slug: s.slug ?? null,
        title: s.title,
        url: s.url,
        categoryTitle: categoryTitleFromList(categories, s.categoryId),
      })
      if (out.length >= limit) return { suggestions: out, hubDegraded: false }
    }
    return { suggestions: out, hubDegraded: false }
  }
  const seed = loadNavigationSeed()
  if (!seed) return { suggestions: [], hubDegraded: true }
  for (const entry of seed.entries) {
    const s = entry.site
    const ref = canonicalCompareSiteRef(s)
    if (exclude.has(s.id.toLowerCase()) || exclude.has(ref.toLowerCase())) continue
    out.push({
      ref,
      id: s.id,
      slug: s.slug ?? null,
      title: s.title,
      url: s.url,
      categoryTitle: entry.categoryTitle,
    })
    if (out.length >= limit) break
  }
  return { suggestions: out, hubDegraded: true }
}

/** 从中枢（降级回退 navigation.json）读取真实可对比站点建议列表。 */
export async function loadCompareDeskSuggestions(
  excludeRefs: readonly string[],
  limit = 8,
): Promise<CompareDeskSuggestion[]> {
  const result = await loadCompareDeskSuggestionsWithMeta(excludeRefs, limit)
  return result.suggestions
}
