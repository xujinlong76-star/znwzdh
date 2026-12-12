/**
 * NavHub 中枢 API 客户端子模块：收藏夹 / 追剧与考试同步 / 待找与自定义站点 / 收藏回收站。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import type { DegradedHandler } from '../degrade'
import type { FavoritesListResponse } from '../rest-contracts.generated'
import type { HubWatchEntry, WatchCadence } from '../watchlist'
import { anonHeaders, degrade, getJson, hubError, hubServerMessage, readSignal, sendJson } from './core'
import type { HubSite } from './types'

/* ------------------------------ 收藏夹 ------------------------------ */

/**
 * 契约生成物带 `[key: string]: unknown` 索引签名；直接用 Omit 会把具名字段一起
 * 折进索引签名（Omit 基于 keyof，string 覆盖了所有字面量键），这里先剥掉索引。
 */
type LiteralKeys<T> = { [K in keyof T as K extends string ? (string extends K ? never : K) : never]: T[K] }

/**
 * 收藏行：字段全部取自 GET /api/favorites 的契约生成物。
 * `site` 在收藏列表响应里恒有键（null 或站点详情），展示层也依赖它，故收窄回必填；
 * 写接口（创建/更新）不带 site，那种响应走 FavoriteCreateResponse/FavoriteUpdateResponse。
 */
export type HubFavorite = LiteralKeys<FavoritesListResponse['items'][number]> & { site: HubSite | null }

/** 云端收藏接口的返回形状（listFavorites / 同步结果共用） */
export type HubFavoriteFolder = FavoritesListResponse['folders'][number]

export interface HubFavoritesPayload {
  items: HubFavorite[]
  folders: HubFavoriteFolder[]
}

/**
 * 拉取云端收藏：收藏条目与文件夹；失败返回空集合并触发降级回调。
 * @param identity 匿名身份
 * @param onDegraded 降级回调
 * @returns 收藏条目与文件夹
 */
export async function listFavorites(identity: string, onDegraded?: DegradedHandler): Promise<HubFavoritesPayload> {
  return degrade<HubFavoritesPayload>(
    { items: [], folders: [] },
    () =>
      getJson<HubFavoritesPayload>(
        '/api/favorites',
        undefined,
        anonHeaders(identity),
      ),
    onDegraded,
  )
}

export type HubFavoriteSyncItem = HubFavorite & {
  /** 行最后更新时间（服务端时钟） */
  updatedAt?: number
  /** 非空表示墓碑：该 siteId 已被删除，本地必须一并移除 */
  deletedAt?: number | null
}

export interface HubFavoritesSyncPayload {
  ok: boolean
  applied: number
  /** U-371：本批被 LWW 跳过的 op 数（applied + skipped = 提交的 ops 数） */
  skipped?: number
  /** U-371：被跳过的 op 对应的 siteId（客户端按它保留脏标记、可重试） */
  skippedSiteIds?: string[]
  /** 超长备注被服务端截断的条数（此前类型未声明，回了也被丢弃） */
  truncatedNotes?: number
  /** 3c：本批 op 时间戳被服务端钳进 [now−30d, now+5min] 的条数（>0 说明本机时钟漂移） */
  clampedOps?: number
  /** 3d 分页：服务端单页响应字段；syncFavoritesBatch 内部已循环拉完，合并回执恒为 false */
  hasMore?: boolean
  nextCursor?: string | null
  version: number
  items: HubFavoriteSyncItem[]
  folders: HubFavoriteFolder[]
}

/**
 * 3d 分页拉取循环（三域共用）：首请求带 ops，后续页 ops=[] + cursor 续拉，
 * 直到 hasMore=false。合并口径：items 跨页拼接；applied/skipped 等计数取
 * 首响应（只有首请求带 ops）；version 取末页（全量水位）。
 * 任一页失败整批抛错——调用方重试会重推 ops（LWW 同 at 重推幂等跳过），
 * 且持久游标只在整批成功后才推进，不会漏页。
 * 老服务端不回 hasMore 时单页即终态，行为与分页上线前一致。
 */
const SYNC_PAGE_LIMIT = 1000
const SYNC_PAGE_MAX_PAGES = 200

async function pullAllSyncPages<T extends { items: unknown[]; version: number; hasMore?: boolean; nextCursor?: string | null }>(
  fetchPage: (cursor: string | undefined, first: boolean) => Promise<T>,
): Promise<T> {
  let merged: T | null = null
  let cursor: string | undefined
  for (let page = 0; page < SYNC_PAGE_MAX_PAGES; page++) {
    const payload = await fetchPage(cursor, page === 0)
    if (!merged) {
      merged = { ...payload, items: [...payload.items] }
    } else {
      merged.items.push(...payload.items)
      merged.version = payload.version
    }
    if (!payload.hasMore || !payload.nextCursor) {
      merged.hasMore = false
      merged.nextCursor = null
      return merged
    }
    if (payload.nextCursor === cursor) break
    cursor = payload.nextCursor
  }
  // 页数触顶或游标不推进：按失败处理，宁可整批重试也不许拿半截增量落库
  throw hubError(502, '同步分页未收敛，请稍后重试')
}

export interface FavoriteSyncOp {
  op: 'add' | 'update' | 'remove'
  siteId: string
  folderId?: string | null
  note?: string | null
  /** 标签（T22）：add 全量覆盖；update 显式传入才写；null = 清除 */
  tags?: string[] | null
  /** Quicklinks 对：成对发送（同有或同 null）；update 任一侧出现即按对结算 */
  quickPrefix?: string | null
  templateUrl?: string | null
  /** 客户端发生时间；省略则由服务端取当前时间（LWW 依据） */
  at?: number
}

/**
 * 批量同步（M1）：一次请求提交 ops 并取回 since 之后的增量（含墓碑）。
 *
 * 走 BFF `/api/me/favorites/sync`（会话派生身份）——匿名身份不适用，
 * 匿名分支仍走旧的逐条端点（见 useFavorites 的 syncFavoritesToCloud）。
 */
export async function syncFavoritesBatch(
  ops: FavoriteSyncOp[],
  since: number,
  onDegraded?: DegradedHandler,
): Promise<HubFavoritesSyncPayload | null> {
  return degrade<HubFavoritesSyncPayload | null>(
    null,
    async () =>
      pullAllSyncPages<HubFavoritesSyncPayload>(async (cursor, first) => {
        const res = await fetch('/api/me/favorites/sync', {
          method: 'POST',
          signal: readSignal(undefined),
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ ops: first ? ops : [], since, limit: SYNC_PAGE_LIMIT, ...(cursor ? { cursor } : {}) }),
        })
        if (!res.ok) {
          const detail = await hubServerMessage(res)
          throw hubError(res.status, detail.message, detail.payload)
        }
        const text = await res.text()
        return (text ? JSON.parse(text) : {}) as HubFavoritesSyncPayload
      }),
    onDegraded,
  )
}

/* ------------------------------ 追剧清单同步 ------------------------------ */

export interface WatchSyncOp {
  op: 'add' | 'update' | 'remove'
  key: string
  title?: string
  platformSiteId?: string
  platformTitle?: string
  playUrl?: string
  icon?: string | null
  episode?: number
  priority?: 'high' | 'normal'
  cadence?: WatchCadence
  remind?: boolean
  dismissedOn?: string | null
  lastProgressAt?: number
  createdAt?: number
  /** 客户端发生时间；省略则由服务端取当前时间（LWW 依据） */
  at?: number
}

export interface HubWatchSyncPayload {
  ok: boolean
  applied: number
  /**
   * U-460：服务端暂不回传 skipped 明细（只有 applied 计数）。声明为可选，
   * 供将来服务端补齐 skipped/skippedKeys 后客户端直接用；当前客户端按
   * applied 与回传 items 自行推导（见 useWatchlist 的 deriveSkippedWatchKeys）。
   */
  skipped?: number
  /** U-460：被 LWW 跳过的 op 对应的 key（服务端补齐后直接用，现由客户端推导） */
  skippedKeys?: string[]
  /** 3c：本批 op 时间戳被服务端钳进 [now−30d, now+5min] 的条数 */
  clampedOps?: number
  /** 3d 分页：服务端单页响应字段；syncWatchlistBatch 内部已循环拉完，合并回执恒为 false */
  hasMore?: boolean
  nextCursor?: string | null
  version: number
  items: HubWatchEntry[]
  truncatedTitles: number
}

/**
 * 追剧清单批量同步：与收藏同步同一套协议（ops + since 增量 + 墓碑），
 * 走 BFF `/api/me/watchlist/sync`（会话派生身份）——匿名身份不适用，
 * 未登录时清单只存本机（见 useWatchlist 的 syncWatchlistToCloud）。
 */
export async function syncWatchlistBatch(
  ops: WatchSyncOp[],
  since: number,
  onDegraded?: DegradedHandler,
): Promise<HubWatchSyncPayload | null> {
  return degrade<HubWatchSyncPayload | null>(
    null,
    async () =>
      pullAllSyncPages<HubWatchSyncPayload>(async (cursor, first) => {
        const res = await fetch('/api/me/watchlist/sync', {
          method: 'POST',
          signal: readSignal(undefined),
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ ops: first ? ops : [], since, limit: SYNC_PAGE_LIMIT, ...(cursor ? { cursor } : {}) }),
        })
        if (!res.ok) {
          const detail = await hubServerMessage(res)
          throw hubError(res.status, detail.message, detail.payload)
        }
        const text = await res.text()
        return (text ? JSON.parse(text) : {}) as HubWatchSyncPayload
      }),
    onDegraded,
  )
}

/* ------------------------------ 考试关注同步 ------------------------------ */

export interface MyExamSyncOp {
  op: 'follow' | 'check' | 'unfollow'
  examId: string
  /** follow/check 时的全量勾选组（调用方发本地整组，不发增量差分） */
  checked?: string[]
  createdAt?: number
  /** 客户端发生时间；省略则由服务端取当前时间（LWW 依据） */
  at?: number
}

export interface HubExamFollowItem {
  examId: string
  checked: string[]
  createdAt: number
  updatedAt: number
  deletedAt?: number | null
}

export interface HubMyExamsSyncPayload {
  ok: boolean
  applied: number
  /** 3c：本批 op 时间戳被服务端钳进 [now−30d, now+5min] 的条数 */
  clampedOps?: number
  /** 3d 分页：服务端单页响应字段；syncMyExamsBatch 内部已循环拉完，合并回执恒为 false */
  hasMore?: boolean
  nextCursor?: string | null
  version: number
  items: HubExamFollowItem[]
}

/**
 * 考试关注批量同步（U-379）：与追剧清单同步同一套协议（ops + since 增量 + 墓碑），
 * 走 BFF `/api/me/exams/sync`（会话派生身份）——匿名身份不适用，
 * 未登录时关注只存本机（见 useMyExams 的 syncMyExamsToCloud）。
 */
export async function syncMyExamsBatch(
  ops: MyExamSyncOp[],
  since: number,
  onDegraded?: DegradedHandler,
): Promise<HubMyExamsSyncPayload | null> {
  return degrade<HubMyExamsSyncPayload | null>(
    null,
    async () =>
      pullAllSyncPages<HubMyExamsSyncPayload>(async (cursor, first) => {
        const res = await fetch('/api/me/exams/sync', {
          method: 'POST',
          signal: readSignal(undefined),
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ ops: first ? ops : [], since, limit: SYNC_PAGE_LIMIT, ...(cursor ? { cursor } : {}) }),
        })
        if (!res.ok) {
          const detail = await hubServerMessage(res)
          throw hubError(res.status, detail.message, detail.payload)
        }
        const text = await res.text()
        return (text ? JSON.parse(text) : {}) as HubMyExamsSyncPayload
      }),
    onDegraded,
  )
}

/**
 * 添加收藏：成功返回 true，失败返回 false 并触发降级回调。
 * @param identity 匿名身份
 * @param siteId 站点 id
 * @param onDegraded 降级回调
 * @returns 是否添加成功
 */
export async function addFavorite(identity: string, siteId: string, onDegraded?: DegradedHandler): Promise<boolean> {
  return degrade(
    false,
    async () => {
      await sendJson('/api/favorites', 'POST', { siteId }, undefined, anonHeaders(identity))
      return true
    },
    onDegraded,
  )
}

/**
 * 取消收藏：成功返回 true，失败返回 false 并触发降级回调。
 * @param identity 匿名身份
 * @param siteId 站点 id
 * @param onDegraded 降级回调
 * @returns 是否取消成功
 */
export async function removeFavorite(identity: string, siteId: string, onDegraded?: DegradedHandler): Promise<boolean> {
  return degrade(
    false,
    async () => {
      await sendJson('/api/favorites/' + encodeURIComponent(siteId), 'DELETE', undefined, undefined, anonHeaders(identity))
      return true
    },
    onDegraded,
  )
}

/* ------------------------------ 待找与自定义站点 ------------------------------ */

/**
 * 待找（搜索容错纠错 · 出口一）：走 Next BFF `/api/me/wanted`
 *（会话派生身份 → 中枢按账号存储，与「我的站点」同口径）。
 * 未登录时 BFF 回 401 —— 调用方据此落到 localStorage 只存查询串，
 * 并明示「登录后才能在收录时通知你」。
 */
export interface WantedSearchItem {
  id: string
  identity: string
  query: string
  correctedQuery: string | null
  status: 'open' | 'notified'
  notifiedSiteId: string | null
  notifiedAt: number | null
  createdAt: number
}

async function bffJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    cache: 'no-store',
  })
  if (res.status === 401) throw hubError(401, '未登录')
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw hubError(res.status, (data as { error?: string }).error || '请求失败')
  return data
}

/**
 * 保存一条“想找的站”诉求：可选带上纠错后的查询词。
 * @param query 原始查询词
 * @param correctedQuery 纠错后的查询词
 * @returns 保存的诉求条目与是否重复
 */
export async function saveWanted(query: string, correctedQuery?: string | null): Promise<{ item: WantedSearchItem; duplicate?: boolean }> {
  return bffJson<{ item: WantedSearchItem; duplicate?: boolean }>('/api/me/wanted', {
    method: 'POST',
    body: JSON.stringify({ query, ...(correctedQuery ? { correctedQuery } : {}) }),
  })
}

/**
 * 拉取“我想要的站”诉求列表。
 * @returns 诉求条目列表
 */
export async function listWanted(): Promise<WantedSearchItem[]> {
  const data = await bffJson<{ items: WantedSearchItem[] }>('/api/me/wanted')
  return data.items ?? []
}

/**
 * 删除一条“想找的站”诉求。
 * @param id 诉求 id
 * @returns 是否删掉
 */
export async function deleteWanted(id: string): Promise<boolean> {
  const data = await bffJson<{ ok: boolean; removed: boolean }>(`/api/me/wanted/${encodeURIComponent(id)}`, { method: 'DELETE' })
  return data.removed
}

/**
 * 新建收藏的落点二（搜索容错纠错 · 出口二）：POST /api/me/custom-sites
 *（登录态，BFF 会话派生身份）。title ≤80、url 必须 http(s)，与服务端
 * custom-sites 校验同口径；失败时把服务端 message 透出。
 */
export interface CustomSiteItem {
  id: string
  userId: string
  title: string
  url: string
  note: string | null
  sortOrder: number
  createdAt: number
  updatedAt: number
}

/**
 * 创建自定义站点：标题与链接必填，可带备注。
 * @param input 标题、链接与可选备注
 * @returns 新建的自定义站点
 */
export async function createCustomSite(input: { title: string; url: string; note?: string | null }): Promise<CustomSiteItem> {
  const data = await bffJson<{ item: CustomSiteItem }>('/api/me/custom-sites', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.item
}

/** 收藏管理：移动到文件夹 / 改备注（folderId=null 表示移出文件夹） */
export async function updateFavoriteMeta(
  identity: string,
  siteId: string,
  patch: { folderId?: string | null; note?: string | null; tags?: string[] | null },
  onDegraded?: DegradedHandler,
): Promise<boolean> {
  return degrade(
    false,
    async () => {
      await sendJson(
        '/api/favorites/' + encodeURIComponent(siteId),
        'PATCH',
        patch,
        undefined,
        anonHeaders(identity),
      )
      return true
    },
    onDegraded,
  )
}

/** 清空云端收藏 */
export async function clearCloudFavorites(identity: string, onDegraded?: DegradedHandler): Promise<boolean> {
  return degrade(
    false,
    async () => {
      await sendJson('/api/favorites', 'DELETE', undefined, undefined, anonHeaders(identity))
      return true
    },
    onDegraded,
  )
}

/**
 * 新建收藏文件夹：失败返回 null 并触发降级回调。
 * @param identity 匿名身份
 * @param name 文件夹名
 * @param onDegraded 降级回调
 * @returns 新文件夹或 null
 */
export async function createFavoriteFolder(identity: string, name: string, onDegraded?: DegradedHandler): Promise<HubFavoriteFolder | null> {
  return degrade<HubFavoriteFolder | null>(null, () =>
    sendJson<HubFavoriteFolder>(
      '/api/favorites/folders',
      'POST',
      { name },
      undefined,
      anonHeaders(identity),
    ), onDegraded)
}

/**
 * 更新收藏文件夹：改名或改排序，成功返回 true，失败返回 false。
 * @param identity 匿名身份
 * @param folderId 文件夹 id
 * @param patch 名称/排序补丁
 * @param onDegraded 降级回调
 * @returns 是否更新成功
 */
export async function updateFavoriteFolder(
  identity: string,
  folderId: string,
  patch: { name?: string; sort?: number },
  onDegraded?: DegradedHandler,
): Promise<boolean> {
  return degrade(
    false,
    async () => {
      await sendJson(
        '/api/favorites/folders/' + encodeURIComponent(folderId),
        'PATCH',
        patch,
        undefined,
        anonHeaders(identity),
      )
      return true
    },
    onDegraded,
  )
}

/**
 * 删除收藏文件夹：成功返回 true，失败返回 false 并触发降级回调。
 * @param identity 匿名身份
 * @param folderId 文件夹 id
 * @param onDegraded 降级回调
 * @returns 是否删除成功
 */
export async function deleteFavoriteFolder(identity: string, folderId: string, onDegraded?: DegradedHandler): Promise<boolean> {
  return degrade(
    false,
    async () => {
      await sendJson(
        '/api/favorites/folders/' + encodeURIComponent(folderId),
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

/* ------------------------------ 收藏回收站 ------------------------------ */

/**
 * 云端回收站（favorites.deleted_at 墓碑）客户端。
 *
 * 与收藏同步同路：走 BFF `/api/me/favorites/trash*`（会话派生身份），
 * 匿名用户只有本地回收站（lib/favorites-trash），不调这里。
 * 恢复类调用不用 degrade 兜底：调用方要区分「原站点已不存在」
 * （404，可据实标注）与「网络失败」（可重试），吞成 null 会把两种
 * 失败说成同一种。
 */
export interface HubFavoriteTrashItem {
  siteId: string
  folderId: string | null
  note: string | null
  tags: string[] | null
  createdAt: number
  updatedAt: number
  deletedAt: number | null
  site: HubSite | null
  folderName: string | null
}

export interface HubFavoriteTrashList {
  items: HubFavoriteTrashItem[]
  total: number
}

/** 读云端回收站（墓碑列表，deleted_at 倒序，limit 默认 200） */
export async function listFavoriteTrash(
  limit = 200,
  onDegraded?: DegradedHandler,
): Promise<HubFavoriteTrashList | null> {
  return degrade<HubFavoriteTrashList | null>(null, async () => {
    const res = await fetch('/api/me/favorites/trash?limit=' + limit, {
      signal: readSignal(undefined),
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) {
      const detail = await hubServerMessage(res)
      throw hubError(res.status, detail.message, detail.payload)
    }
    const text = await res.text()
    return (text ? JSON.parse(text) : { items: [], total: 0 }) as HubFavoriteTrashList
  }, onDegraded)
}

export type RestoreFavoriteTrashResult =
  | { ok: true; folderLost: boolean }
  | { ok: false; message: string; siteGone: boolean }

/** 复活单条墓碑（= add 复活分支；原站点已硬删时 ok=false + siteGone） */
export async function restoreFavoriteTrash(siteId: string): Promise<RestoreFavoriteTrashResult> {
  try {
    const res = await fetch('/api/me/favorites/trash/' + encodeURIComponent(siteId) + '/restore', {
      method: 'POST',
      signal: readSignal(undefined),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    if (!res.ok) {
      const detail = await hubServerMessage(res)
      const message = detail.message || '恢复失败'
      return { ok: false, message, siteGone: res.status === 404 && message.includes('原站点') }
    }
    const data = (await res.json().catch(() => ({}))) as { folderLost?: boolean }
    return { ok: true, folderLost: data.folderLost === true }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '恢复失败', siteGone: false }
  }
}

export interface RestoreFavoriteTrashBatchResult {
  restored: string[]
  failed: Array<{ siteId: string; error: string }>
}

/** 批量复活：逐条独立生效，返回成功数与失败清单；传输失败返回 null */
export async function restoreFavoriteTrashBatch(
  siteIds: string[],
  onDegraded?: DegradedHandler,
): Promise<RestoreFavoriteTrashBatchResult | null> {
  return degrade<RestoreFavoriteTrashBatchResult | null>(null, async () => {
    const res = await fetch('/api/me/favorites/trash/restore-batch', {
      method: 'POST',
      signal: readSignal(undefined),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteIds }),
    })
    if (!res.ok) {
      const detail = await hubServerMessage(res)
      throw hubError(res.status, detail.message, detail.payload)
    }
    const text = await res.text()
    return (text ? JSON.parse(text) : { restored: [], failed: [] }) as RestoreFavoriteTrashBatchResult
  }, onDegraded)
}

/** 物理删除单条墓碑（"彻底删除"，无快照可回，调用方必须二次确认） */
export async function purgeFavoriteTrash(siteId: string, onDegraded?: DegradedHandler): Promise<boolean> {
  return degrade(
    false,
    async () => {
      const res = await fetch('/api/me/favorites/trash/' + encodeURIComponent(siteId), {
        method: 'DELETE',
        signal: readSignal(undefined),
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) {
        const detail = await hubServerMessage(res)
        throw hubError(res.status, detail.message, detail.payload)
      }
      return true
    },
    onDegraded,
  )
}

/** 物理清空回收站（body 必须带 confirm: true；失败返回 null） */
export async function clearFavoriteTrash(
  onDegraded?: DegradedHandler,
): Promise<{ purged: number } | null> {
  return degrade<{ purged: number } | null>(null, async () => {
    const res = await fetch('/api/me/favorites/trash', {
      method: 'DELETE',
      signal: readSignal(undefined),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    })
    if (!res.ok) {
      const detail = await hubServerMessage(res)
      throw hubError(res.status, detail.message, detail.payload)
    }
    const text = await res.text()
    return (text ? JSON.parse(text) : { purged: 0 }) as { purged: number }
  }, onDegraded)
}
