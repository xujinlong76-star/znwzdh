/**
 * NavHub 中枢 API 客户端子模块：搜索历史 / 访问历史 / 用户画像。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import type { DegradedHandler } from '../degrade'
import type { SearchHistoryPageResponse } from '../rest-contracts.generated'
import { anonHeaders, degrade, getJson, sendJson } from './core'

/* ------------------------------ 搜索历史 ------------------------------ */

export async function fetchSearchHistory(identity: string, limit = 8, onDegraded?: DegradedHandler): Promise<string[]> {
  return degrade([], async () => {
    const data = await getJson<SearchHistoryPageResponse>(
      '/api/search-history?limit=' + limit,
      undefined,
      anonHeaders(identity),
    )
    return data.items.map((i) => i.query)
  }, onDegraded)
}

/** 历史记录条目：形状直接取生成契约（GET /api/search-history） */
export type HubSearchHistoryItem = SearchHistoryPageResponse['items'][number]

export async function fetchSearchHistoryPage(
  identity: string,
  options: { limit?: number; offset?: number } = {},
  onDegraded?: DegradedHandler,
): Promise<SearchHistoryPageResponse> {
  const limit = options.limit ?? 20
  const offset = options.offset ?? 0
  return degrade(
    { items: [], hasMore: false, nextOffset: offset },
    () =>
      getJson<SearchHistoryPageResponse>(
        '/api/search-history?limit=' + limit + '&offset=' + offset,
        undefined,
        anonHeaders(identity),
      ),
    onDegraded,
  )
}

export async function deleteSearchHistoryItem(identity: string, id: number, onDegraded?: DegradedHandler): Promise<boolean> {
  return degrade(
    false,
    async () => {
      await sendJson(
        '/api/search-history/' + id,
        'DELETE',
        undefined,
        undefined,
        anonHeaders(identity),
      )
      return true
    },
    onDegraded,
  )
}

export async function clearCloudSearchHistory(identity: string, onDegraded?: DegradedHandler): Promise<boolean> {
  return degrade(
    false,
    async () => {
      await sendJson('/api/search-history', 'DELETE', undefined, undefined, anonHeaders(identity))
      return true
    },
    onDegraded,
  )
}

/**
 * 批量清理零结果记录（T4）：服务端一次往返完成筛选与删除，
 * 替代此前「逐条 DELETE 串行循环」。返回实际删除条数；失败返回 null。
 */
export async function batchCleanZeroResultSearchHistory(
  identity: string,
  onDegraded?: DegradedHandler,
): Promise<number | null> {
  return degrade<number | null>(
    null,
    async () => {
      const res = await sendJson(
        '/api/search-history/batch-delete',
        'POST',
        { filter: 'zero_results' },
        undefined,
        anonHeaders(identity),
      ) as { removed?: number }
      return typeof res?.removed === 'number' ? res.removed : null
    },
    onDegraded,
  )
}

/**
 * 页内即时筛选的查询记录已移至 lib/search-history-record.ts。
 *
 * /sites 首屏经 lib/local-search-record.ts 只需要这一条记录入口；留在
 * navhub-api.ts 里会把 134KB 的中枢客户端整个值 import 进首屏 chunk
 *（CI /sites 与 /sites/p/[n] 各超预算 57KB）。这里只留 re-export 兼容
 * 旧调用方，函数本体与语义见新模块（原样平移，一字未改）。
 */
export { recordLocalSearchHistory } from '../search-history-record'

/* --------------------------- 访问历史（T23） --------------------------- */

export interface HubVisitItem {
  id: number
  siteId: string
  at: number
  site: { id: string; title: string; url: string; description: string | null } | null
}

/**
 * 访问历史分页（U-239：匿名态必须自报 anon 身份头）。
 *
 * 走 /api/hub/me/visits（代理转发到中枢），不是 BFF /api/me——代理无会话
 * 时只认客户端自报的 anon 身份（签名后转发）；不带头即 verdict anonymous，
 * 中枢 identityTrusted 不过，直接 401。登录态代理用会话身份覆盖客户端
 * 自报头，传 identity 不影响登录行为。与 fetchSearchHistoryPage 同款。
 * 降级返回 null：调用方据此区分「确实没有访问记录」与「云端取不到」。
 */
export async function fetchVisitsPage(
  identity: string,
  options: { limit?: number; offset?: number } = {},
  onDegraded?: DegradedHandler,
): Promise<{ items: HubVisitItem[]; total: number; hasMore: boolean; nextOffset: number } | null> {
  const limit = options.limit ?? 20
  const offset = options.offset ?? 0
  return degrade(
    null,
    async () => {
      const data = await getJson<{ items?: HubVisitItem[]; total?: number; hasMore?: boolean; nextOffset?: number }>(
        '/api/me/visits?limit=' + limit + '&offset=' + offset,
        undefined,
        anonHeaders(identity),
      )
      return {
        items: Array.isArray(data.items) ? data.items : [],
        total: Number(data.total ?? 0),
        hasMore: Boolean(data.hasMore),
        nextOffset: Number(data.nextOffset ?? offset),
      }
    },
    onDegraded,
  )
}

/* ------------------------------ 画像 ------------------------------ */

export interface HubProfileExplain {
  profile: {
    topCategories: string[]
    topTags: string[]
    visitedSiteIds: string[]
    favoriteSiteIds: string[]
    searchCount: number
    updatedAt: number
  } | null
  explain: {
    windowDays: number
    personalizationEnabled: boolean
    favoriteSignalCutoff: number
    signalCounts: { click: number; favorite: number; searches: number }
    generatedAt: number
  }
}

export async function fetchProfileExplain(identity: string, onDegraded?: DegradedHandler): Promise<HubProfileExplain | null> {
  return degrade<HubProfileExplain | null>(null, () =>
    getJson<HubProfileExplain>(
      '/api/profile?explain=1',
      undefined,
      anonHeaders(identity),
    ), onDegraded)
}

/** 清理某一类画像信号（click / search / favorite），服务端会立即重建画像 */
export async function clearProfileSignals(
  identity: string,
  kind: 'click' | 'search' | 'favorite',
  onDegraded?: DegradedHandler,
): Promise<boolean> {
  return degrade(
    false,
    async () => {
      await sendJson(
        '/api/profile/signals/' + kind,
        'DELETE',
        undefined,
        undefined,
        anonHeaders(identity),
      )
      return true
    },
    onDegraded,
  )
}
