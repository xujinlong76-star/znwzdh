/**
 * A5 今日简报活信息岛 · 共享类型、常量、偏好/缓存深校验与时间工具。
 *
 * 从 brief-island.ts 拆出以遵守文件行数棘轮（≤1000 行），
 * 所有公开类型/常量/纯函数均由 brief-island.ts 原样 re-export。
 */
import { formatHotValue } from './format-hot-value'
import { sanitizeUserCopy } from './homepage-slim'
import { formatFreshness, formatFullTimestamp } from './relative-time'
import { safeHref } from './safe-url'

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
/** 追剧公开快照非今日告警阈值：48 小时 */
export const DRAMA_STALE_MS = 48 * 60 * 60_000
/** 追剧公开快照年龄上限：7 天（超期剥离公开榜单条目，仅保留今日到期本地追剧） */
export const DRAMA_MAX_AGE_MS = 7 * 24 * 60 * 60_000
/** 收藏站存活变化年龄上限：7 天（超期不冒充近期变化） */
export const FAVORITES_HEALTH_MAX_AGE_MS = 7 * 24 * 60 * 60_000
/** 场景包旧缓存保留上限：48 小时 */
export const SCENES_CACHE_MAX_AGE_MS = 48 * 60 * 60_000

export const HOTLIST_MAX_SOURCES = 3
export const HOTLIST_MAX_ITEMS_PER_SOURCE = 2
export const DRAMA_MAX_ITEMS = 4
export const SCENES_MAX_ITEMS = 4
export const VALID_RANK_LABEL_RE = /^(?:热播|热搜) #[1-9]\d*$/

export interface BriefIslandPrefs {
  enabled: boolean
  expanded: boolean
  localPersonalization: boolean
  enabledDomains: Record<BriefIslandDomainId, boolean>
}

export const BRIEF_ISLAND_DEFAULT_PREFS: BriefIslandPrefs = {
  enabled: true,
  expanded: false,
  localPersonalization: false,
  enabledDomains: {
    hotlist: false,
    drama: false,
    'favorites-health': false,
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
  fetchedAt: number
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
  isNonToday?: boolean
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
  failedCount?: number
  isNonToday?: boolean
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
  isNonToday?: boolean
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

/* ----------------------------- 基础校验与时间工具 ----------------------------- */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function asPositiveTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

export function asPositiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

export function asNonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

export function asNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null
  return typeof value === 'string' ? value : null
}

export function isRealDateKey(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const dt = new Date(Date.UTC(year, month - 1, day))
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
}

export function shanghaiDateEndMs(dateKey: string): number | null {
  if (!isRealDateKey(dateKey)) return null
  const parsed = Date.parse(`${dateKey}T23:59:59.999+08:00`)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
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

export function isDramaPublicExpired(
  sourceTimestamp: number | null,
  snapshotDate: string | null,
  now: number = Date.now(),
): boolean {
  if (sourceTimestamp !== null) {
    return now - sourceTimestamp >= DRAMA_MAX_AGE_MS
  }
  if (snapshotDate !== null) {
    const endMs = shanghaiDateEndMs(snapshotDate)
    if (endMs !== null) return now - endMs >= DRAMA_MAX_AGE_MS
  }
  return false
}

export function isDramaNonToday(
  sourceTimestamp: number | null,
  snapshotDate: string | null,
  now: number = Date.now(),
): boolean {
  const todayKey = shanghaiDateKey(now)
  if (snapshotDate !== null && snapshotDate !== todayKey) return true
  if (sourceTimestamp !== null) {
    if (shanghaiDateKey(sourceTimestamp) !== todayKey) return true
    if (now - sourceTimestamp >= DRAMA_STALE_MS) return true
  }
  return sourceTimestamp === null && snapshotDate === null
}

export function isTimestampNonToday(ts: number | null, now: number): boolean {
  if (ts === null) return true
  return shanghaiDateKey(ts) !== shanghaiDateKey(now)
}

/* ----------------------------- 偏好与缓存深校验 ----------------------------- */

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
        hotlist:
          typeof rawDomains.hotlist === 'boolean'
            ? rawDomains.hotlist
            : BRIEF_ISLAND_DEFAULT_PREFS.enabledDomains.hotlist,
        drama:
          typeof rawDomains.drama === 'boolean'
            ? rawDomains.drama
            : BRIEF_ISLAND_DEFAULT_PREFS.enabledDomains.drama,
        'favorites-health':
          typeof rawDomains['favorites-health'] === 'boolean'
            ? rawDomains['favorites-health']
            : BRIEF_ISLAND_DEFAULT_PREFS.enabledDomains['favorites-health'],
        scenes:
          typeof rawDomains.scenes === 'boolean'
            ? rawDomains.scenes
            : BRIEF_ISLAND_DEFAULT_PREFS.enabledDomains.scenes,
      },
    }
  } catch {
    return parseBriefIslandPrefs(null)
  }
}

export function isDramaScheduleStatus(
  value: unknown,
): value is 'upcoming' | 'delayed' | 'suspected_live' | 'released' {
  return value === 'upcoming' || value === 'delayed' || value === 'suspected_live' || value === 'released'
}

function validateHotlistCacheData(raw: Record<string, unknown>): BriefIslandHotlistSection | null {
  if (!Array.isArray(raw.sources)) return null
  const sources: BriefIslandHotlistSource[] = []
  for (const src of raw.sources) {
    if (!isRecord(src)) continue
    const id = typeof src.id === 'string' ? src.id.trim() : ''
    const name = typeof src.name === 'string' ? sanitizeUserCopy(src.name) : ''
    const homeUrl = typeof src.homeUrl === 'string' ? safeHref(src.homeUrl, '') : ''
    const status = src.status
    const fetchedAt = asPositiveTimestamp(src.fetchedAt)
    if (!id || !name || !homeUrl) continue
    if (status !== 'ok' && status !== 'stale') continue
    if (fetchedAt === null) continue
    if (!Array.isArray(src.items) || src.items.length === 0) continue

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
      const hotText = hotValue !== null ? asNullableString(item.hotText) ?? formatHotValue(hotValue) : null
      const hotLabel = asNullableString(item.hotLabel)
      items.push({ title, url, hotValue, hotText, hotLabel })
      if (items.length >= HOTLIST_MAX_ITEMS_PER_SOURCE) break
    }
    if (items.length === 0) continue
    sources.push({ id, name, homeUrl, status, fetchedAt, items })
    if (sources.length >= HOTLIST_MAX_SOURCES) break
  }
  if (sources.length === 0) return null
  const sourceTimestamp = Math.min(...sources.map((s) => s.fetchedAt))
  const isStale = sources.some((s) => s.status === 'stale')
  return { sourceTimestamp, isStale, sources }
}

function validateDramaCacheData(raw: Record<string, unknown>): BriefIslandDramaSection | null {
  if (!Array.isArray(raw.items) || !Array.isArray(raw.localDue)) return null
  const items: BriefIslandDramaItem[] = []
  for (const item of raw.items) {
    if (!isRecord(item)) continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const title = typeof item.title === 'string' ? sanitizeUserCopy(item.title) : ''
    if (!id || !title) continue
    if (item.url !== null && item.url !== undefined && typeof item.url !== 'string') continue
    const url = typeof item.url === 'string' ? safeHref(item.url, '') || null : null
    if (typeof item.url === 'string' && item.url.trim() !== '' && url === null) continue
    const rawRankLabel = asNullableString(item.rankLabel)
    const rankLabel = rawRankLabel && VALID_RANK_LABEL_RE.test(rawRankLabel) ? rawRankLabel : null
    const scheduleStatus = isDramaScheduleStatus(item.scheduleStatus) ? item.scheduleStatus : null
    if (typeof item.isPeakMetric !== 'boolean') continue
    items.push({
      id,
      title,
      url,
      releaseDate: asNullableString(item.releaseDate),
      scheduleStatus,
      rankLabel,
      metricText: asNullableString(item.metricText),
      isPeakMetric: item.isPeakMetric,
      platform: asNullableString(item.platform) ? sanitizeUserCopy(item.platform as string) : null,
    })
    if (items.length >= DRAMA_MAX_ITEMS) break
  }

  const localDue: BriefIslandLocalWatchItem[] = []
  for (const w of raw.localDue) {
    if (!isRecord(w)) continue
    const key = typeof w.key === 'string' ? w.key.trim() : ''
    const title = typeof w.title === 'string' ? sanitizeUserCopy(w.title) : ''
    const platformTitle = typeof w.platformTitle === 'string' ? sanitizeUserCopy(w.platformTitle) : ''
    const episode = asNonNegativeInteger(w.episode)
    if (!key || !title || !platformTitle || episode === null || typeof w.reserved !== 'boolean') continue
    if (w.playUrl !== null && w.playUrl !== undefined && typeof w.playUrl !== 'string') continue
    const playUrl = typeof w.playUrl === 'string' ? safeHref(w.playUrl, '') || null : null
    if (typeof w.playUrl === 'string' && w.playUrl.trim() !== '' && playUrl === null) continue
    localDue.push({
      key,
      title,
      platformTitle,
      playUrl,
      episode,
      reserved: w.reserved,
      premiereDate: asNullableString(w.premiereDate),
    })
    if (localDue.length >= DRAMA_MAX_ITEMS) break
  }

  if (items.length === 0 && localDue.length === 0) return null
  const rawSnapDate = typeof raw.snapshotDate === 'string' ? raw.snapshotDate.trim() : ''
  const snapshotDate = rawSnapDate && isRealDateKey(rawSnapDate) ? rawSnapDate : null
  const sourceTimestamp = asPositiveTimestamp(raw.sourceTimestamp)
  return {
    sourceTimestamp,
    snapshotDate,
    isNonToday: typeof raw.isNonToday === 'boolean' ? raw.isNonToday : undefined,
    items,
    localDue,
  }
}

function validateFavoritesHealthCacheData(raw: Record<string, unknown>): BriefIslandFavoritesHealthSection | null {
  if (!Array.isArray(raw.items)) return null
  const probedCount = asNonNegativeInteger(raw.probedCount)
  if (probedCount === null) return null
  const failedCount = raw.failedCount === undefined ? 0 : asNonNegativeInteger(raw.failedCount)
  if (failedCount === null) return null

  const items: FavoriteHealthChangeItem[] = []
  for (const item of raw.items) {
    if (!isRecord(item)) continue
    const siteId = typeof item.siteId === 'string' ? item.siteId.trim() : ''
    const title = typeof item.title === 'string' ? sanitizeUserCopy(item.title) : ''
    const kind = item.kind
    const checkedAt = asPositiveTimestamp(item.checkedAt)
    const previousCheckedAt = asPositiveTimestamp(item.previousCheckedAt)
    if (!siteId || !title) continue
    if (kind !== 'degraded' && kind !== 'recovered') continue
    if (checkedAt === null || previousCheckedAt === null) continue
    items.push({ siteId, title, kind, checkedAt, previousCheckedAt })
  }
  if (items.length === 0 || probedCount < items.length) return null
  const sourceTimestamp = Math.max(...items.map((i) => i.checkedAt))
  return {
    sourceTimestamp,
    items,
    probedCount,
    failedCount,
    isNonToday: typeof raw.isNonToday === 'boolean' ? raw.isNonToday : undefined,
  }
}

function validateScenesCacheData(raw: Record<string, unknown>): BriefIslandScenesSection | null {
  if (typeof raw.dateKey !== 'string' || !isRealDateKey(raw.dateKey)) return null
  if (typeof raw.isDegraded !== 'boolean') return null
  if (!Array.isArray(raw.items)) return null

  const items: BriefIslandSceneItem[] = []
  for (const s of raw.items) {
    if (!isRecord(s)) continue
    const id = typeof s.id === 'string' ? s.id.trim() : ''
    const title = typeof s.title === 'string' ? sanitizeUserCopy(s.title) : ''
    const siteCount = asPositiveInteger(s.siteCount)
    const resolvedStepCount = asNonNegativeInteger(s.resolvedStepCount)
    const stepCount = asNonNegativeInteger(s.stepCount)
    if (!id || !title || siteCount === null || resolvedStepCount === null || stepCount === null) continue
    const updatedAt = s.updatedAt === null || s.updatedAt === undefined ? null : asPositiveTimestamp(s.updatedAt)
    if (s.updatedAt !== null && s.updatedAt !== undefined && updatedAt === null) continue
    items.push({
      id,
      title,
      description: typeof s.description === 'string' ? sanitizeUserCopy(s.description) : '',
      siteCount,
      resolvedStepCount,
      stepCount,
      updatedAt,
    })
    if (items.length >= SCENES_MAX_ITEMS) break
  }
  if (items.length === 0) return null
  const timestamps = items.map((s) => s.updatedAt).filter((t): t is number => t !== null)
  const sourceTimestamp = timestamps.length > 0 ? Math.max(...timestamps) : null
  return {
    sourceTimestamp,
    dateKey: raw.dateKey,
    isDegraded: raw.isDegraded,
    isNonToday: typeof raw.isNonToday === 'boolean' ? raw.isNonToday : undefined,
    items,
  }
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
      if (meta.id === 'hotlist') {
        const data = validateHotlistCacheData(entry.data)
        if (data) out.hotlist = { data, cachedAt, sourceTimestamp: data.sourceTimestamp }
      } else if (meta.id === 'drama') {
        const data = validateDramaCacheData(entry.data)
        if (data) out.drama = { data, cachedAt, sourceTimestamp: data.sourceTimestamp }
      } else if (meta.id === 'favorites-health') {
        const data = validateFavoritesHealthCacheData(entry.data)
        if (data) out['favorites-health'] = { data, cachedAt, sourceTimestamp: data.sourceTimestamp }
      } else if (meta.id === 'scenes') {
        const data = validateScenesCacheData(entry.data)
        if (data) out.scenes = { data, cachedAt, sourceTimestamp: data.sourceTimestamp }
      }
    }
    return out
  } catch {
    return {}
  }
}

export function sanitizeBriefIslandCacheForPrefs(
  cache: BriefIslandCache,
  prefs: BriefIslandPrefs,
): BriefIslandCache {
  if (!prefs.enabled) return {}
  const out: BriefIslandCache = {}
  if (prefs.enabledDomains.hotlist && cache.hotlist) {
    out.hotlist = cache.hotlist
  }
  if (prefs.enabledDomains.drama && cache.drama) {
    if (prefs.localPersonalization) {
      out.drama = cache.drama
    } else if (cache.drama.data.items.length > 0) {
      out.drama = {
        ...cache.drama,
        data: { ...cache.drama.data, localDue: [] },
      }
    }
  }
  if (prefs.enabledDomains['favorites-health'] && prefs.localPersonalization && cache['favorites-health']) {
    out['favorites-health'] = cache['favorites-health']
  }
  if (prefs.enabledDomains.scenes && cache.scenes) {
    out.scenes = cache.scenes
  }
  return out
}
