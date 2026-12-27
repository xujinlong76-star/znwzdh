/**
 * 历史简报时间线的瘦身投影（/brief 首屏载荷治理，#844）。
 *
 * 背景：BriefTimeline 是客户端岛，服务端把 14 天完整
 * HubBriefHistoryDay（每条 newSites 全字段 + hotPicks 全字段含
 * sourceName/hotValue/hotLabel/fetchedAt）序列化进 flight——线上
 * 实测 history 段 160,420 字符（2026-12-24 03:28 CST，/brief
 * 全页 849,181B）。但渲染只用 date/opening/newSitesScope、数组
 * 长度计数、新收录前 4 条的 id+slug+title、热榜前 3 条的
 * source+rank+title+url。其余字段下发纯属载荷浪费。
 *
 * 口径不变：计数在此由数组长度实算后下发（契约 R2「数字只能由
 * 数组长度实算」——实算点从客户端渲染前移到投影处，数字仍只来自
 * 真实数组长度，不写死、不估算）；截断条数与组件原 slice(0, 4) /
 * slice(0, 3) 完全一致，渲染结果逐字不变。
 *
 * 输入用结构类型而非 import lib/server/brief：本文件同时被服务端
 * page 与客户端岛（续拉合并）引用，不能把服务端模块拉进客户端包。
 */

/** 投影输入：HubBriefHistoryDay 的结构子集（字段名照契约 §1.3） */
export interface BriefHistoryDayInput {
  date: string
  opening: string
  newSites: Array<{ id: string; slug?: string | null; title: string }>
  newSitesScope: 'today' | 'recent'
  hotPicks: Array<{ source: string; rank: number; title: string; url: string }>
}

/** 瘦身后的单日条目：只含时间线渲染真正读取的字段 */
export interface BriefTimelineDay {
  date: string
  opening: string
  newSitesScope: 'today' | 'recent'
  /** 由投影时 newSites.length 实算（R2），客户端不再持有全量数组 */
  newSiteCount: number
  /** 由投影时 hotPicks.length 实算（R2） */
  hotPickCount: number
  /** 渲染上限前 4 条，只留 id+slug+title（slug 供详情内链免 UUID 一跳） */
  newSites: Array<{ id: string; slug?: string | null; title: string }>
  /** 渲染上限前 3 条，只留 source+rank+title+url */
  hotPicks: Array<{ source: string; rank: number; title: string; url: string }>
}

export interface BriefTimelineHistory {
  days: BriefTimelineDay[]
  hasMore: boolean
}

export function projectBriefHistoryDay(day: BriefHistoryDayInput): BriefTimelineDay {
  return {
    date: day.date,
    opening: day.opening,
    newSitesScope: day.newSitesScope,
    newSiteCount: day.newSites.length,
    hotPickCount: day.hotPicks.length,
    newSites: day.newSites
      .slice(0, 4)
      .map((site) => ({ id: site.id, slug: site.slug ?? null, title: site.title })),
    hotPicks: day.hotPicks
      .slice(0, 3)
      .map((pick) => ({ source: pick.source, rank: pick.rank, title: pick.title, url: pick.url })),
  }
}

export function projectBriefHistory(history: {
  days: BriefHistoryDayInput[]
  hasMore: boolean
}): BriefTimelineHistory {
  return { days: history.days.map(projectBriefHistoryDay), hasMore: history.hasMore }
}
