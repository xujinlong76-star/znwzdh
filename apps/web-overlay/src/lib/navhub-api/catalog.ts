/**
 * NavHub 中枢 API 客户端子模块：标签 / 类目 / 榜单 / 站点详情与标签相似。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import { isNotFound } from '../degrade'
import type { DegradedHandler } from '../degrade'
import type { CategoryCountsResponse, CategoryListResponse, RankNewResponse, RankTrendingResponse, TagListResponse } from '../rest-contracts.generated'
import { degrade, getJson, notifyDegraded } from './core'
import type { ContractSite, HubSite, HubTag } from './types'

/* ------------------------------ 标签 ------------------------------ */

export interface RelatedTag {
  id: string
  name: string
  slug: string
  group: string
  color: string | null
  /** 共现存活站点数；越大越相关 */
  sharedSites: number
}

export interface RelatedTagsResponse {
  ok: boolean
  tagSlug: string
  related: RelatedTag[]
}

/**
 * 标签共现相关标签（标签页侧的浏览死胡同修复）。
 *
 * 与 fetchTags 同走 BASE='/api/hub'（hubUrl 会把 /api 前缀规范化），
 * 浏览器经过 /api/hub 代理打到中枢的 /api/tags/:id/related。
 */
export async function fetchRelatedTags(
  ref: string,
  onDegraded?: DegradedHandler,
): Promise<RelatedTag[]> {
  const path = '/api/tags/' + encodeURIComponent(ref) + '/related';
  return degrade([], () => getJson<RelatedTagsResponse>(path).then((r) => r.related ?? []), onDegraded);
}

/**
 * 拉取标签列表（全量瘦身视图）：标签云展开长尾档/降级重试时按需取。
 * 此前带 limit=100，降级重试只能拿回前 100 条冒充全量；view=cloud 只回
 * name/slug/count，全量 2,646 条也只有全字段视图的约 1/3 字节。
 * @param onDegraded 降级回调
 * @returns 标签列表
 */
export async function fetchTags(onDegraded?: DegradedHandler): Promise<HubTag[]> {
  // 读契约类型（而不是手写的 HubTag）：中枢若改名 name/slug/count，
  // 这里的返回值就无法赋给 HubTag[]，编译期直接红。
  return degrade([], async () => {
    const data = await getJson<TagListResponse>('/api/tags?minCount=1&view=cloud')
    // 与 fetchCategories 同口径：非数组是中枢故障，不能让 TagCloud 的
    // filter/reduce/map 在渲染期抛错。
    if (!Array.isArray(data)) throw new Error('标签响应格式异常')
    return data
  }, onDegraded)
}

/* ------------------------------ 类目 ------------------------------ */

/**
 * 类目行的客户端视图。
 *
 * 与 `lib/server/categories.ts` 的 `HubCategory` 是同一份中枢数据的两个形状，
 * 这里刻意只留展示需要的字段：服务端模块 import 了只有 node 能用的 `hubGet`，
 * 客户端组件把它拖进浏览器包会直接构建失败。
 */
export interface HubCategoryLite {
  id: string
  title: string
  titleEn?: string | null
  slug?: string | null
  parentId?: string | null
  icon?: string | null
  enabled?: boolean
  sort?: number
}

/**
 * 全量类目树（公开）。
 *
 * 返回 `null` 表示中枢取数失败——调用方必须把它和「类目表真的为空」分开，
 * 否则故障会被渲染成「暂无分类」（同类缺陷见文件顶部的 `degrade` 注释）。
 */
export async function fetchCategories(onDegraded?: DegradedHandler): Promise<HubCategoryLite[] | null> {
  return degrade(
    null,
    async () => {
      // 契约类型 -> 展示类型的赋值本身就是门禁：中枢改了 title/parentId 的形状，
      // 这行会编译失败，而不是让类目树在运行时静默变成「暂无分类」。
      const data: CategoryListResponse = await getJson<CategoryListResponse>('/api/categories')
      // 非数组（中枢异常时可能返回错误对象）按故障处理，不能让 .filter 抛给 UI
      if (!Array.isArray(data)) throw new Error('类目响应格式异常')
      return data
    },
    onDegraded,
  )
}

/**
 * 类目 → 存活站点数（`categoryId` 为类目 **id**，不是 slug）。
 *
 * 口径是单个类目自身：站点只挂叶子，一级根恒为 0。
 * 返回 `null` 同样表示取数失败（此时调用方不该把全部类目当 0 站）。
 */
export async function fetchCategoryCounts(onDegraded?: DegradedHandler): Promise<Map<string, number> | null> {
  return degrade(
    null,
    async () => {
      const res = await getJson<CategoryCountsResponse>('/api/categories/counts')
      if (!res || !Array.isArray(res.counts)) throw new Error('类目计数响应格式异常')
      const map = new Map<string, number>()
      for (const row of res.counts) {
        const id = typeof row?.categoryId === 'string' ? row.categoryId.trim() : ''
        if (id) map.set(id, Number(row?.sites) || 0)
      }
      return map
    },
    onDegraded,
  )
}

/* ------------------------------ 榜单 ------------------------------ */

export async function fetchTrending(limit = 20, onDegraded?: DegradedHandler): Promise<HubSite[]> {
  return degrade(
    [],
    async () => {
      // 响应形状由契约生成物定型：中枢给榜单换壳（比如把 hits 改名）会在编译期红
      const data = await getJson<RankTrendingResponse>('/api/rank/trending?limit=' + limit)
      return data.hits.map((h) => h.site).filter(Boolean)
    },
    onDegraded,
  )
}

/** 热度榜 + 上次重算时刻。返回形状与 fetchTrending 的 HubSite[] 不同，调用方按需取用。 */
export interface TrendingMeta {
  sites: HubSite[]
  /** 上次热度重算时刻（epoch 毫秒）；无事件行时 null，不编造 */
  recomputedAt: number | null
}

/**
 * 拉取热门站点元数据：取 rank/trending 的前 limit 个站点与重算时间；失败返回空列表。
 * @param limit 条数，默认 20
 * @param onDegraded 降级回调
 * @returns 热门站点与重算时间
 */
export async function fetchTrendingMeta(limit = 20, onDegraded?: DegradedHandler): Promise<TrendingMeta> {
  return degrade(
    { sites: [], recomputedAt: null },
    async () => {
      const data = await getJson<RankTrendingResponse>('/api/rank/trending?limit=' + limit)
      return {
        sites: data.hits.map((h) => h.site).filter(Boolean),
        recomputedAt: data.recomputedAt ?? null,
      }
    },
    onDegraded,
  )
}

/**
 * 拉取最新上架站点：取 rank/new 的前 limit 个站点；失败返回空列表。
 * @param limit 条数，默认 20
 * @param onDegraded 降级回调
 * @returns 最新站点列表
 */
export async function fetchNewSites(limit = 20, onDegraded?: DegradedHandler): Promise<HubSite[]> {
  return degrade(
    [],
    async () => {
      const data = await getJson<RankNewResponse>('/api/rank/new?limit=' + limit)
      return data.hits.map((h) => h.site).filter(Boolean)
    },
    onDegraded,
  )
}

/** 双曲平替推理的单条命中 */
export interface HubHyperbolicHit {
  site: HubSite
  /** 洛伦兹双曲面上的测地距离（越大越不像平替） */
  geodesicDistance: number
  /** 同层级平替得分 */
  alternativeScore: number
  sameCategory: boolean
}

export interface HubHyperbolicPayload {
  hits: HubHyperbolicHit[]
  /**
   * 口径声明，不是装饰：
   *   `lorentz-hyperboloid` = 真实 BGE 向量投到双曲球后算的测地距离
   *   `lorentz-heuristic`   = 没有向量，按同分类 + 标签 Jaccard 构造投影坐标（估算）
   *   `none` / `missing_site` = 端点内部异常 / 站点已不存在
   * 把启发式估算得分显示成语义结论，等于把未知当已知，所以调用方必须原样呈现。
   */
  manifold: string
  semanticAvailable: boolean
}

/**
 * 双曲空间平替推理（`/api/rank/alternatives/:siteId`）。
 * 返回 `null` 表示中枢不可用（与「算得出但一个候选都没有」区分开）。
 */
export async function fetchHyperbolicAlternatives(
  siteId: string,
  limit = 6,
  onDegraded?: DegradedHandler,
): Promise<HubHyperbolicPayload | null> {
  try {
    const data = await getJson<HubHyperbolicPayload>(
      '/api/rank/alternatives/' + encodeURIComponent(siteId) + '?limit=' + limit,
    )
    if (!data || !Array.isArray(data.hits)) throw new Error('双曲平替响应格式异常')
    return {
      hits: data.hits,
      manifold: typeof data.manifold === 'string' ? data.manifold : 'none',
      semanticAvailable: data.semanticAvailable === true,
    }
  } catch (error) {
    if (isNotFound(error)) return { hits: [], manifold: 'missing_site', semanticAvailable: false }
    notifyDegraded(onDegraded, error)
    return null
  }
}

/**
 * 单个站点详情（找不到时返回 null）。
 *
 * 404 是**正常业务结果**（站点确实被清理了），不触发 onDegraded ——
 * 页面据此显示「站点不存在」；而 5xx / 网络失败会触发回调，
 * 页面必须改口说「中枢不可用」，绝不能说「站点不存在」。
 */
export async function fetchSite(idOrUrl: string, onDegraded?: DegradedHandler, signal?: AbortSignal): Promise<HubSite | null> {
  try {
    // id 或 URL 都走 /api/sites/:id —— URL 必须先 encodeURIComponent，
    // 否则斜杠会被切成多段导致 404（实测：编码后 200，不编码 404）。
    // 形状取自生成契约「GET /api/sites/{id}」，与列表共用同一份 SitePayload。
    return await getJson<ContractSite>('/api/sites/' + encodeURIComponent(idOrUrl), signal)
  } catch (error) {
    // 调用方主动取消（切页/卸载）静默回 null，不触发降级提示
    if (!signal?.aborted && !isNotFound(error)) notifyDegraded(onDegraded, error)
    return null
  }
}

/** 相似站点（语义不可用时返回空数组） */
export async function fetchSimilar(siteId: string, limit = 6, onDegraded?: DegradedHandler, signal?: AbortSignal): Promise<HubSite[]> {
  return degrade(
    [],
    async () => {
      const data = await getJson<{ hits: Array<{ site: HubSite }> }>(
        '/api/rank/similar/' + encodeURIComponent(siteId) + '?limit=' + limit,
        signal,
      )
      return data.hits.map((h) => h.site).filter(Boolean)
    },
    onDegraded,
    signal,
  )
}

/**
 * 共享标签相似站点（Batch 4 第 3 项：对照候选复用服务端 GET /api/sites/:id/similar，
 * 不用 KNN 版 fetchSimilar）。服务端与详情页相关区（relatedScope='similar'）同源
 * （listSimilarSitesByTags：共享标签数倒序），返回 Site 数组。
 */
export async function fetchSimilarByTags(
  siteId: string,
  limit = 6,
  onDegraded?: DegradedHandler,
  signal?: AbortSignal,
): Promise<HubSite[]> {
  return degrade(
    [],
    async () => {
      const sites = await getJson<HubSite[]>(
        '/api/sites/' + encodeURIComponent(siteId) + '/similar?limit=' + limit,
        signal,
      )
      return Array.isArray(sites) ? sites.filter((s) => s && s.id !== siteId) : []
    },
    onDegraded,
    signal,
  )
}
