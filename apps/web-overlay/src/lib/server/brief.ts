import { hubGet } from './hub'

/**
 * 每日简报 + 全网热榜的服务端取数（GET /api/brief/today、GET /api/hotlist）。
 *
 * 数据都在中枢：热榜由 hotlist_refresh 任务低频抓取落缓存，简报由
 * daily_brief 任务按天组版落库。这里只是类型化转发，页面不许自己拼
 * 第二份榜单或现算简报。服务端取数不带用户身份——简报的在追提醒段
 * 由客户端岛带身份再取（见 app/brief/brief-watch.tsx）。
 */

export interface HubHotlistItem {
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

export interface HubHotlist {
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

export interface HubBriefWatchItem {
  key: string
  title: string
  platformTitle: string
  playUrl: string
  episode: number
  priority: 'high' | 'normal'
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
  watch: { due: HubBriefWatchItem[]; check: HubBriefWatchItem[] } | null
}

export async function loadHotlist(revalidate = 300): Promise<HubHotlist | null> {
  return hubGet<HubHotlist>('/api/hotlist', revalidate)
}

export async function loadBriefToday(revalidate = 300): Promise<HubBrief | null> {
  return hubGet<HubBrief>('/api/brief/today', revalidate)
}

/** 热度数值展示：12345 → 1.2万；源站没给数值时返回 null（不编造） */
export function formatHotValue(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null
  if (value >= 100_000_000) return `${(value / 100_000_000).toFixed(1).replace(/\.0$/, '')}亿`
  if (value >= 10_000) return `${(value / 10_000).toFixed(1).replace(/\.0$/, '')}万`
  return String(value)
}

/**
 * 热度精确数：468792 → "468,792"（千分位分隔）。
 *
 * 溯源（走查 A4，2026-11-13）：简报 B 站栏第 10–30 项热度全显示 "103.1万"，
 * 看着像占位值。查证：B 站官方接口返回的 heat_score 本就是互不相同的
 * 真实值（2026-11-14 实测第 10–19 名为 468792、468791、468789……，
 * 相邻只差 1–3；2026-11-11 fixture 里第 6–10 名差数千），是 1 位小数
 * 的万级换算（1000 一档）把它们压成了同一个显示值，不是源站造假、
 * 也不是本站编数。同一榜单里撞车时改显示精确数，让每条的数都对得上。
 */
export function formatHotValueExact(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null
  return Math.trunc(value).toLocaleString('en-US')
}

/**
 * 同榜热度去撞车：先按 formatHotValue 换算，同一榜单里换算后相同的
 * 几条改显示精确数；没撞车的保持万/亿写法、null 保持 null。
 * 原始值字面相同时精确数也相同——那是源站真的返回了同一个数，如实展示。
 */
export function distinctHotDisplays(values: ReadonlyArray<number | null | undefined>): Array<string | null> {
  const formatted = values.map((v) => formatHotValue(v))
  const counts = new Map<string, number>()
  for (const f of formatted) {
    if (f !== null) counts.set(f, (counts.get(f) ?? 0) + 1)
  }
  return values.map((v, i) => {
    const f = formatted[i]
    if (f === null) return null
    return (counts.get(f) ?? 0) > 1 ? formatHotValueExact(v) : f
  })
}

/** 毫秒戳 → HH:mm（展示「更新于」/「生成于」）。一律按 Asia/Shanghai 渲染，与简报的日期口径一致，不依赖服务器本地时区——服务器时区一旦不是东八区，旧写法（getHours）会把时间整体平移，甚至显示出未来的时间。 */
const BRIEF_TIME_ZONE = 'Asia/Shanghai'
const clockFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: BRIEF_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
export function formatClock(ts: number | null): string | null {
  if (!ts) return null
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return null
  return clockFmt.format(d)
}

/**
 * 简报新鲜度（走查 A4）：生成时刻距现在的相对时长，供页头
 * "生成于 HH:mm（X 小时前）" 用。只算两个 epoch 毫秒戳的差，
 * 不依赖服务器本地时区；未来时间钳到"刚刚"。
 */
export function formatBriefAge(generatedAt: number, nowMs: number = Date.now()): string {
  const diff = Math.max(0, nowMs - generatedAt)
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.floor(hours / 24)} 天前`
}

/** 每日简报组版任务 daily_brief 的定时：每天 05:00（Asia/Shanghai，jobs.ts DAILY5AM = "0 5 * * *"） */
export const BRIEF_DAILY_UPDATE_HOUR = 5

/**
 * 下次组版时间（走查 A4）：下一个 05:00（Asia/Shanghai）。05:00 前是
 * "今日 05:00"，05:00 后是"明日 05:00"。只读 Asia/Shanghai 的钟点，
 * 不跟服务器本地时区走。
 */
const shanghaiHourFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: BRIEF_TIME_ZONE,
  hour: '2-digit',
  hourCycle: 'h23',
})
export function nextBriefUpdateLabel(nowMs: number = Date.now()): string {
  const hour = Number(shanghaiHourFmt.format(new Date(nowMs)))
  return hour < BRIEF_DAILY_UPDATE_HOUR ? '今日 05:00' : '明日 05:00'
}

export interface FoldedHotPickEntry {
  source: string
  sourceName: string
  rank: number
  hotValue: number | null
  hotLabel: string | null
}

export interface FoldedHotPick {
  /** 归一化标题（去空白与标点）做去重键；同题不同源的条目折成一组 */
  key: string
  title: string
  url: string
  /** 按精选原顺序排列的各源条目（首个为链接目标） */
  entries: FoldedHotPickEntry[]
}

/** 标题归一化：只留字母与数字，去空白/标点/符号——同一话题在各平台的标题通常逐字相同，归一化后才能跨源认出是同一题。 */
export function normalizeHotTitle(title: string): string {
  const key = title.replace(/[^\p{L}\p{N}]/gu, '')
  return key || title
}

/**
 * 今日热榜精选跨源折叠：同一话题出现在多个平台时只留一行，各源热度并列展示。
 * 顺序按精选原顺序（源注册顺序 × 源内排名），不重排、不混算总榜；
 * 同题不同表述（标题不逐字相同）不强行合并，宁可多留一行也不错并两条。
 */
export function foldHotPicks(picks: HubBriefHotPick[]): FoldedHotPick[] {
  const groups: FoldedHotPick[] = []
  const byKey = new Map<string, FoldedHotPick>()
  for (const pick of picks) {
    const key = normalizeHotTitle(pick.title)
    let group = byKey.get(key)
    if (!group) {
      group = { key, title: pick.title, url: pick.url, entries: [] }
      byKey.set(key, group)
      groups.push(group)
    }
    group.entries.push({
      source: pick.source,
      sourceName: pick.sourceName,
      rank: pick.rank,
      hotValue: pick.hotValue,
      hotLabel: pick.hotLabel,
    })
  }
  return groups
}
