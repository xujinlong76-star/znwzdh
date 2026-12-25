/**
 * A5 今日简报活信息岛 · 客户端纯数据与缓存层。
 *
 * 纪律（与 /brief、/drama、/scenes、site-health 同口径，绝不重写）：
 *  - 零服务端模块 import：只走公开只读接口与客户端纯函数；
 *  - 零假数据 / 零编热度 / 零编时间戳：空源、无变化、过期源一律返回 null 不渲染；
 *  - 源挂 / HTTP 503 / 网络异常 / 脏 JSON：降级回落本地旧缓存并保留真实缓存时间；
 *  - 热榜缓存严格遵守 48h 熔断（复用 isHotlistCacheExpired），超期不复活冒充今日；
 *  - 关闭总开关、关闭单域或一键关闭本地个性化时，对应请求与本地存储读取严格为零；
 *  - 个性化仅读本机 navhub.favorites.v1 / navhub.watchlist.v1，不外传用户清单。
 */
import { readRaw, writeRaw } from './browser-storage'
import { formatDramaMetricValue, type UnifiedDrama } from './drama-unified'
import { FAVORITES_STORAGE_KEY, parseFavorites } from './favorites-storage'
import { formatHotValue, localizeHotLabel } from './format-hot-value'
import { sanitizeUserCopy } from './homepage-slim'
import {
  HOTLIST_CACHE_EXPIRED_MS,
  formatFreshness,
  formatFullTimestamp,
  isHotlistCacheExpired,
  type HotlistSourceStatus,
} from './relative-time'
import { safeHref } from './safe-url'
import {
  WATCHLIST_STORAGE_KEY,
  isReminderDue,
  isReservedEntry,
  isReservedPremiereDue,
  type WatchEntry,
} from './watchlist'

export type BriefIslandDomainId = 'hotlist' | 'drama' | 'favorites-health' | 'scenes'

export interface BriefIslandDomainMeta {
  id: BriefIslandDomainId
  label: string
  description: string
  usesLocalData: boolean
}

export const BRIEF_ISLAND_DOMAINS: readonly BriefIslandDomainMeta[] = [
  { id: 'hotlist', label: '热榜', description: '复用 /api/hotlist 缓存源', usesLocalData: false },
  { id: 'drama', label: '追剧更新', description: '复用统一快照与本地追剧清单', usesLocalData: true },
  { id: 'favorites-health', label: '收藏存活变化', description: '仅查本地收藏的巡检状态变化', usesLocalData: true },
  { id: 'scenes', label: '场景包今日入口', description: '按日期轮换真实站内场景包', usesLocalData: false },
] as const

export const BRIEF_ISLAND_PREFS_KEY = 'navhub.brief-island.prefs.v1'
export const BRIEF_ISLAND_CACHE_KEY = 'navhub.brief-island.cache.v1'
/** 单次挂载最多探测的本地收藏站点数（避免首页请求风暴） */
export const MAX_FAVORITE_PROBES = 5
/** 非热榜域旧缓存本地保留上限：7 天（展示时仍如实标明缓存时间） */
export const NON_HOTLIST_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60_000

const HOTLIST_MAX_SOURCES = 3
const HOTLIST_MAX_ITEMS_PER_SOURCE = 2
const DRAMA_MAX_ITEMS = 4
const SCENES_MAX_ITEMS = 4

export interface BriefIslandPrefs {
  enabled: boolean
  expanded: boolean
  localPersonalization: boolean
  enabledDomains: Record<BriefIslandDomainId, boolean>
}

export const BRIEF_ISLAND_DEFAULT_PREFS: BriefIslandPrefs = {
  enabled: true,
  expanded: true,
  localPersonalization: true,
  enabledDomains: {
    hotlist: true,
    drama: true,
    'favorites-health': true,
    scenes: true,
  },
}

/* ----------------------------- 数据形状定义 ----------------------------- */

export interface BriefIslandHotlistItem {
  title: string
  url: string
  hotValue: number | null
  hotText: string | null
  hotLabel: string | null
}

export interface BriefIslandHotlistSource {
  id: string
  name: string
  homeUrl: string
  status: 'ok' | 'stale'
  fetchedAt: number | null
  items: BriefIslandHotlistItem[]
}

export interface BriefIslandHotlistSection {
  sourceTimestamp: number | null
  isStale: boolean
  sources: BriefIslandHotlistSource[]
}

export interface BriefIslandDramaItem {
  id: string
  title: string
  url: string | null
  releaseDate: string | null
  scheduleStatus: 'upcoming' | 'delayed' | 'suspected_live' | 'released' | null
  rankLabel: string | null
  metricText: string | null
  isPeakMetric: boolean
  platform: string | null
}

export interface BriefIslandLocalWatchItem {
  key: string
  title: string
  platformTitle: string
  playUrl: string | null
  episode: number
  reserved: boolean
  premiereDate: string | null
}

export interface BriefIslandDramaSection {
  sourceTimestamp: number | null
  snapshotDate: string | null
  items: BriefIslandDramaItem[]
  localDue: BriefIslandLocalWatchItem[]
}

export interface FavoriteHealthChangeItem {
  siteId: string
  title: string
  kind: 'degraded' | 'recovered'
  checkedAt: number
  previousCheckedAt: number
}

export interface BriefIslandFavoritesHealthSection {
  sourceTimestamp: number | null
  items: FavoriteHealthChangeItem[]
  probedCount: number
}

export interface BriefIslandSceneItem {
  id: string
  title: string
  description: string
  siteCount: number
  resolvedStepCount: number
  stepCount: number
  updatedAt: number | null
}

export interface BriefIslandScenesSection {
  sourceTimestamp: number | null
  dateKey: string
  isDegraded: boolean
  items: BriefIslandSceneItem[]
}

export interface BriefIslandSectionMap {
  hotlist: BriefIslandHotlistSection
  drama: BriefIslandDramaSection
  'favorites-health': BriefIslandFavoritesHealthSection
  scenes: BriefIslandScenesSection
}

export interface BriefIslandCacheEntry<T> {
  data: T
  cachedAt: number
  sourceTimestamp: number | null
}

export type BriefIslandCache = {
  [K in BriefIslandDomainId]?: BriefIslandCacheEntry<BriefIslandSectionMap[K]>
}

export type BriefIslandDomainStatus = 'ok' | 'stale' | 'empty' | 'unavailable' | 'disabled' | 'aborted'

export interface BriefIslandDomainResult<T> {
  status: BriefIslandDomainStatus
  data: T | null
  cachedAt: number | null
  fromCache: boolean
  degradedReason: string | null
}

export interface BriefIslandSnapshot {
  updatedAt: number
  domains: {
    [K in BriefIslandDomainId]: BriefIslandDomainResult<BriefIslandSectionMap[K]>
  }
}

export interface BriefIslandFavoriteLike {
  siteId: string
  title: string
  href: string
  createdAt?: number
  updatedAt?: number
}

export interface HealthHistoryCheckPoint {
  ok: boolean
  checkedAt: number
}

export type BriefIslandFetchImpl = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>
export type BriefIslandReadStorage = (key: string) => string | null

/* ----------------------------- 偏好与缓存读写 ----------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asPositiveTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

export function parseBriefIslandPrefs(raw: string | null | undefined): BriefIslandPrefs {
  if (!raw) {
    return {
      ...BRIEF_ISLAND_DEFAULT_PREFS,
      enabledDomains: { ...BRIEF_ISLAND_DEFAULT_PREFS.enabledDomains },
    }
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return parseBriefIslandPrefs(null)
    const rawDomains = isRecord(parsed.enabledDomains) ? parsed.enabledDomains : {}
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : BRIEF_ISLAND_DEFAULT_PREFS.enabled,
      expanded: typeof parsed.expanded === 'boolean' ? parsed.expanded : BRIEF_ISLAND_DEFAULT_PREFS.expanded,
      localPersonalization:
        typeof parsed.localPersonalization === 'boolean'
          ? parsed.localPersonalization
          : BRIEF_ISLAND_DEFAULT_PREFS.localPersonalization,
      enabledDomains: {
        hotlist: typeof rawDomains.hotlist === 'boolean' ? rawDomains.hotlist : true,
        drama: typeof rawDomains.drama === 'boolean' ? rawDomains.drama : true,
        'favorites-health':
          typeof rawDomains['favorites-health'] === 'boolean' ? rawDomains['favorites-health'] : true,
        scenes: typeof rawDomains.scenes === 'boolean' ? rawDomains.scenes : true,
      },
    }
  } catch {
    return parseBriefIslandPrefs(null)
  }
}

export function readBriefIslandPrefs(): BriefIslandPrefs {
  return parseBriefIslandPrefs(readRaw(BRIEF_ISLAND_PREFS_KEY))
}

export function writeBriefIslandPrefs(prefs: BriefIslandPrefs): void {
  writeRaw(BRIEF_ISLAND_PREFS_KEY, JSON.stringify(prefs))
}

export function parseBriefIslandCache(raw: string | null | undefined): BriefIslandCache {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return {}
    const out: BriefIslandCache = {}
    for (const meta of BRIEF_ISLAND_DOMAINS) {
      const entry = parsed[meta.id]
      if (!isRecord(entry) || !isRecord(entry.data)) continue
      const cachedAt = asPositiveTimestamp(entry.cachedAt)
      if (cachedAt === null) continue
      const sourceTimestamp = asPositiveTimestamp(entry.sourceTimestamp)
      if (meta.id === 'hotlist') {
        out.hotlist = { data: entry.data as unknown as BriefIslandHotlistSection, cachedAt, sourceTimestamp }
      } else if (meta.id === 'drama') {
        out.drama = { data: entry.data as unknown as BriefIslandDramaSection, cachedAt, sourceTimestamp }
      } else if (meta.id === 'favorites-health') {
        out['favorites-health'] = {
          data: entry.data as unknown as BriefIslandFavoritesHealthSection,
          cachedAt,
          sourceTimestamp,
        }
      } else if (meta.id === 'scenes') {
        out.scenes = { data: entry.data as unknown as BriefIslandScenesSection, cachedAt, sourceTimestamp }
      }
    }
    return out
  } catch {
    return {}
  }
}

export function readBriefIslandCache(): BriefIslandCache {
  return parseBriefIslandCache(readRaw(BRIEF_ISLAND_CACHE_KEY))
}

export function writeBriefIslandCache(cache: BriefIslandCache): void {
  writeRaw(BRIEF_ISLAND_CACHE_KEY, JSON.stringify(cache))
}

export function shanghaiDateKey(ts: number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ts))
}

export function formatIslandTimestamp(ts: number | null | undefined, now: number = Date.now()): {
  relative: string | null
  full: string | null
} {
  return {
    relative: formatFreshness(ts, now),
    full: formatFullTimestamp(ts),
  }
}

/* ----------------------------- 四域纯提取函数 ----------------------------- */

export function extractHotlistSection(raw: unknown, now: number = Date.now()): BriefIslandHotlistSection | null {
  if (!isRecord(raw) || !Array.isArray(raw.sources)) return null
  const validSources: BriefIslandHotlistSource[] = []

  for (const src of raw.sources) {
    if (!isRecord(src)) continue
    const id = typeof src.id === 'string' ? src.id.trim() : ''
    const name = typeof src.name === 'string' ? sanitizeUserCopy(src.name) : ''
    const homeUrl = typeof src.homeUrl === 'string' ? safeHref(src.homeUrl, '') : ''
    const status = src.status as HotlistSourceStatus
    if (!id || !name || !homeUrl) continue
    if (status !== 'ok' && status !== 'stale') continue
    if (!Array.isArray(src.items) || src.items.length === 0) continue

    const fetchedAt = asPositiveTimestamp(src.fetchedAt)
    if (isHotlistCacheExpired(status, fetchedAt, now)) continue

    const items: BriefIslandHotlistItem[] = []
    for (const item of src.items) {
      if (!isRecord(item)) continue
      const title = typeof item.title === 'string' ? sanitizeUserCopy(item.title) : ''
      const url = typeof item.url === 'string' ? safeHref(item.url, '') : ''
      if (!title || !url) continue
      const hotValue =
        typeof item.hotValue === 'number' && Number.isFinite(item.hotValue) && item.hotValue > 0
          ? item.hotValue
          : null
      const hotText = formatHotValue(hotValue)
      const hotLabel = localizeHotLabel(typeof item.hotLabel === 'string' ? item.hotLabel : null)
      items.push({ title, url, hotValue, hotText, hotLabel })
      if (items.length >= HOTLIST_MAX_ITEMS_PER_SOURCE) break
    }
    if (items.length === 0) continue
    validSources.push({ id, name, homeUrl, status, fetchedAt, items })
  }

  if (validSources.length === 0) return null
  // 健康源优先，同态保原顺序
  validSources.sort((a, b) => (a.status === b.status ? 0 : a.status === 'ok' ? -1 : 1))
  const picked = validSources.slice(0, HOTLIST_MAX_SOURCES)
  const timestamps = picked.map((s) => s.fetchedAt).filter((t): t is number => t !== null)
  const sourceTimestamp = timestamps.length > 0 ? Math.min(...timestamps) : null
  const isStale = picked.some((s) => s.status === 'stale')
  return { sourceTimestamp, isStale, sources: picked }
}

function parseWatchlistRaw(raw: string | null | undefined): WatchEntry[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as WatchEntry[]) : []
  } catch {
    return []
  }
}

export function extractLocalDueWatchItems(entries: readonly WatchEntry[], now: number = Date.now()): BriefIslandLocalWatchItem[] {
  const nowDate = new Date(now)
  const due: BriefIslandLocalWatchItem[] = []
  for (const entry of entries) {
    if (!entry || typeof entry.key !== 'string' || typeof entry.title !== 'string') continue
    const reserved = isReservedEntry(entry)
    const isDue = reserved ? isReservedPremiereDue(entry, nowDate) : isReminderDue(entry, nowDate)
    if (!isDue) continue
    due.push({
      key: entry.key,
      title: sanitizeUserCopy(entry.title),
      platformTitle: sanitizeUserCopy(entry.platformTitle || '平台待确认'),
      playUrl: reserved ? null : safeHref(entry.playUrl, '') || null,
      episode: Number.isFinite(entry.episode) && entry.episode >= 0 ? Math.trunc(entry.episode) : 0,
      reserved,
      premiereDate: typeof entry.premiereDate === 'string' ? entry.premiereDate : null,
    })
  }
  return due.slice(0, DRAMA_MAX_ITEMS)
}

function pickDramaTimestamp(raw: Record<string, unknown>): number | null {
  const rankingsAt = asPositiveTimestamp(raw.rankingsFetchedAt)
  const calendarAt = asPositiveTimestamp(raw.calendarFetchedAt)
  if (rankingsAt && calendarAt) return Math.min(rankingsAt, calendarAt)
  if (rankingsAt) return rankingsAt
  if (calendarAt) return calendarAt
  if (typeof raw.generatedAt === 'string') {
    const parsed = Date.parse(raw.generatedAt)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return null
}

function isDramaScheduleStatus(
  value: unknown,
): value is 'upcoming' | 'delayed' | 'suspected_live' | 'released' {
  return value === 'upcoming' || value === 'delayed' || value === 'suspected_live' || value === 'released'
}

export function extractDramaSection(
  raw: unknown,
  localWatchlist: readonly WatchEntry[],
  options: { localPersonalization: boolean },
  now: number = Date.now(),
): BriefIslandDramaSection | null {
  const localDue = options.localPersonalization ? extractLocalDueWatchItems(localWatchlist, now) : []

  let snapshotDate: string | null = null
  let sourceTimestamp: number | null = null
  const items: BriefIslandDramaItem[] = []

  if (isRecord(raw) && raw.status === 'ok' && Array.isArray(raw.items) && raw.items.length > 0) {
    snapshotDate = typeof raw.snapshotDate === 'string' && raw.snapshotDate.trim() ? raw.snapshotDate.trim() : null
    sourceTimestamp = pickDramaTimestamp(raw)

    const candidates = raw.items
      .filter((x): x is UnifiedDrama => isRecord(x) && typeof x.id === 'string' && typeof x.title === 'string')
      .slice()
      .sort((a, b) => {
        const aRank = a.chart?.rank ?? Number.POSITIVE_INFINITY
        const bRank = b.chart?.rank ?? Number.POSITIVE_INFINITY
        if (aRank !== bRank) return aRank - bRank
        const aHasDate = a.schedule?.releaseDate ? 0 : 1
        const bHasDate = b.schedule?.releaseDate ? 0 : 1
        return aHasDate - bHasDate
      })

    for (const d of candidates) {
      const title = sanitizeUserCopy(d.title)
      if (!title) continue
      const url = typeof d.externalUrl === 'string' ? safeHref(d.externalUrl, '') || null : null
      const metricValue = d.chart?.metricValue
      const hasMetric = typeof metricValue === 'number' && Number.isFinite(metricValue) && metricValue > 0
      const rankLabel =
        d.chart?.metricType === 'heat'
          ? `热播 #${d.chart.rank}`
          : d.chart?.metricType === 'search_index'
            ? `热搜 #${d.chart.rank}`
            : null
      const scheduleStatus = isDramaScheduleStatus(d.schedule?.status) ? d.schedule.status : null
      items.push({
        id: d.id,
        title,
        url,
        releaseDate: typeof d.schedule?.releaseDate === 'string' ? d.schedule.releaseDate : null,
        scheduleStatus,
        rankLabel,
        metricText: hasMetric ? formatDramaMetricValue(metricValue) : null,
        isPeakMetric: d.chart?.isPeakMetric === true,
        platform: Array.isArray(d.platforms) && typeof d.platforms[0] === 'string' ? sanitizeUserCopy(d.platforms[0]) : null,
      })
      if (items.length >= DRAMA_MAX_ITEMS) break
    }
  }

  if (items.length === 0 && localDue.length === 0) return null
  return { sourceTimestamp, snapshotDate, items, localDue }
}

export function detectHealthChange(
  favorite: BriefIslandFavoriteLike,
  checks: readonly unknown[],
): FavoriteHealthChangeItem | null {
  const valid: HealthHistoryCheckPoint[] = []
  for (const pt of checks) {
    if (!isRecord(pt)) continue
    if (typeof pt.ok !== 'boolean') continue
    const checkedAt = asPositiveTimestamp(pt.checkedAt)
    if (checkedAt === null) continue
    valid.push({ ok: pt.ok, checkedAt })
  }
  if (valid.length < 2) return null
  valid.sort((a, b) => a.checkedAt - b.checkedAt)
  const prev = valid[valid.length - 2]!
  const latest = valid[valid.length - 1]!
  if (prev.ok === latest.ok) return null
  return {
    siteId: favorite.siteId,
    title: sanitizeUserCopy(favorite.title || favorite.siteId),
    kind: latest.ok ? 'recovered' : 'degraded',
    checkedAt: latest.checkedAt,
    previousCheckedAt: prev.checkedAt,
  }
}

function hashDateKey(dateKey: string): number {
  let h = 0
  for (let i = 0; i < dateKey.length; i += 1) {
    h = (h * 31 + dateKey.charCodeAt(i)) >>> 0
  }
  return h
}

export function extractScenesSection(raw: unknown, now: number = Date.now()): BriefIslandScenesSection | null {
  if (!isRecord(raw) || !Array.isArray(raw.scenes)) return null
  const valid: BriefIslandSceneItem[] = []
  for (const s of raw.scenes) {
    if (!isRecord(s)) continue
    const id = typeof s.id === 'string' ? s.id.trim() : ''
    const title = typeof s.title === 'string' ? sanitizeUserCopy(s.title) : ''
    const siteCount = typeof s.siteCount === 'number' && Number.isFinite(s.siteCount) ? Math.trunc(s.siteCount) : 0
    if (!id || !title || siteCount <= 0) continue
    const stepCount = typeof s.stepCount === 'number' && Number.isFinite(s.stepCount) ? Math.trunc(s.stepCount) : 0
    const resolvedStepCount =
      typeof s.resolvedStepCount === 'number' && Number.isFinite(s.resolvedStepCount)
        ? Math.trunc(s.resolvedStepCount)
        : 0
    valid.push({
      id,
      title,
      description: typeof s.description === 'string' ? sanitizeUserCopy(s.description) : '',
      siteCount,
      resolvedStepCount,
      stepCount,
      updatedAt: asPositiveTimestamp(s.updatedAt),
    })
  }
  if (valid.length === 0) return null

  const dateKey = shanghaiDateKey(now)
  const start = hashDateKey(dateKey) % valid.length
  const picked: BriefIslandSceneItem[] = []
  const count = Math.min(SCENES_MAX_ITEMS, valid.length)
  for (let i = 0; i < count; i += 1) {
    picked.push(valid[(start + i) % valid.length]!)
  }
  const timestamps = picked.map((s) => s.updatedAt).filter((t): t is number => t !== null)
  const sourceTimestamp = timestamps.length > 0 ? Math.max(...timestamps) : null
  return {
    sourceTimestamp,
    dateKey,
    isDegraded: raw.degraded === 'error',
    items: picked,
  }
}

/* -------------------------- 通用缓存降级拉取 -------------------------- */

export function isBriefIslandCacheEntryUsable(
  domain: BriefIslandDomainId,
  entry: BriefIslandCacheEntry<unknown> | null | undefined,
  now: number,
): boolean {
  if (!entry || !entry.cachedAt) return false
  if (domain === 'hotlist') {
    const refTs = entry.sourceTimestamp ?? entry.cachedAt
    return now - refTs < HOTLIST_CACHE_EXPIRED_MS
  }
  return now - entry.cachedAt < NON_HOTLIST_CACHE_MAX_AGE_MS
}

function degradedResultFromCache<T>(
  domain: BriefIslandDomainId,
  previousCache: BriefIslandCacheEntry<T> | null | undefined,
  reason: string,
  now: number,
): BriefIslandDomainResult<T> {
  if (previousCache && isBriefIslandCacheEntryUsable(domain, previousCache, now)) {
    return {
      status: 'stale',
      data: previousCache.data,
      cachedAt: previousCache.cachedAt,
      fromCache: true,
      degradedReason: reason,
    }
  }
  return {
    status: 'unavailable',
    data: null,
    cachedAt: null,
    fromCache: false,
    degradedReason: reason,
  }
}

function formatHttpFallbackReason(status: number): string {
  if (status === 503) return '源服务暂不可用（503），已降级显示旧缓存'
  return `源返回 HTTP ${status}，已降级显示旧缓存`
}

export async function fetchBriefIslandDomain<T extends { sourceTimestamp: number | null }>({
  domain,
  url,
  previousCache,
  parse,
  fetchImpl = (input, init) => fetch(input, init),
  signal,
  now = Date.now(),
}: {
  domain: BriefIslandDomainId
  url: string
  previousCache?: BriefIslandCacheEntry<T> | null
  parse: (raw: unknown, nowMs: number) => T | null
  fetchImpl?: BriefIslandFetchImpl
  signal?: AbortSignal
  now?: number
}): Promise<BriefIslandDomainResult<T>> {
  if (signal?.aborted) {
    return { status: 'aborted', data: null, cachedAt: null, fromCache: false, degradedReason: null }
  }
  let response: Response
  try {
    response = await fetchImpl(url, signal ? { signal } : undefined)
  } catch {
    if (signal?.aborted) {
      return { status: 'aborted', data: null, cachedAt: null, fromCache: false, degradedReason: null }
    }
    return degradedResultFromCache(domain, previousCache, '源请求失败，已降级显示旧缓存', now)
  }

  if (!response.ok) {
    return degradedResultFromCache(domain, previousCache, formatHttpFallbackReason(response.status), now)
  }

  let parsedJson: unknown
  try {
    parsedJson = await response.json()
  } catch {
    return degradedResultFromCache(domain, previousCache, '源响应格式异常，已降级显示旧缓存', now)
  }

  const data = parse(parsedJson, now)
  if (!data) {
    return { status: 'empty', data: null, cachedAt: null, fromCache: false, degradedReason: null }
  }
  return {
    status: 'ok',
    data,
    cachedAt: now,
    fromCache: false,
    degradedReason: null,
  }
}

async function loadFavoritesHealthDomain({
  prefs,
  previousCache,
  fetchImpl,
  readStorage,
  signal,
  now,
}: {
  prefs: BriefIslandPrefs
  previousCache?: BriefIslandCacheEntry<BriefIslandFavoritesHealthSection> | null
  fetchImpl: BriefIslandFetchImpl
  readStorage: BriefIslandReadStorage
  signal?: AbortSignal
  now: number
}): Promise<BriefIslandDomainResult<BriefIslandFavoritesHealthSection>> {
  if (!prefs.enabled || !prefs.enabledDomains['favorites-health'] || !prefs.localPersonalization) {
    return { status: 'disabled', data: null, cachedAt: null, fromCache: false, degradedReason: null }
  }
  const parsed = parseFavorites<BriefIslandFavoriteLike>(readStorage(FAVORITES_STORAGE_KEY))
  if (parsed.corrupt || parsed.items.length === 0) {
    return { status: 'empty', data: null, cachedAt: null, fromCache: false, degradedReason: null }
  }
  const candidates = parsed.items
    .filter((f) => f && typeof f.siteId === 'string' && f.siteId.length > 0 && !f.siteId.startsWith('custom_site_'))
    .slice()
    .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
    .slice(0, MAX_FAVORITE_PROBES)
  if (candidates.length === 0) {
    return { status: 'empty', data: null, cachedAt: null, fromCache: false, degradedReason: null }
  }

  let failureCount = 0
  let saw503 = false
  let aborted = false
  const changes: FavoriteHealthChangeItem[] = []

  await Promise.all(
    candidates.map(async (fav) => {
      try {
        const res = await fetchImpl(
          `/api/hub/sites/${encodeURIComponent(fav.siteId)}/health-history?limit=6`,
          signal ? { signal } : undefined,
        )
        if (!res.ok) {
          failureCount += 1
          if (res.status === 503) saw503 = true
          return
        }
        const json: unknown = await res.json()
        const checks = isRecord(json) && Array.isArray(json.checks) ? json.checks : []
        const change = detectHealthChange(fav, checks)
        if (change) changes.push(change)
      } catch {
        if (signal?.aborted) {
          aborted = true
          return
        }
        failureCount += 1
      }
    }),
  )

  if (aborted || signal?.aborted) {
    return { status: 'aborted', data: null, cachedAt: null, fromCache: false, degradedReason: null }
  }

  if (changes.length > 0) {
    changes.sort((a, b) => b.checkedAt - a.checkedAt)
    return {
      status: 'ok',
      data: {
        sourceTimestamp: changes[0]!.checkedAt,
        items: changes,
        probedCount: candidates.length,
      },
      cachedAt: now,
      fromCache: false,
      degradedReason: null,
    }
  }

  if (failureCount === candidates.length) {
    return degradedResultFromCache(
      'favorites-health',
      previousCache,
      saw503 ? '源服务暂不可用（503），已降级显示旧缓存' : '巡检历史暂不可用，已降级显示旧缓存',
      now,
    )
  }

  return { status: 'empty', data: null, cachedAt: null, fromCache: false, degradedReason: null }
}

function disabledDomainResult<T>(): BriefIslandDomainResult<T> {
  return { status: 'disabled', data: null, cachedAt: null, fromCache: false, degradedReason: null }
}

export async function loadBriefIslandSnapshot({
  prefs,
  cache,
  fetchImpl = (input, init) => fetch(input, init),
  readStorage = (key) => readRaw(key),
  signal,
  now = Date.now(),
}: {
  prefs: BriefIslandPrefs
  cache: BriefIslandCache
  fetchImpl?: BriefIslandFetchImpl
  readStorage?: BriefIslandReadStorage
  signal?: AbortSignal
  now?: number
}): Promise<{
  updatedAt: number
  nextCache: BriefIslandCache
  domains: BriefIslandSnapshot['domains']
}> {
  if (!prefs.enabled) {
    return {
      updatedAt: now,
      nextCache: cache,
      domains: {
        hotlist: disabledDomainResult(),
        drama: disabledDomainResult(),
        'favorites-health': disabledDomainResult(),
        scenes: disabledDomainResult(),
      },
    }
  }

  const localWatchlist =
    prefs.enabledDomains.drama && prefs.localPersonalization
      ? parseWatchlistRaw(readStorage(WATCHLIST_STORAGE_KEY))
      : []

  const [hotlist, drama, favoritesHealth, scenes] = await Promise.all([
    prefs.enabledDomains.hotlist
      ? fetchBriefIslandDomain({
          domain: 'hotlist',
          url: '/api/hotlist',
          previousCache: cache.hotlist,
          parse: extractHotlistSection,
          fetchImpl,
          signal,
          now,
        })
      : Promise.resolve(disabledDomainResult<BriefIslandHotlistSection>()),
    prefs.enabledDomains.drama
      ? fetchBriefIslandDomain({
          domain: 'drama',
          url: '/api/hub/drama/unified',
          previousCache: cache.drama,
          parse: (raw, ms) =>
            extractDramaSection(raw, localWatchlist, { localPersonalization: prefs.localPersonalization }, ms),
          fetchImpl,
          signal,
          now,
        })
      : Promise.resolve(disabledDomainResult<BriefIslandDramaSection>()),
    loadFavoritesHealthDomain({
      prefs,
      previousCache: cache['favorites-health'],
      fetchImpl,
      readStorage,
      signal,
      now,
    }),
    prefs.enabledDomains.scenes
      ? fetchBriefIslandDomain({
          domain: 'scenes',
          url: '/api/hub/scenes',
          previousCache: cache.scenes,
          parse: extractScenesSection,
          fetchImpl,
          signal,
          now,
        })
      : Promise.resolve(disabledDomainResult<BriefIslandScenesSection>()),
  ])

  const nextCache: BriefIslandCache = { ...cache }
  if (hotlist.status === 'ok' && hotlist.data && hotlist.cachedAt) {
    nextCache.hotlist = {
      data: hotlist.data,
      cachedAt: hotlist.cachedAt,
      sourceTimestamp: hotlist.data.sourceTimestamp,
    }
  }
  if (drama.status === 'ok' && drama.data && drama.cachedAt) {
    nextCache.drama = {
      data: drama.data,
      cachedAt: drama.cachedAt,
      sourceTimestamp: drama.data.sourceTimestamp,
    }
  }
  if (favoritesHealth.status === 'ok' && favoritesHealth.data && favoritesHealth.cachedAt) {
    nextCache['favorites-health'] = {
      data: favoritesHealth.data,
      cachedAt: favoritesHealth.cachedAt,
      sourceTimestamp: favoritesHealth.data.sourceTimestamp,
    }
  }
  if (scenes.status === 'ok' && scenes.data && scenes.cachedAt) {
    nextCache.scenes = {
      data: scenes.data,
      cachedAt: scenes.cachedAt,
      sourceTimestamp: scenes.data.sourceTimestamp,
    }
  }

  return {
    updatedAt: now,
    nextCache,
    domains: {
      hotlist,
      drama,
      'favorites-health': favoritesHealth,
      scenes,
    },
  }
}

export function buildBriefIslandVisibleDomains(
  prefs: BriefIslandPrefs,
  snapshot: Pick<BriefIslandSnapshot, 'domains'> | null,
): BriefIslandDomainId[] {
  if (!prefs.enabled || !snapshot) return []
  const order: BriefIslandDomainId[] = ['hotlist', 'drama', 'favorites-health', 'scenes']
  return order.filter((id) => {
    if (!prefs.enabledDomains[id]) return false
    if (id === 'favorites-health' && !prefs.localPersonalization) return false
    const result = snapshot.domains[id]
    return Boolean(result && result.data && (result.status === 'ok' || result.status === 'stale'))
  })
}

export function stripLocalPersonalizationFromSnapshot(
  snapshot: BriefIslandSnapshot | null,
): BriefIslandSnapshot | null {
  if (!snapshot) return null
  const dramaRes = snapshot.domains.drama
  const strippedDramaData = dramaRes.data
    ? { ...dramaRes.data, localDue: [] }
    : null
  const nextDrama: BriefIslandDomainResult<BriefIslandDramaSection> =
    strippedDramaData && strippedDramaData.items.length === 0
      ? { status: 'empty', data: null, cachedAt: null, fromCache: false, degradedReason: null }
      : { ...dramaRes, data: strippedDramaData }
  return {
    ...snapshot,
    domains: {
      ...snapshot.domains,
      drama: nextDrama,
      'favorites-health': disabledDomainResult(),
    },
  }
}
