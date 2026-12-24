/**
 * NavHub 中枢 API 客户端子模块：精选专题 / 实体关系与知识图谱。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import { isNotFound } from '../degrade'
import type { DegradedHandler } from '../degrade'
import type { CollectionDetailResponse, CollectionListResponse, CollectionPayload } from '../rest-contracts.generated'
import { degrade, getJson, notifyDegraded } from './core'
import type { HubSite, HubSiteRelationsPayload } from './types'

/* ------------------------------ 精选专题 ------------------------------ */

/** 精选专题：形状来自 /api/collections 的契约生成物（coverUrl 之类的手抄字段不再保留） */
export type HubCollection = CollectionPayload

/**
 * 拉取合集列表：失败返回空列表并触发降级回调。
 * @param onDegraded 降级回调
 * @returns 合集列表响应
 */
export async function fetchCollections(onDegraded?: DegradedHandler): Promise<CollectionListResponse> {
  return degrade([], () => getJson<CollectionListResponse>('/api/collections'), onDegraded)
}

/** 专题详情：404 = 专题确实不存在（不触发降级回调）；5xx / 网络失败触发 */
export type HubCollectionDetailSite = CollectionDetailResponse['sites'][number]

/** 专题详情：404 = 专题确实不存在（不触发降级回调）；5xx / 网络失败触发 */
export async function fetchCollectionDetail(
  slug: string,
  onDegraded?: DegradedHandler,
): Promise<CollectionDetailResponse | null> {
  try {
    return await getJson<CollectionDetailResponse>('/api/collections/' + encodeURIComponent(slug))
  } catch (error) {
    if (!isNotFound(error)) notifyDegraded(onDegraded, error)
    return null
  }
}

/** 站点所属精选专题列表 */
export async function fetchSiteCollections(
  siteId: string,
  onDegraded?: DegradedHandler,
  signal?: AbortSignal,
): Promise<Array<HubCollection & { collectionNote: string | null }>> {
  return degrade([], () => getJson<Array<HubCollection & { collectionNote: string | null }>>('/api/sites/' + encodeURIComponent(siteId) + '/collections', signal), onDegraded, signal)
}

/* ------------------------------ 实体关系与知识图谱 ------------------------------ */

export async function fetchSiteRelations(siteId: string, onDegraded?: DegradedHandler, signal?: AbortSignal): Promise<HubSiteRelationsPayload | null> {
  return degrade<HubSiteRelationsPayload | null>(
    null,
    () => getJson<HubSiteRelationsPayload>('/api/sites/' + encodeURIComponent(siteId) + '/relations', signal),
    onDegraded,
    signal,
  )
}

/** 单次健康巡检点（详情页健康趋势 sparkline 用） */
export interface HealthCheckPoint {
  ok: boolean
  checkedAt: number
}

/**
 * 站点健康历史：最近 N 次巡检（时间正序，旧→新）。
 * 此前详情页只有「最近一次巡检」的即时徽标，用户无法判断偶发抖动还是长期不稳。
 */
export async function fetchSiteHealthHistory(siteId: string, limit = 30, onDegraded?: DegradedHandler, signal?: AbortSignal): Promise<HealthCheckPoint[]> {
  return degrade<HealthCheckPoint[]>(
    [],
    async () => {
      const data = await getJson<{ checks: HealthCheckPoint[] }>(
        '/api/sites/' + encodeURIComponent(siteId) + '/health-history?limit=' + limit,
        signal,
      )
      return data.checks ?? []
    },
    onDegraded,
    signal,
  )
}

/**
 * 站点平替（死链时的替代推荐回退）。
 *
 * 详情页已有来自 site_relations 的「对标平替」；但关系表只覆盖人工/AI 标注过的站点，
 * 死链站点常常没有 relations。此时回退到 /api/rank/alternatives（双曲测地线评分），
 * 让用户至少看到可用的替代，而不是一个死链孤页。
 */
export async function fetchSiteAlternatives(siteId: string, limit = 6, onDegraded?: DegradedHandler, signal?: AbortSignal): Promise<HubSite[]> {
  return degrade<HubSite[]>(
    [],
    async () => {
      const data = await getJson<{ hits: Array<{ site: HubSite }> }>(
        '/api/rank/alternatives/' + encodeURIComponent(siteId) + '?limit=' + limit,
        signal,
      )
      return data.hits.map((h) => h.site).filter(Boolean)
    },
    onDegraded,
    signal,
  )
}
