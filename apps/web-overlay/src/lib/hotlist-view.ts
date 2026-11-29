import type { HubHotlist, HubHotlistSource } from './server/brief'

/**
 * /hot trending 页签（全网热榜）的纯函数：排序、计数、筛选、新鲜度判定。
 *
 * 不含 React、不读库、不发请求——/hot 的服务端 page 与客户端岛共用，
 * vitest 可直接行为测试（仓库 vitest 是 node 环境）。
 *
 * 口径（2026-11-29 真实热榜轮）：
 *  - 默认不去重：五源各 50 条原样并列，共 250 条；跨源标题去重
 *    （241 条）是待产品拍板项，本轮不做；
 *  - 只用源内 rank：各源热度口径不同，跨源绝不混算、不排总榜；
 *  - hotValue 为 null 的源（如百度）不得编造数值，渲染层直接不显示数值。
 */

/** /hot 全网热榜列的展示顺序：微博 → 百度 → 头条 → 抖音 → B站 → 知乎 */
export const HOTLIST_SOURCE_ORDER = ['weibo', 'baidu', 'toutiao', 'douyin', 'bilibili', 'zhihu'] as const

/** 整榜过期阈值（W6）：generatedAt 龄超 60 分钟，页面显示「数据可能不是最新」。 */
export const HOTLIST_STALE_AFTER_MS = 60 * 60_000

/**
 * 按展示顺序排源：已知 id 按 HOTLIST_SOURCE_ORDER，未知 id 保持原相对顺序
 * 排在最后（上游新增源不丢、不插队）。
 */
export function sortHotlistSources(sources: readonly HubHotlistSource[]): HubHotlistSource[] {
  const rank = new Map<string, number>(HOTLIST_SOURCE_ORDER.map((id, i) => [id, i]))
  return [...sources].sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER))
}

/** 整榜条目总数（五源各 50 条时为 250）；hotlist 为 null（未取回）时为 0。 */
export function hotlistTotalCount(hotlist: HubHotlist | null): number {
  if (!hotlist) return 0
  return hotlist.sources.reduce((sum, s) => sum + s.items.length, 0)
}

/**
 * 整榜是否已过期：generatedAt 为 null（从未成功抓取过）时年龄未知，
 * 不臆断过期、不出横幅——全空态另有诚实空态负责。
 */
export function isHotlistStale(generatedAt: number | null, now: number = Date.now()): boolean {
  if (generatedAt == null || !Number.isFinite(generatedAt) || generatedAt <= 0) return false
  return now - generatedAt > HOTLIST_STALE_AFTER_MS
}

/** 毫秒戳 → 本地 HH:mm（展示「更新于」）；无效戳返回 null，不编造时间。 */
export function formatHotlistClock(ts: number | null | undefined): string | null {
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return null
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return null
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * 按筛选词过滤整榜（标题或源名含词即命中，大小写不敏感）。
 *
 * 空词原样返回同一对象（不复制）；每源 items 过滤后源本身保留——
 * 空源由渲染层按 hotlistSourceEmptyCopy 出空体，不静默丢弃。
 */
export function filterHotlist(hotlist: HubHotlist, query: string): HubHotlist {
  const q = query.trim().toLowerCase()
  if (!q) return hotlist
  return {
    ...hotlist,
    sources: hotlist.sources.map((s) => ({
      ...s,
      items: s.items.filter(
        (item) => item.title.toLowerCase().includes(q) || s.name.toLowerCase().includes(q),
      ),
    })),
  }
}
