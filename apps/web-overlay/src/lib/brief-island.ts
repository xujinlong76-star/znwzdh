/**
 * A5 今日简报活信息岛 · 客户端纯数据与缓存层。
 *
 * 纪律（与 /brief、/drama、/scenes、site-health 同口径，绝不重写）：
 *  - 零服务端模块 import：只走公开只读接口与客户端纯函数；
 *  - 零假数据 / 零编热度 / 零编时间戳：空源、无变化、过期源一律返回 null 不渲染；
 *  - 源挂 / HTTP 503 / 网络异常 / 脏 JSON：降级回落本地旧缓存并保留真实缓存时间；
 *  - 热榜严格执行 fetchedAt 非空且 <48h 门控（复用 HOTLIST_CACHE_EXPIRED_MS / isHotlistCacheExpired）；
 *  - 追剧与收藏存活设 7 天年龄上限并对非今日数据显式标注，场景包显式标注上海日期轮换口径；
 *  - 关闭总开关、关闭单域或一键关闭本地个性化时，清除对应缓存、立即中止在途请求，确保零泄漏与零多余请求；
 *  - 缓存读写执行全字段深校验，拒绝脏形状、负数计数、非法 rank 与危险 URL；
 *  - 个性化仅读本机 navhub.favorites.v1 / navhub.watchlist.v1，不外传用户清单。
 *
 * 类型、常量与偏好/缓存深校验已拆至 brief-island-schema.ts（遵守文件行数棘轮 ≤1000 行）。
 */
import { readRaw, writeRaw } from './browser-storage'
import { formatDramaMetricValue, type UnifiedDrama } from './drama-unified'
import { FAVORITES_STORAGE_KEY, parseFavorites } from './favorites-storage'
import { formatHotValue, localizeHotLabel } from './format-hot-value'
import { sanitizeUserCopy } from './homepage-slim'
import {
  HOTLIST_CACHE_EXPIRED_MS,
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
import {
  BRIEF_ISLAND_CACHE_KEY,
  BRIEF_ISLAND_DOMAINS,
  BRIEF_ISLAND_PREFS_KEY,
  DRAMA_MAX_AGE_MS,
  DRAMA_MAX_ITEMS,
  FAVORITES_HEALTH_MAX_AGE_MS,
  HOTLIST_MAX_ITEMS_PER_SOURCE,
  HOTLIST_MAX_SOURCES,
  MAX_FAVORITE_PROBES,
  NON_HOTLIST_CACHE_MAX_AGE_MS,
  SCENES_CACHE_MAX_AGE_MS,
  SCENES_MAX_ITEMS,
  asNonNegativeInteger,
  asPositiveInteger,
  asPositiveTimestamp,
  isDramaNonToday,
  isDramaPublicExpired,
  isDramaScheduleStatus,
  isRealDateKey,
  isRecord,
  isTimestampNonToday,
  parseBriefIslandCache,
  parseBriefIslandPrefs,
  sanitizeBriefIslandCacheForPrefs,
  shanghaiDateKey,
  type BriefIslandCache,
  type BriefIslandCacheEntry,
  type BriefIslandDomainId,
  type BriefIslandDomainResult,
  type BriefIslandDramaItem,
  type BriefIslandDramaSection,
  type BriefIslandFavoriteLike,
  type BriefIslandFavoritesHealthSection,
  type BriefIslandFetchImpl,
  type BriefIslandHotlistItem,
  type BriefIslandHotlistSection,
  type BriefIslandHotlistSource,
  type BriefIslandLocalWatchItem,
  type BriefIslandPrefs,
  type BriefIslandReadStorage,
  type BriefIslandSceneItem,
  type BriefIslandScenesSection,
  type BriefIslandSectionMap,
  type BriefIslandSnapshot,
  type FavoriteHealthChangeItem,
  type HealthHistoryCheckPoint,
} from './brief-island-schema'

export {
  BRIEF_ISLAND_CACHE_KEY,
  BRIEF_ISLAND_DEFAULT_PREFS,
  BRIEF_ISLAND_DOMAINS,
  BRIEF_ISLAND_PREFS_KEY,
  DRAMA_MAX_AGE_MS,
  DRAMA_STALE_MS,
  FAVORITES_HEALTH_MAX_AGE_MS,
  MAX_FAVORITE_PROBES,
  NON_HOTLIST_CACHE_MAX_AGE_MS,
  SCENES_CACHE_MAX_AGE_MS,
  formatIslandTimestamp,
  isDramaNonToday,
  isDramaPublicExpired,
  parseBriefIslandCache,
  parseBriefIslandPrefs,
  sanitizeBriefIslandCacheForPrefs,
  shanghaiDateKey,
} from './brief-island-schema'
export type {
  BriefIslandCache,
  BriefIslandCacheEntry,
  BriefIslandDomainId,
  BriefIslandDomainMeta,
  BriefIslandDomainResult,
  BriefIslandDomainStatus,
  BriefIslandDramaItem,
  BriefIslandDramaSection,
  BriefIslandFavoriteLike,
  BriefIslandFavoritesHealthSection,
  BriefIslandFetchImpl,
  BriefIslandHotlistItem,
  BriefIslandHotlistSection,
  BriefIslandHotlistSource,
  BriefIslandLocalWatchItem,
  BriefIslandPrefs,
  BriefIslandReadStorage,
  BriefIslandSceneItem,
  BriefIslandScenesSection,
  BriefIslandSectionMap,
  BriefIslandSnapshot,
  FavoriteHealthChangeItem,
  HealthHistoryCheckPoint,
} from './brief-island-schema'

export function isHotlistSourceFresh(
  status: HotlistSourceStatus,
  fetchedAt: number | null | undefined,
  now: number = Date.now(),
): fetchedAt is number {
  if (status !== 'ok' && status !== 'stale') return false
  const ts = asPositiveTimestamp(fetchedAt)
  if (ts === null) return false
  if (isHotlistCacheExpired(status, ts, now)) return false
  return now - ts < HOTLIST_CACHE_EXPIRED_MS
}

export function readBriefIslandPrefs(): BriefIslandPrefs {
  return parseBriefIslandPrefs(readRaw(BRIEF_ISLAND_PREFS_KEY))
}

export function writeBriefIslandPrefs(prefs: BriefIslandPrefs): void {
  writeRaw(BRIEF_ISLAND_PREFS_KEY, JSON.stringify(prefs))
}

export function readBriefIslandCache(): BriefIslandCache {
  return parseBriefIslandCache(readRaw(BRIEF_ISLAND_CACHE_KEY))
}

export function writeBriefIslandCache(cache: BriefIslandCache): void {
  writeRaw(BRIEF_ISLAND_CACHE_KEY, JSON.stringify(cache))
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
    if (!isHotlistSourceFresh(status, fetchedAt, now)) continue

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
  const sourceTimestamp = Math.min(...picked.map((s) => s.fetchedAt))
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
    const rawDate = typeof raw.snapshotDate === 'string' ? raw.snapshotDate.trim() : ''
    snapshotDate = rawDate && isRealDateKey(rawDate) ? rawDate : null
    sourceTimestamp = pickDramaTimestamp(raw)

    if (!isDramaPublicExpired(sourceTimestamp, snapshotDate, now)) {
      const candidates = raw.items
        .filter((x): x is UnifiedDrama => isRecord(x) && typeof x.id === 'string' && typeof x.title === 'string')
        .slice()
        .sort((a, b) => {
          const aRank = asPositiveInteger(a.chart?.rank) ?? Number.POSITIVE_INFINITY
          const bRank = asPositiveInteger(b.chart?.rank) ?? Number.POSITIVE_INFINITY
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
        const positiveRank = asPositiveInteger(d.chart?.rank)
        const rankLabel =
          positiveRank === null
            ? null
            : d.chart?.metricType === 'heat'
              ? `热播 #${positiveRank}`
              : d.chart?.metricType === 'search_index'
                ? `热搜 #${positiveRank}`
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
    } else {
      sourceTimestamp = null
      snapshotDate = null
    }
  }

  if (items.length === 0 && localDue.length === 0) return null
  const isNonToday = items.length > 0 && isDramaNonToday(sourceTimestamp, snapshotDate, now)
  return { sourceTimestamp, snapshotDate, isNonToday, items, localDue }
}

export function detectHealthChange(
  favorite: BriefIslandFavoriteLike,
  checks: readonly unknown[],
  now: number = Date.now(),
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
  if (now - latest.checkedAt >= FAVORITES_HEALTH_MAX_AGE_MS) return null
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
    const siteCount = asPositiveInteger(s.siteCount)
    if (!id || !title || siteCount === null) continue
    const stepCount = asNonNegativeInteger(s.stepCount) ?? 0
    const resolvedStepCount = asNonNegativeInteger(s.resolvedStepCount) ?? 0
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
    isNonToday: isTimestampNonToday(sourceTimestamp, now),
    items: picked,
  }
}

/* -------------------------- 通用缓存降级拉取 -------------------------- */

export function isBriefIslandCacheEntryUsable(
  domain: BriefIslandDomainId,
  entry: BriefIslandCacheEntry<unknown> | null | undefined,
  now: number,
): boolean {
  if (!entry || asPositiveTimestamp(entry.cachedAt) === null) return false
  if (domain === 'hotlist') {
    const srcTs = asPositiveTimestamp(entry.sourceTimestamp)
    return srcTs !== null && now - srcTs < HOTLIST_CACHE_EXPIRED_MS
  }
  if (domain === 'scenes') {
    return now - entry.cachedAt < SCENES_CACHE_MAX_AGE_MS
  }
  if (domain === 'favorites-health') {
    const srcTs = asPositiveTimestamp(entry.sourceTimestamp)
    return srcTs !== null && now - srcTs < FAVORITES_HEALTH_MAX_AGE_MS
  }
  if (now - entry.cachedAt >= NON_HOTLIST_CACHE_MAX_AGE_MS) return false
  const srcTs = asPositiveTimestamp(entry.sourceTimestamp)
  if (srcTs !== null && now - srcTs >= DRAMA_MAX_AGE_MS) return false
  return true
}

function filterFreshCacheEntry<K extends BriefIslandDomainId>(
  domain: K,
  entry: BriefIslandCacheEntry<BriefIslandSectionMap[K]> | null | undefined,
  prefs: BriefIslandPrefs,
  now: number,
): BriefIslandCacheEntry<BriefIslandSectionMap[K]> | null {
  if (!entry || !prefs.enabled || !prefs.enabledDomains[domain]) return null
  if (domain === 'favorites-health' && !prefs.localPersonalization) return null
  if (asPositiveTimestamp(entry.cachedAt) === null) return null

  if (domain === 'hotlist') {
    if (!isBriefIslandCacheEntryUsable('hotlist', entry, now)) return null
    const data = entry.data as BriefIslandHotlistSection
    const freshSources = data.sources.filter((s) => isHotlistSourceFresh(s.status, s.fetchedAt, now))
    if (freshSources.length === 0) return null
    const sourceTimestamp = Math.min(...freshSources.map((s) => s.fetchedAt))
    const nextData: BriefIslandHotlistSection = {
      sourceTimestamp,
      isStale: freshSources.some((s) => s.status === 'stale'),
      sources: freshSources,
    }
    return { data: nextData as BriefIslandSectionMap[K], cachedAt: entry.cachedAt, sourceTimestamp }
  }

  if (domain === 'drama') {
    if (now - entry.cachedAt >= NON_HOTLIST_CACHE_MAX_AGE_MS) return null
    const data = entry.data as BriefIslandDramaSection
    const localDue = prefs.localPersonalization ? data.localDue : []
    const expiredPublic = isDramaPublicExpired(data.sourceTimestamp, data.snapshotDate, now)
    const items = expiredPublic ? [] : data.items
    if (items.length === 0 && localDue.length === 0) return null
    const sourceTimestamp = items.length > 0 ? data.sourceTimestamp : null
    const snapshotDate = items.length > 0 ? data.snapshotDate : null
    const nextData: BriefIslandDramaSection = {
      sourceTimestamp,
      snapshotDate,
      isNonToday: items.length > 0 && isDramaNonToday(sourceTimestamp, snapshotDate, now),
      items,
      localDue,
    }
    return { data: nextData as BriefIslandSectionMap[K], cachedAt: entry.cachedAt, sourceTimestamp }
  }

  if (domain === 'favorites-health') {
    if (!isBriefIslandCacheEntryUsable('favorites-health', entry, now)) return null
    const data = entry.data as BriefIslandFavoritesHealthSection
    const freshItems = data.items.filter((i) => now - i.checkedAt < FAVORITES_HEALTH_MAX_AGE_MS)
    if (freshItems.length === 0) return null
    const sourceTimestamp = Math.max(...freshItems.map((i) => i.checkedAt))
    const nextData: BriefIslandFavoritesHealthSection = {
      ...data,
      sourceTimestamp,
      items: freshItems,
      failedCount: data.failedCount ?? 0,
      isNonToday: isTimestampNonToday(sourceTimestamp, now),
    }
    return { data: nextData as BriefIslandSectionMap[K], cachedAt: entry.cachedAt, sourceTimestamp }
  }

  // scenes
  if (!isBriefIslandCacheEntryUsable('scenes', entry, now)) return null
  const data = entry.data as BriefIslandScenesSection
  const todayKey = shanghaiDateKey(now)
  const nextData: BriefIslandScenesSection = {
    ...data,
    isNonToday: data.dateKey !== todayKey || isTimestampNonToday(data.sourceTimestamp, now),
  }
  return { data: nextData as BriefIslandSectionMap[K], cachedAt: entry.cachedAt, sourceTimestamp: data.sourceTimestamp }
}

function degradedResultFromCache<T>(
  domain: BriefIslandDomainId,
  previousCache: BriefIslandCacheEntry<T> | null | undefined,
  reason: string,
  now: number,
  sanitizeCache?: (entry: BriefIslandCacheEntry<T>, nowMs: number) => BriefIslandCacheEntry<T> | null,
): BriefIslandDomainResult<T> {
  if (previousCache) {
    const usable = sanitizeCache
      ? sanitizeCache(previousCache, now)
      : isBriefIslandCacheEntryUsable(domain, previousCache, now)
        ? previousCache
        : null
    if (usable) {
      return {
        status: 'stale',
        data: usable.data,
        cachedAt: usable.cachedAt,
        fromCache: true,
        degradedReason: reason,
      }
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
  sanitizeCache,
  degradedMessage,
  fetchImpl = (input, init) => fetch(input, init),
  signal,
  now = Date.now(),
}: {
  domain: BriefIslandDomainId
  url: string
  previousCache?: BriefIslandCacheEntry<T> | null
  parse: (raw: unknown, nowMs: number) => T | null
  sanitizeCache?: (entry: BriefIslandCacheEntry<T>, nowMs: number) => BriefIslandCacheEntry<T> | null
  degradedMessage?: (data: T) => string | null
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
    return degradedResultFromCache(domain, previousCache, '源请求失败，已降级显示旧缓存', now, sanitizeCache)
  }

  if (!response.ok) {
    return degradedResultFromCache(domain, previousCache, formatHttpFallbackReason(response.status), now, sanitizeCache)
  }

  let parsedJson: unknown
  try {
    parsedJson = await response.json()
  } catch {
    return degradedResultFromCache(domain, previousCache, '源响应格式异常，已降级显示旧缓存', now, sanitizeCache)
  }

  const data = parse(parsedJson, now)
  if (!data) {
    return { status: 'empty', data: null, cachedAt: null, fromCache: false, degradedReason: null }
  }
  const partialReason = degradedMessage?.(data) ?? null
  if (partialReason) {
    return {
      status: 'stale',
      data,
      cachedAt: now,
      fromCache: false,
      degradedReason: partialReason,
    }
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

  let succeededCount = 0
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
        if (!isRecord(json) || !Array.isArray(json.checks)) {
          failureCount += 1
          return
        }
        succeededCount += 1
        const change = detectHealthChange(fav, json.checks, now)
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
    const sourceTimestamp = changes[0]!.checkedAt
    const data: BriefIslandFavoritesHealthSection = {
      sourceTimestamp,
      items: changes,
      probedCount: succeededCount,
      failedCount: failureCount,
      isNonToday: isTimestampNonToday(sourceTimestamp, now),
    }
    if (failureCount > 0) {
      return {
        status: 'stale',
        data,
        cachedAt: now,
        fromCache: false,
        degradedReason: `部分收藏巡检失败（${failureCount}/${candidates.length}），仅展示已成功返回的结果`,
      }
    }
    return {
      status: 'ok',
      data,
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
      (entry, ms) => filterFreshCacheEntry('favorites-health', entry, prefs, ms),
    )
  }

  return {
    status: 'empty',
    data: null,
    cachedAt: null,
    fromCache: false,
    degradedReason:
      failureCount > 0 ? `部分收藏巡检失败（${failureCount}/${candidates.length}），其余未检测到状态变化` : null,
  }
}

function disabledDomainResult<T>(): BriefIslandDomainResult<T> {
  return { status: 'disabled', data: null, cachedAt: null, fromCache: false, degradedReason: null }
}

export function buildCachedSnapshot(
  prefs: BriefIslandPrefs,
  cache: BriefIslandCache,
  now: number = Date.now(),
): BriefIslandSnapshot {
  const fromEntry = <K extends BriefIslandDomainId>(
    id: K,
    entry: BriefIslandCacheEntry<BriefIslandSectionMap[K]> | undefined,
  ): BriefIslandDomainResult<BriefIslandSectionMap[K]> => {
    if (!prefs.enabled || !prefs.enabledDomains[id]) return disabledDomainResult()
    if (id === 'favorites-health' && !prefs.localPersonalization) return disabledDomainResult()
    const fresh = filterFreshCacheEntry(id, entry, prefs, now)
    if (!fresh) {
      return { status: 'empty', data: null, cachedAt: null, fromCache: false, degradedReason: null }
    }
    return {
      status: 'stale',
      data: fresh.data,
      cachedAt: fresh.cachedAt,
      fromCache: true,
      degradedReason: '正在核对更新，先展示上次缓存',
    }
  }
  return {
    updatedAt: now,
    domains: {
      hotlist: fromEntry('hotlist', cache.hotlist),
      drama: fromEntry('drama', cache.drama),
      'favorites-health': fromEntry('favorites-health', cache['favorites-health']),
      scenes: fromEntry('scenes', cache.scenes),
    },
  }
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
  if (!prefs.enabled || !prefs.expanded) {
    return {
      updatedAt: now,
      nextCache: prefs.enabled ? sanitizeBriefIslandCacheForPrefs(cache, prefs) : {},
      domains: {
        hotlist: disabledDomainResult(),
        drama: disabledDomainResult(),
        'favorites-health': disabledDomainResult(),
        scenes: disabledDomainResult(),
      },
    }
  }

  const sanitizedCache = sanitizeBriefIslandCacheForPrefs(cache, prefs)
  const localWatchlist =
    prefs.enabledDomains.drama && prefs.localPersonalization
      ? parseWatchlistRaw(readStorage(WATCHLIST_STORAGE_KEY))
      : []

  const [hotlist, drama, favoritesHealth, scenes] = await Promise.all([
    prefs.enabledDomains.hotlist
      ? fetchBriefIslandDomain({
          domain: 'hotlist',
          url: '/api/hotlist',
          previousCache: sanitizedCache.hotlist,
          parse: extractHotlistSection,
          sanitizeCache: (entry, ms) => filterFreshCacheEntry('hotlist', entry, prefs, ms),
          fetchImpl,
          signal,
          now,
        })
      : Promise.resolve(disabledDomainResult<BriefIslandHotlistSection>()),
    prefs.enabledDomains.drama
      ? fetchBriefIslandDomain({
          domain: 'drama',
          url: '/api/hub/drama/unified',
          previousCache: sanitizedCache.drama,
          parse: (raw, ms) =>
            extractDramaSection(raw, localWatchlist, { localPersonalization: prefs.localPersonalization }, ms),
          sanitizeCache: (entry, ms) => filterFreshCacheEntry('drama', entry, prefs, ms),
          fetchImpl,
          signal,
          now,
        })
      : Promise.resolve(disabledDomainResult<BriefIslandDramaSection>()),
    loadFavoritesHealthDomain({
      prefs,
      previousCache: sanitizedCache['favorites-health'],
      fetchImpl,
      readStorage,
      signal,
      now,
    }),
    prefs.enabledDomains.scenes
      ? fetchBriefIslandDomain({
          domain: 'scenes',
          url: '/api/hub/scenes',
          previousCache: sanitizedCache.scenes,
          parse: extractScenesSection,
          sanitizeCache: (entry, ms) => filterFreshCacheEntry('scenes', entry, prefs, ms),
          degradedMessage: (data) => (data.isDegraded ? '部分检索降级，仅展示已召回站点' : null),
          fetchImpl,
          signal,
          now,
        })
      : Promise.resolve(disabledDomainResult<BriefIslandScenesSection>()),
  ])

  const nextCache: BriefIslandCache = { ...sanitizedCache }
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
    nextCache: sanitizeBriefIslandCacheForPrefs(nextCache, prefs),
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

export function areAllBriefIslandDomainsDisabled(prefs: BriefIslandPrefs): boolean {
  return BRIEF_ISLAND_DOMAINS.every(
    (meta) => !prefs.enabledDomains[meta.id] || (meta.id === 'favorites-health' && !prefs.localPersonalization),
  )
}

export function resolveBriefIslandEmptyMessage(
  prefs: BriefIslandPrefs,
  snapshot: BriefIslandSnapshot | null,
): string {
  if (areAllBriefIslandDomainsDisabled(prefs)) {
    return '今日简报板块已全部关闭，可重新选域或关闭此入口'
  }
  if (snapshot) {
    const anyUnavailable = BRIEF_ISLAND_DOMAINS.some((meta) => snapshot.domains[meta.id].status === 'unavailable')
    if (anyUnavailable) return '今日简报暂不可用（无可用缓存），可随时关闭'
    const anyDegraded = BRIEF_ISLAND_DOMAINS.some((meta) => Boolean(snapshot.domains[meta.id].degradedReason))
    if (anyDegraded) return '部分源巡检失败且暂无可展示变化，可随时关闭'
  }
  return '今日简报暂无可展示内容，可随时关闭'
}

export function stripLocalPersonalizationFromSnapshot(
  snapshot: BriefIslandSnapshot | null,
): BriefIslandSnapshot | null {
  if (!snapshot) return null
  const dramaRes = snapshot.domains.drama
  const strippedDramaData = dramaRes.data ? { ...dramaRes.data, localDue: [] } : null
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
