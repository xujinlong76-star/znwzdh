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
/** 追剧公开快照非今日告警阈值：48 小时 */
export const DRAMA_STALE_MS = 48 * 60 * 60_000
/** 追剧公开快照年龄上限：7 天（超期剥离公开榜单条目，仅保留今日到期本地追剧） */
export const DRAMA_MAX_AGE_MS = 7 * 24 * 60 * 60_000
/** 收藏站存活变化年龄上限：7 天（超期不冒充近期变化） */
export const FAVORITES_HEALTH_MAX_AGE_MS = 7 * 24 * 60 * 60_000
/** 场景包旧缓存保留上限：48 小时 */
export const SCENES_CACHE_MAX_AGE_MS = 48 * 60 * 60_000

const HOTLIST_MAX_SOURCES = 3
const HOTLIST_MAX_ITEMS_PER_SOURCE = 2
const DRAMA_MAX_ITEMS = 4
const SCENES_MAX_ITEMS = 4
const VALID_RANK_LABEL_RE = /^(?:热播|热搜) #[1-9]\d*$/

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asPositiveTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function asPositiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

function asNonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

function asNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null
  return typeof value === 'string' ? value : null
}

function isRealDateKey(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const dt = new Date(Date.UTC(year, month - 1, day))
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
}

function shanghaiDateEndMs(dateKey: string): number | null {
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

function isTimestampNonToday(ts: number | null, now: number): boolean {
  if (ts === null) return true
  return shanghaiDateKey(ts) !== shanghaiDateKey(now)
}

/* ----------------------------- 偏好与缓存深校验读写 ----------------------------- */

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

export function readBriefIslandPrefs(): BriefIslandPrefs {
  return parseBriefIslandPrefs(readRaw(BRIEF_ISLAND_PREFS_KEY))
}

export function writeBriefIslandPrefs(prefs: BriefIslandPrefs): void {
  writeRaw(BRIEF_ISLAND_PREFS_KEY, JSON.stringify(prefs))
}

function isDramaScheduleStatus(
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

export function readBriefIslandCache(): BriefIslandCache {
  return parseBriefIslandCache(readRaw(BRIEF_ISLAND_CACHE_KEY))
}

export function writeBriefIslandCache(cache: BriefIslandCache): void {
  writeRaw(BRIEF_ISLAND_CACHE_KEY, JSON.stringify(cache))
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
