import { cacheLife, cacheTag } from 'next/cache'
import { hubGet, hubGetProbe, hubGetWithRetry, type HubProbe } from './hub'
import { HUB_CACHE_TAG } from './hub-cache'
import { formatShanghaiClock } from '../relative-time'

/**
 * 每日简报 + 全网热榜的服务端取数（GET /api/brief/today、GET /api/hotlist）。
 *
 * 数据都在中枢：热榜由 hotlist_refresh 任务低频抓取落缓存，简报由
 * daily_brief 任务按天组版落库。这里只是类型化转发，页面不许自己拼
 * 第二份榜单或现算简报。服务端取数不带用户身份——简报的在追提醒段
 * 由客户端岛带身份再取（见 app/brief/brief-watch.tsx）。
 */

interface HubHotlistItem {
  rank: number
  title: string
  url: string
  hotValue: number | null
  hotLabel: string | null
}

/**
 * 热榜源地区登记事实（245 C 单：/api/hotlist 每源含 uncovered 下发
 * region:{scope,countries}，数组序恒 GLOBAL 注册原序）。旧 api 未
 * 合并 245 时缺席——可选字段，web 源列按 unknown 档降级保原序，
 * 不假填 global。运行时 hubGet 泛型直透，本类型只补登记形态。
 */
export interface HubHotlistSourceRegion {
  scope: 'local' | 'regional' | 'global' | 'unknown'
  countries: string[]
}

export interface HubHotlistSource {
  id: string
  name: string
  homeUrl: string
  /** ok = 最近一次抓取成功；stale = 抓取失败、下发上次缓存；empty = 还没抓到过 */
  status: 'ok' | 'stale' | 'empty'
  fetchedAt: number | null
  items: HubHotlistItem[]
  region?: HubHotlistSourceRegion
}

export interface HubHotlist {
  ok: true
  generatedAt: number | null
  sources: HubHotlistSource[]
  uncovered: Array<{
    id: string
    name: string
    homeUrl: string
    reason: string
    region?: HubHotlistSourceRegion
  }>
}

export interface HubBriefHotPick extends HubHotlistItem {
  source: string
  sourceName: string
  fetchedAt: number
}

export interface HubBriefNewSite {
  id: string
  slug?: string | null
  title: string
  url: string
  description: string | null
  createdAt: number
  addedOn: string
}

interface HubBriefWatchItem {
  key: string
  title: string
  platformTitle: string
  playUrl: string
  episode: number
  priority: 'high' | 'normal'
  /** 预约态开播日提醒才带：预计开播日（YYYY-MM-DD）。 */
  premiereDate?: string | null
  /** 预约态才为 true：平台待确认，无播放页。 */
  reserved?: boolean
}

export interface HubBrief {
  ok: true
  date: string
  isToday: boolean
  generatedAt: number
  opening: string
  openingMode: 'ai' | 'template'
  hotPicks: HubBriefHotPick[]
  /** today = 今天真有新增；recent = 无今日新增、展示最近收录（带日期） */
  newSitesScope: 'today' | 'recent'
  newSites: HubBriefNewSite[]
  watch: {
    due: HubBriefWatchItem[]
    check: HubBriefWatchItem[]
    /** 今天开播的预约剧（预计开播日就是今天，平台待确认）。 */
    premieringToday: HubBriefWatchItem[]
  } | null
}

/**
 * 拉取今日热榜（服务端直取中枢热榜接口）。
 * @param revalidate 缓存秒数，默认 300
 * @returns 热榜数据；取不到返回 null
 */
export async function loadHotlist(revalidate = 300): Promise<HubHotlist | null> {
  return hubGet<HubHotlist>('/api/hotlist', revalidate)
}

/**
 * 历史简报时间线（GET /api/brief/history，契约见
 * docs/specs/SPEC-brief-history-contract-2026-12-02.md §1.3）。
 *
 * 形状照冻结稿原文：days[] 按 date 倒序、每条带 date/generatedAt/opening/
 * openingMode/newSites/newSitesScope/hotPicks，外加 hasMore。
 * 契约 §0 明确**不返回** newSiteCount / hotPickCount——数字会脱离内容存在，
 * 前端只能用数组长度实算（R2）。这里原样转发，不做二次拼装。
 *
 * 空表是合法状态：端点回 200 + days:[]（§1.4），不回 404。
 * 中枢不可达时 hubGet 返回 null，页面据此走降级壳，**不当成空态**（§1.4）。
 */
export interface HubBriefHistoryDay {
  /** YYYY-MM-DD（Asia/Shanghai），取自 daily_briefs.date 原值，不做时区换算 */
  date: string
  generatedAt: number
  opening: string
  openingMode: 'ai' | 'template'
  /** 已截断的新收录摘要（与 brief.ts NEW_SITES_LIMIT 同源） */
  newSites: HubBriefNewSite[]
  /** today = 当天真有新增；recent = 当天无新增、给最近收录 */
  newSitesScope: 'today' | 'recent'
  /** 已截断的热榜精选摘要 */
  hotPicks: HubBriefHotPick[]
}

export interface HubBriefHistory {
  ok: true
  /** 按 date 倒序（最新在前），长度 ≤ limit */
  days: HubBriefHistoryDay[]
  /** 是否还有更早的记录（「加载更早」按钮的显隐依据） */
  hasMore: boolean
}

/** 契约 §1.2：默认 14 天，1 ≤ limit ≤ 60，越界按边界截断（不报错） */
export const BRIEF_HISTORY_DEFAULT_LIMIT = 14
export const BRIEF_HISTORY_MAX_LIMIT = 60

/**
 * 取历史简报。limit 在此按契约做边界截断，与中枢行为一致；
 * beforeDate 只在调用方显式翻页时传（严格早于该日期）。
 */
export async function loadBriefHistory(
  options: { limit?: number; beforeDate?: string } = {},
  revalidate = 300,
): Promise<HubBriefHistory | null> {
  const raw = options.limit ?? BRIEF_HISTORY_DEFAULT_LIMIT
  const limit = Math.min(Math.max(Math.trunc(Number.isFinite(raw) ? raw : BRIEF_HISTORY_DEFAULT_LIMIT), 1), BRIEF_HISTORY_MAX_LIMIT)
  const qs = new URLSearchParams({ limit: String(limit) })
  if (options.beforeDate) qs.set('beforeDate', options.beforeDate)
  return hubGet<HubBriefHistory>(`/api/brief/history?${qs.toString()}`, revalidate)
}

/**
 * 拉取今日简报（服务端直取中枢简报接口）。
 * @param revalidate 缓存秒数，默认 300
 * @returns 今日简报；取不到返回 null
 */
export async function loadBriefToday(revalidate = 300): Promise<HubBrief | null> {
  return hubGet<HubBrief>('/api/brief/today', revalidate)
}

/**
 * 按日期取某一天的简报详情（GET /api/brief/today?date=YYYY-MM-DD）。
 * 三态探针：往期不存在（中枢确认 404）= miss，详情页据此 notFound，
 * 不拿今日版冒充往期；中枢故障/抖动 = failed，详情页走错误边界，
 * 不把故障伪装成 404（hubGet 会把两者都折叠成 null）。日期合法性
 * 由调用方先校验。
 */
export async function loadBriefByDate(date: string, revalidate = 300): Promise<HubProbe<HubBrief>> {
  return hubGetProbe<HubBrief>(`/api/brief/today?date=${encodeURIComponent(date)}`, revalidate)
}

/**
 * Cache Components 试点（/brief）：'use cache' 分档缓存版取数。
 *
 * 与上方 fetch Data Cache 版的差别只有缓存层：这里单层 'use cache'
 * （cacheLife 后台刷新 300s、硬过期 3600s）+ cacheTag(HUB_CACHE_TAG)，
 * 内部 hubGet 传 0 不再叠 fetch 缓存，避免双轨不一致；写侧
 * revalidateTag(HUB_CACHE_TAG, 'max') 对 use cache 条目同样生效。
 *
 * 失败绝不进缓存（58q8 ④）：旧口径把 hubGet 的 null 当正常返回值缓存
 * 到刷新窗口——中枢一次抖动/冷启动超时，/brief 就持续显示「简报服务
 * 未启动」直到窗口过期。现口径：缓存函数内取数失败抛错（Next 不缓存
 * 抛错的 'use cache' 结果），外层 catch 后做一次不缓存的直取重试
 * （hubGetWithRetry 再吸收一枪瞬时抖动）；仍失败才返回 null 给页面
 * 降级壳，但下一次请求会重新直取，不再被失败缓存钉住。
 *
 * 调用方约束：抛错的 'use cache' 若在构建期预渲染被填充，会让整个
 * next build 失败（构建期无中枢，取数必失败）。故 /brief 的数据段与
 * generateMetadata 先 await connection() 推迟到请求时渲染，缓存只在
 * 运行时填充（PR #615 E2E 构建失败修复）。
 */
const BRIEF_CACHE_LIFE = { stale: 60, revalidate: 300, expire: 3600 } as const

async function loadBriefTodayCachedInner(): Promise<HubBrief> {
  'use cache'
  cacheLife(BRIEF_CACHE_LIFE)
  cacheTag(HUB_CACHE_TAG)
  const result = await hubGetWithRetry<HubBrief>('/api/brief/today', 0)
  if (!result) throw new Error('brief-today-unavailable')
  return result
}

export async function loadBriefTodayCached(): Promise<HubBrief | null> {
  try {
    return await loadBriefTodayCachedInner()
  } catch {
    return hubGetWithRetry<HubBrief>('/api/brief/today', 0)
  }
}

async function loadHotlistCachedInner(): Promise<HubHotlist> {
  'use cache'
  cacheLife(BRIEF_CACHE_LIFE)
  cacheTag(HUB_CACHE_TAG)
  const result = await hubGetWithRetry<HubHotlist>('/api/hotlist', 0)
  if (!result) throw new Error('hotlist-unavailable')
  return result
}

export async function loadHotlistCached(): Promise<HubHotlist | null> {
  try {
    return await loadHotlistCachedInner()
  } catch {
    return hubGetWithRetry<HubHotlist>('/api/hotlist', 0)
  }
}

async function loadBriefHistoryCachedInner(limit: number): Promise<HubBriefHistory> {
  'use cache'
  cacheLife(BRIEF_CACHE_LIFE)
  cacheTag(HUB_CACHE_TAG)
  const result = await hubGetWithRetry<HubBriefHistory>(`/api/brief/history?limit=${limit}`, 0)
  if (!result) throw new Error('brief-history-unavailable')
  return result
}

export async function loadBriefHistoryCached(
  limit = BRIEF_HISTORY_DEFAULT_LIMIT,
): Promise<HubBriefHistory | null> {
  const clamped = Math.min(
    Math.max(Math.trunc(Number.isFinite(limit) ? limit : BRIEF_HISTORY_DEFAULT_LIMIT), 1),
    BRIEF_HISTORY_MAX_LIMIT,
  )
  try {
    return await loadBriefHistoryCachedInner(clamped)
  } catch {
    return hubGetWithRetry<HubBriefHistory>(`/api/brief/history?limit=${clamped}`, 0)
  }
}

/** 毫秒戳 → 上海时间 HH:mm（展示「更新于 / 生成于」；固定 Asia/Shanghai
 * 并由调用方标注时区，不随服务器 TZ 漂移——fullscan-1211 ⑨：UTC 服务器上
 * 曾显示错位 8 小时的裸时钟；实现收口到 relative-time.formatShanghaiClock） */
export function formatClock(ts: number | null): string | null {
  return formatShanghaiClock(ts)
}
