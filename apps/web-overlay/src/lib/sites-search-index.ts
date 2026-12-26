import type { HubSite } from '@/lib/navhub-api/types'

/**
 * /sites 全量筛选索引（2026-12-26 懒 fetch 方案 A）。
 *
 * 此前全量七字段投影内嵌进 /sites 的 RSC flight（审计量测 262B/站、
 * 1,649 站约 423KB，随收录线性增长），99% 访问不用筛选却每页下发。
 * 改为专用只读端点 GET /api/sites-search-index：服务端复用目录页同一份
 * 60s 缓存全量（loadSitesPage），投影七字段后返回；grid 只在筛选条
 * focus/hover 或首次输入（真筛选意图，卡片区浏览不触发）时懒 fetch，
 * single-flight + 模块级缓存（同会话只拉一次），失败（含端点 502 与
 * payload.failed）进 error 态可重试、绝不缓存成 ready 假 0。
 * 本文件是端点、目录页 initialSites 与 grid 共用的唯一投影与状态机，
 * 防两处投影漂移；纯函数形态是为 node 测试环境（仓库无 jsdom）。
 */

/** 索引端点路径（grid fetch 与路由文件必须同值，测试钉住）。 */
export const SITES_SEARCH_INDEX_URL = '/api/sites-search-index'

/** 搜索载荷只需七字段（filterSitesByQuery 的四个匹配字段 + 卡片渲染的 id/slug/iconKey）。 */
export type SearchableSite = Pick<
  HubSite,
  'id' | 'slug' | 'title' | 'url' | 'description' | 'tags' | 'iconKey'
>

/**
 * 七字段投影：整份 HubSite（relations/actions/health/facets…）绝不进
 * flight 也不进索引 JSON（sites.html 4.6MB 教训的同一批字段）。
 * slug 供 siteDetailPath 构造 slug 化详情链，缺了只能回落 id。
 */
export function projectSearchableSites(all: HubSite[]): SearchableSite[] {
  return all.map((site) => ({
    id: site.id,
    slug: site.slug,
    title: site.title,
    url: site.url,
    description: site.description,
    tags: site.tags,
    iconKey: site.iconKey,
  }))
}

/** 端点返回体：truncated/failed 以端点取数为准，grid 筛选范围文案认它。 */
export interface SitesSearchIndexPayload {
  sites: SearchableSite[]
  total: number
  /** 取到分块上限、后面还有没取到的数据：sites 不是全量 */
  truncated: boolean
  /** 取数失败：sites 可能是空或半截，绝不能说成「共收录 N 个」 */
  failed: boolean
}

/** 索引状态机：idle→loading→ready，error 可重试（失败不缓存成 ready）。 */
export type SitesIndexState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; payload: SitesSearchIndexPayload }
  | { status: 'error' }

export type SitesIndexEvent =
  | { type: 'start' }
  | { type: 'success'; payload: SitesSearchIndexPayload }
  | { type: 'failure' }

/** 是否该发起 fetch：只有 idle/error 可发，loading/ready 重复触发不重发。 */
export function shouldStartSitesIndexFetch(state: SitesIndexState): boolean {
  return state.status === 'idle' || state.status === 'error'
}

export function sitesIndexReducer(
  state: SitesIndexState,
  event: SitesIndexEvent,
): SitesIndexState {
  switch (event.type) {
    case 'start':
      // single-flight：loading/ready 期 focus+输入双触发保持同一状态引用，
      // 调用方据此不产生第二次 fetch。
      return shouldStartSitesIndexFetch(state) ? { status: 'loading' } : state
    case 'success':
      // failed payload 绝不进 ready（2026-12-26 复核打回项 1）：取数失败
      // 时 sites 为空/半截，进 ready 会显示「找到 0 个」假结果且
      // shouldStart 恒 false 永不重试。走 error 态给重试 + /search 出口。
      return event.payload.failed
        ? { status: 'error' }
        : { status: 'ready', payload: event.payload }
    case 'failure':
      return { status: 'error' }
  }
}

/**
 * 能否断言「未匹配到」：必须索引 ready、用户真输了词、匹配数为 0，
 * 且被筛集合真的有站。loading/idle/error 期绝不判定——索引未到时
 * searchableSites 为空数组，只看 length 会把「还没加载」说成「没匹配上」；
 * ready 但集合为空（目录真空/取数半截）也不把「没站」说成「没匹配上」。
 */
export function canShowSitesNoMatch(
  state: SitesIndexState,
  isFiltering: boolean,
  matchCount: number,
): boolean {
  return (
    state.status === 'ready' &&
    isFiltering &&
    matchCount === 0 &&
    state.payload.sites.length > 0
  )
}

/**
 * 端点返回体形状校验：坏数据回 null（grid 走 error 可重试），
 * 不把形状不对的响应当索引渲染成「全站 0 个」。
 */
export function parseSitesSearchIndexPayload(
  value: unknown,
): SitesSearchIndexPayload | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (!Array.isArray(v.sites)) return null
  if (typeof v.total !== 'number' || !Number.isFinite(v.total)) return null
  if (typeof v.truncated !== 'boolean' || typeof v.failed !== 'boolean') return null
  for (const site of v.sites) {
    if (typeof site !== 'object' || site === null) return null
    const s = site as Record<string, unknown>
    if (typeof s.id !== 'string' || typeof s.title !== 'string' || typeof s.url !== 'string') {
      return null
    }
    if (s.slug !== undefined && s.slug !== null && typeof s.slug !== 'string') return null
    if (
      s.description !== undefined &&
      s.description !== null &&
      typeof s.description !== 'string'
    ) {
      return null
    }
    if (s.iconKey !== undefined && s.iconKey !== null && typeof s.iconKey !== 'string') {
      return null
    }
    if (
      s.tags !== undefined &&
      (!Array.isArray(s.tags) || s.tags.some((t) => typeof t !== 'string'))
    ) {
      return null
    }
  }
  return value as SitesSearchIndexPayload
}

/** fetch 的最小结构类型：grid 传全局 fetch，测试传假实现（无 jsdom）。 */
export type SitesIndexFetch = (input: string) => Promise<{
  ok: boolean
  status: number
  json: () => Promise<unknown>
}>

/**
 * grid 消费端点的一次取数：HTTP 非 2xx（端点失败回 502）、payload 形状
 * 不对、payload.failed 三者一律抛错走 error 态（重试 + /search 出口），
 * 绝不把失败当 ready 渲染成「找到 0 个」假结果（复核打回项 1）。
 */
export async function fetchSitesSearchIndex(
  fetchImpl: SitesIndexFetch = fetch,
): Promise<SitesSearchIndexPayload> {
  const res = await fetchImpl(SITES_SEARCH_INDEX_URL)
  if (!res.ok) throw new Error(`sites-search-index ${res.status}`)
  const payload = parseSitesSearchIndexPayload(await res.json())
  if (!payload) throw new Error('sites-search-index payload shape')
  if (payload.failed) throw new Error('sites-search-index payload failed')
  return payload
}

/**
 * 模块级缓存（移植 #1680 优点）：同会话只拉一次全量索引，翻页/组件
 * 重挂载直接命中缓存 ready，不再靠 HTTP max-age 兜底重拉。只缓存成功
 * payload；失败清 in-flight，下一次触发重新取数（失败不缓存）。
 */
let cachedIndexPayload: SitesSearchIndexPayload | null = null
let inFlightIndexPromise: Promise<SitesSearchIndexPayload> | null = null

/** 已缓存的成功 payload（grid 首帧初始化 ready 用），无则 null。 */
export function getCachedSitesSearchIndex(): SitesSearchIndexPayload | null {
  return cachedIndexPayload
}

export function loadSitesSearchIndex(
  fetchImpl: SitesIndexFetch = fetch,
): Promise<SitesSearchIndexPayload> {
  if (cachedIndexPayload) return Promise.resolve(cachedIndexPayload)
  if (inFlightIndexPromise) return inFlightIndexPromise
  inFlightIndexPromise = fetchSitesSearchIndex(fetchImpl)
    .then((payload) => {
      cachedIndexPayload = payload
      return payload
    })
    .finally(() => {
      inFlightIndexPromise = null
    })
  return inFlightIndexPromise
}

/** 仅测试用：清模块缓存与 in-flight，隔离用例间状态。 */
export function resetSitesSearchIndexCacheForTests(): void {
  cachedIndexPayload = null
  inFlightIndexPromise = null
}

/**
 * 弱 ETag（移植 #1680）：FNV-1a 32 位哈希 payload JSON。索引内容不变
 * 时 If-None-Match 命中回 304，省全量 JSON 重传；内容变（站数/字段）
 * 哈希必变（碰撞概率对缓存校验可接受，弱校验语义）。
 */
export function sitesSearchIndexEtag(payload: SitesSearchIndexPayload): string {
  const text = JSON.stringify(payload)
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `W/"${(hash >>> 0).toString(16)}-${text.length}"`
}

/** If-None-Match 弱比较：剥 W/ 前缀逐项比，`*` 视为命中。 */
export function sitesIndexEtagMatches(
  ifNoneMatch: string | null,
  etag: string,
): boolean {
  if (!ifNoneMatch) return false
  const bare = etag.replace(/^W\//, '')
  return ifNoneMatch
    .split(',')
    .map((part) => part.trim().replace(/^W\//, ''))
    .some((part) => part === '*' || part === bare)
}
