import { hubGet } from './hub'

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

export interface HubHotlistSource {
  id: string
  name: string
  homeUrl: string
  /** ok = 最近一次抓取成功；stale = 抓取失败、下发上次缓存；empty = 还没抓到过 */
  status: 'ok' | 'stale' | 'empty'
  fetchedAt: number | null
  items: HubHotlistItem[]
}

interface HubHotlist {
  ok: true
  generatedAt: number | null
  sources: HubHotlistSource[]
  uncovered: Array<{ id: string; name: string; homeUrl: string; reason: string }>
}

export interface HubBriefHotPick extends HubHotlistItem {
  source: string
  sourceName: string
  fetchedAt: number
}

export interface HubBriefNewSite {
  id: string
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

/** 毫秒戳 → HH:mm（展示「更新于」） */
export function formatClock(ts: number | null): string | null {
  if (!ts) return null
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return null
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
