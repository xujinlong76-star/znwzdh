/**
 * NavHub 中枢 API 客户端（浏览器侧）。
 *
 * 与首页的 StorageAdapter 读路径分工：
 *   - 首页导航数据（navigation.json）仍走服务端 getFileContent（SSR，零延迟）
 *   - 搜索 / 收藏 / 标签 / 榜单 / 事件走这里的 REST 客户端（CSR，按需加载）
 *
 * 走**同源相对路径** /api/hub/*：由 next.config.js 的 rewrite 代理到中枢，
 * 因此没有 CORS 问题，也兼容 docker 内部主机名（api:8787 浏览器解析不了）。
 * 本地开发时需要 Web(3000) 与中枢(8787) 同时运行。
 *
 * 降级原则（与中枢一致）：任何网络失败都返回可用的空结果并标记 degraded，
 * 绝不把异常抛给 UI——导航站的首屏体验不能依赖中枢可用性。
 */

import { isNotFound, type DegradedHandler } from './degrade'
import { getIdentity } from './identity'
import { enqueueClickReport, readClickOutbox, removeClickReports, type ClickOutboxEntry } from './offline-recent'
import { readLocalUserSettings } from './user-settings'
import type { HubWatchEntry, WatchCadence } from './watchlist'
import type { EncryptedVaultEnvelope } from './vault'
import type { PluginDiffResult, PluginManifest, PluginKind } from './plugins/plugin-manifest'
// 响应形状来自中枢契约的生成物（scripts/generate-rest-contract-types.mjs）：
// 手抄一份接口曾经是最大的漂移面——中枢改了字段，前端照旧编译通过、运行时 undefined。
// 这里只 import 类型，生成文件是自包含的，不会把 @navhub/core 拖进浏览器包。
import type {
  CategoryCountsResponse,
  CategoryListResponse,
  CollectionDetailResponse,
  CollectionListResponse,
  CollectionPayload,
  FavoritesListResponse,
  InstalledPluginsResponse,
  PluginInstallResponse,
  PluginStarResponse,
  PluginTapsResponse,
  PluginUninstallResponse,
  PublicPluginTapsResponse,
  RankNewResponse,
  RankTrendingResponse,
  SearchHistoryPageResponse,
  SearchResponse,
  SitePayload,
  TagListResponse,
} from './rest-contracts.generated'

const BASE = '/api/hub'

/**
 * 读请求超时：中枢「TCP 连上但不回包」时，没有超时的 fetch 会永远挂起，
 * 按钮一直转圈，用户既看不到错误也没有重试入口。30s 与 Next 代理侧默认超时
 * 对齐；写请求（尤其是 AI 生成）可能合法地跑更久，因此只约束 GET。
 */
const READ_TIMEOUT_MS = 30_000

/**
 * 归一化路径。
 *
 * BUG 教训（浏览器实测抓到的）：getJson 已拼接 BASE='/api/hub'，而调用方
 * 传入的路径又以 '/api' 开头，产生 '/api/hub/api/search' 这类双重前缀，
 * 中枢返回 404 —— 搜索结果/标签/榜单/详情页数据全部静默变空。
 * 这里统一兼容三种写法：'/api/search'、'/search'、'/api/hub/search'。
 */
function hubUrl(path: string): string {
  const normalized = path.replace(/^\/api(\/hub)?(?=\/)/, '')
  return BASE + normalized
}

/** 供测试与调试使用：暴露归一化规则 */
export { hubUrl }

export interface HubSiteRelation {
  id: string
  sourceSiteId: string
  targetSiteId?: string | null
  targetTitle: string
  targetUrl: string
  relationType: 'alternative' | 'complementary' | 'ecosystem' | 'part_of' | 'upstream' | 'mirror' | 'related'
  isFreeOrOpenSource?: boolean
  note?: string | null
  confidence?: number
  bidirectional?: boolean
  site?: HubSite | null
  sourceSite?: HubSite | null
}

interface HubSiteRelationsPayload {
  siteId: string
  siteTitle: string
  outgoing: HubSiteRelation[]
  incoming: HubSiteRelation[]
  all: HubSiteRelation[]
  total: number
}

/**
 * 站点在契约里的形状。
 * 生成物里 SitePayload 是独立组件（列表/搜索/榜单/详情共用同一份 schema），
 * 直接引用它，不再借道某个具体响应的内联展开。
 */
type ContractSite = SitePayload

/**
 * UI 展示形态。
 *
 * 字段类型不手抄：核心字段逐个从契约生成物取（`ContractSite['x']`），契约改名、
 * 改类型或放宽可空性，这里会直接编译失败——而手抄接口只会静默漂移成运行时
 * undefined。展示层**额外**的字段（relations/actions/liveMetrics）由 UI 自己
 * 补齐，服务端默认不返回，所以单独列出。
 */
export interface HubSite {
  id: ContractSite['id']
  url: ContractSite['url']
  title: ContractSite['title']
  titleEn?: ContractSite['titleEn']
  // 契约里 description/iconKey 是可选可空的：本地快照与老版本中枢都真的不带，
  // UI 必须按「可能缺失」渲染，所以这里跟随契约而不是声称恒有值。
  description?: ContractSite['description']
  descriptionEn?: ContractSite['descriptionEn']
  iconKey?: ContractSite['iconKey']
  screenshotKey?: ContractSite['screenshotKey']
  sort?: ContractSite['sort']
  tags: ContractSite['tags']
  categoryId: ContractSite['categoryId']
  status: ContractSite['status']
  visitCount?: ContractSite['visitCount']
  trendScore?: ContractSite['trendScore']
  health?: ContractSite['health']
  source?: ContractSite['source']
  facets?: ContractSite['facets']
  relations?: HubSiteRelation[]
  actions?: Array<{ id: string; label: string; urlTemplate: string; placeholder?: string; icon?: string }>
  liveMetrics?: { githubStars?: number; latestVersion?: string; openSource?: boolean; license?: string; latencyMs?: number }
  createdAt?: ContractSite['createdAt']
  updatedAt?: ContractSite['updatedAt']
}

export interface HubSearchHit {
  siteId: string
  score: number
  contributions: Record<string, { rank: number; value: number }>
  site: HubSite | null
}

/**
 * 检索响应（前端视图）。
 *
 * 标量字段直接继承中枢契约（Pick 出来的形状与 /api/openapi.json 同源），
 * 只把命中形态换成本地的 HubSearchHit：契约里 hit.site 是完整的 SitePayload，
 * 而 UI 用的是更宽的展示形态 HubSite（多了 relations/actions/liveMetrics，
 * health 允许整块缺席）。这层差异是展示需要，不是契约漂移——
 * 契约一旦改名/改类型，Pick 这里的字段会立刻编译失败。
 *
 * 分页语义：offset = 本次分页偏移（0 = 第一页）；hasMore = 召回池内还有余量
 * （不是全库总数），据它渲染「加载更多」。fallback 只在零结果放宽时出现。
 */
export interface HubSearchResult
  extends Pick<
    SearchResponse,
    | 'channelsUsed'
    | 'semanticAvailable'
    | 'tookMs'
    | 'offset'
    | 'hasMore'
    | 'fallback'
    | 'suggestions'
    | 'popular'
    | 'inferredFacets'
    | 'inferredTag'
    | 'inferredCategory'
    | 'excludedTerms'
    | 'didYouMean'
    | 'correction'
    | 'queryExpansion'
  > {
  hits: HubSearchHit[]
  /** A3：零结果放宽时被丢弃的分面条件（中枢 SearchResult.relaxedFacets 透传），前端据此点名提示 */
  relaxedFacets?: Record<string, string[]>
  /** 客户端标记：true 表示请求失败走了降级 */
  degraded?: boolean
  /** 知识图谱对标方案与实体关联命中（如搜 "figma" 命中其开源平替 "Penpot"） */
  relationHits?: HubSiteRelation[]
  /** 搜索结果中前序命中站点聚合出的高频相关标签 */
  relatedTags?: Array<{ name: string; slug: string; count: number }>
}

export interface HubTag {
  id: string
  name: string
  slug: string
  count: number
}

// 取请求超时信号：调用方给了就用它，否则用 AbortSignal.timeout 生成默认超时
function readSignal(signal?: AbortSignal): AbortSignal | undefined {
  if (signal) return signal
  // 老浏览器没有 AbortSignal.timeout 时不强行制造超时（保持旧行为，而不是直接抛错）
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(READ_TIMEOUT_MS)
    : undefined
}

/**
 * 并发去重（single-flight）：同 path 的**并发** GET 共享同一次请求。
 *
 * 背景：`searchSites` / `fetchCategories` 等被多个组件在 mount 时各自拉取，
 * 同一路径在同一瞬间会发多次重复请求（切路由更明显）。
 *
 * 只在「调用方没给自定义 signal、也没给额外头」时去重：
 *   - 给了 signal 说明调用方要能单独中止，共享 promise 会把中止扩散给其他调用方；
 *   - 额外头可能改变结果（键就不只是 path 了）。
 * 去重窗口 = 请求在途期间；settle 即移除，不引入陈旧数据（这不是缓存）。
 */
const inflightGets = new Map<string, Promise<unknown>>()

async function getJson<T>(path: string, signal?: AbortSignal, extraHeaders?: Record<string, string>): Promise<T> {
  // 空对象也属于「无额外头」：anonHeaders(undefined) 返回 {}（truthy），
  // 旧写法 !extraHeaders 会把它当成「有额外头」从而永久关闭在飞去重，
  // 让最高 QPS 的 searchSites 每次都发重复请求（2026-11-27 性能审计 P0-1）。
  const dedupe = !signal && (!extraHeaders || Object.keys(extraHeaders).length === 0)
  if (dedupe) {
    const existing = inflightGets.get(path)
    if (existing) return existing as Promise<T>
  }
  const request = (async (): Promise<T> => {
    const res = await fetch(hubUrl(path), {
      signal: readSignal(signal),
      headers: { Accept: 'application/json', ...authHeaders(), ...(extraHeaders || {}) },
    })
    if (!res.ok) {
      const detail = await hubServerMessage(res)
      throw hubError(res.status, detail.message, detail.payload)
    }
    const text = await res.text()
    return (text.trim() ? JSON.parse(text) : {}) as T
  })()
  if (!dedupe) return request
  inflightGets.set(path, request)
  try {
    return await request
  } finally {
    // 并发下同一 key 只可能有一条；判断是防御性的，避免把后来者登记的 promise 顶掉
    if (inflightGets.get(path) === request) inflightGets.delete(path)
  }
}

/**
 * 状态码 → 可读中文信息。
 *
 * 曾经这里只有 'hub ' + status（如 "hub 502"）——用户看到这串代号完全
 * 无法行动（502 是中枢没起、被防火墙挡了、还是崩了？）。现在的策略：
 *   1. 优先透出服务端的 `message`（人话），没有才回退 `error`（机器码）；
 *   2. 服务端没给消息时，按状态码给出下一步行动指引。
 */
const HUB_STATUS_HINT: Record<number, string> = {
  400: '请求被中枢拒绝（参数或有效期策略不符）',
  401: '未授权：请先在「偏好设置」填入有效的 API Token',
  403: '权限不足：当前 Token 的 scope 不足以执行该操作',
  404: '中枢不存在该接口',
  409: '冲突：同名凭据已存在，或未吊销凭据已达上限',
  413: '请求体过大',
  429: '请求过于频繁，请稍后再试',
  502: '山羊胡中枢不可用（连接失败）：请确认 API 服务已启动（默认 :8787）',
  503: '山羊胡中枢暂时不可用，请稍后再试',
  // 504 由 /api/hub 代理自己发出（等上游到上限主动掐断）：说「慢」而不是说「坏」
  504: '山羊胡中枢响应超时（代理已等到上限主动中断，这次请求确实算得久，可直接重试）',
}

// 构造中枢错误：优先用服务端消息，缺省按状态码给提示，并把响应体挂到 payload 上
function hubError(
  status: number,
  serverMessage?: string,
  payload?: Record<string, unknown>,
): Error & { status: number; payload?: Record<string, unknown> } {
  const msg = serverMessage && serverMessage.trim()
    ? serverMessage.trim()
    : HUB_STATUS_HINT[status] ?? ('山羊胡中枢返回 HTTP ' + status)
  const err = new Error(msg) as Error & { status: number; payload?: Record<string, unknown> }
  err.status = status
  /**
   * 保留响应体原文。
   *
   * 存在的理由：中枢有些错误**刻意只回类别、不回原始报错**——例如备份恢复的
   * 409 带 `reason: "duplicate_key"`（原始报错里可能含重复的 URL，属用户数据）。
   * 旧实现丢掉了 body，于是调用方只能拿到一句笼统文案，那个 reason 等于白设计。
   * 挂在这里不影响既有调用方（多了一个可选属性），也不改变错误消息本身。
   */
  if (payload) err.payload = payload
  return err
}

/**
 * 从错误响应体提取服务端的可读消息**与原始载荷**。
 *
 * 中枢错误体统一为 { ok: false, error: CODE, code: CODE, message: 人话, requestId?,
 * details?, retryable? }，另有若干端点附带结构化字段（如备份恢复 409 的 `reason`）。
 * 提取顺序有意为之：
 *   1. 先看 zod details（旧名单数 detail 仍兼容）——中枢 400 时 error 是机器码，
 *      details 首条才能拼出「参数无效（字段 name）：Required」这种可定位到字段的描述；
 *   2. detail 不存在或不可用时回退 error——409 撞名 / scopes 非法等自定义
 *      校验只带 error（中文可读原因），没有 detail，不受本顺序影响。
 *
 * 返回值同时带 payload：调用方需要结构化字段时不必再读一次 body（body 只能读一次）。
 */
interface HubServerErrorDetail {
  message?: string
  payload?: Record<string, unknown>
}

// 解析中枢错误响应体：优先取 message，再取 detail/error 拼接，解析失败返回空对象
async function hubServerMessage(res: Response): Promise<HubServerErrorDetail> {
  try {
    const text = await res.text()
    if (!text.trim()) return {}
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown; detail?: unknown; details?: unknown; [key: string]: unknown }
    const payload = parsed as Record<string, unknown>
    const issues = parsed.details ?? parsed.detail
    if (Array.isArray(issues) && issues.length > 0) {
      const first = issues[0] as { path?: unknown; message?: unknown }
      const where = Array.isArray(first.path) && first.path.length > 0 ? '（字段 ' + first.path.join('.') + '）' : ''
      if (typeof first.message === 'string') {
        return { message: '参数无效' + where + '：' + first.message, payload }
      }
    }
    /**
     * 优先 `message`（人话）再 `error`（机器码）。
     *
     * 中枢的错误体约定是 `{ ok: false, error: "SOME_CODE", code: "SOME_CODE", message: "中文原因" }`。
     * 只取 `error` 时，用户看到的是 `CONFLICT_RESTORE_RUNNING` 这种字符串——
     * 信息量为零，而且容易被当成系统故障而不是「等一会儿再来」。
     * 老接口里有直接把中文写进 `error` 的，靠下面的回退仍然命中。
     */
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return { message: parsed.message.trim(), payload }
    }
    const detailText = typeof parsed.detail === 'string' ? parsed.detail : typeof parsed.details === 'string' ? parsed.details : ''
    if (detailText.trim()) {
      const errPrefix = typeof parsed.error === 'string' && parsed.error.trim() ? `${parsed.error.trim()}：` : ''
      return { message: `${errPrefix}${detailText.trim()}`, payload }
    }
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return { message: parsed.error, payload }
    }
    return { payload }
  } catch {
    return {}
  }
}

async function sendJson<T>(path: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: unknown, signal?: AbortSignal, extraHeaders?: Record<string, string>): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...authHeaders(), ...(extraHeaders || {}) }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  const res = await fetch(hubUrl(path), {
    method,
    signal,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) {
    const detail = await hubServerMessage(res)
    throw hubError(res.status, detail.message, detail.payload)
  }
  const text = await res.text()
  return (text ? JSON.parse(text) : {}) as T
}

/**
 * 终端用户云端身份 token（多端/多用户场景）。
 *
 * 中枢侧规则（见 apps/api/src/server.ts resolveIdentity）：请求带有效 Bearer
 * 时，收藏/金库/画像/历史强制绑定 "token:<id>" 身份并忽略自报 anonId；
 * 不带时回退匿名行为。token 存 localStorage 只存本机，永不进 URL。
 * 获取方式：管理员 POST /api/tokens 建只读 token，把明文填到「偏好设置」。
 *
 * 安全提示：
 * - localStorage 无过期机制：token 长期有效，泄漏即长期失守；建议服务端定期轮换、
 *   用户登出/换机时调用 setApiToken(null) 清除；隐私模式写失败时静默回退匿名。
 * - 切勿把 token 拼进 URL query（会进浏览器历史/服务端访问日志/Referer）。
 */
const API_TOKEN_KEY = 'navhub_api_token'

// 读保存的 API token：读不到或异常返回 null
export function getApiToken(): string | null {
  try {
    return localStorage.getItem(API_TOKEN_KEY)
  } catch {
    return null
  }
}

// 保存 API token：空值时删键，写失败静默保持匿名
export function setApiToken(token: string | null): void {
  try {
    if (!token || !token.trim()) localStorage.removeItem(API_TOKEN_KEY)
    else localStorage.setItem(API_TOKEN_KEY, token.trim())
  } catch {
    // 隐私模式等不可写存储：静默保持匿名行为
  }
}

// 生成鉴权头：有 token 时带 Bearer，未登录返回空对象
function authHeaders(): Record<string, string> {
  try {
    const t = typeof localStorage === 'undefined' ? null : localStorage.getItem(API_TOKEN_KEY)
    return t && t.trim() ? { Authorization: 'Bearer ' + t.trim() } : {}
  } catch {
    return {}
  }
}

/**
 * 匿名身份传递：只走 `X-Navhub-Anon-Id` header。
 *
 * `?anonId=` query 已于 T1 全量下线：它会残留在浏览器历史、代理/网关访问日志
 * 与 Referer 中，且易被分享 URL 意外扩散。中枢侧仍保留 query 读取一个版本
 * （identity-signature.ts 的 header 优先逻辑），仅为兼容尚未升级的旧客户端。
 */
export function anonHeaders(identity?: string): Record<string, string> {
  return identity ? { 'X-Navhub-Anon-Id': identity } : {}
}

/** 通用 GET / 发送（管理端等自定义端点用；失败抛错，由调用方决定降级） */
export { getJson as hubGet, sendJson as hubSend }

/**
 * 触发降级回调。
 *
 * 回调是 UI 层代码，可能自己抛错；但「已降级」这个事实不该因此改变，
 * 降级路径也绝不能把异常抛回调用方（见文件顶部降级原则）。
 */
function notifyDegraded(onDegraded: DegradedHandler | undefined, error: unknown): void {
  try {
    onDegraded?.(error)
  } catch {
    // 忽略：UI 回调的异常不该影响数据兜底
  }
}

/**
 * 降级包装：失败时回调 onDegraded 再返回兜底值。
 *
 * 为什么需要回调：`catch { return [] }` 让页面完全看不出「空」是真空还是中枢挂了。
 * 页面因此把故障渲染成「暂无数据／站点不存在」，用户被误导且没有重试入口
 * （真实缺陷，见 lib/degrade.ts 顶部注释）。回调把失败事实交回给调用方，
 * 由调用方决定展示降级提示；不传回调时行为与以前完全一致。
 */
async function degrade<T>(fallback: T, run: () => Promise<T>, onDegraded?: DegradedHandler): Promise<T> {
  try {
    return await run()
  } catch (error) {
    notifyDegraded(onDegraded, error)
    return fallback
  }
}

/* ------------------------------ 检索 ------------------------------ */

interface SearchParams {
  q: string
  limit?: number
  /** 分页偏移（0 = 第一页） */
  offset?: number
  categoryId?: string
  tag?: string
  /** 站点状态过滤（可选）；分类/标签浏览页用 active，避免 broken/pending 占分页名额 */
  status?: 'active' | 'pending' | 'broken' | 'archived'
  /**
   * 检索模式（中枢 /api/search 的 mode 原样透传）。
   * 'semantic' 只保留语义通道：召回与排序都只来自语义近邻——收藏页
   * 「按意思搜」靠它把查询与收藏的站点做语义求交；不传时走默认 hybrid。
   */
  mode?: 'hybrid' | 'keyword' | 'semantic'
  /**
   * 不自动纠正（nocorrect=1）：前端「不是这个？搜原来的」回退用。
   * 关闭后零结果只走 didYouMean 建议，不自动重跑纠正后的查询。
   */
  nocorrect?: boolean
  /** 身份标识（匿名 anonId 或登录 userId），用于个性化与历史 */
  identity?: string
}

/**
 * 搜索中枢站点：按关键词/分页/分类/标签/状态拼查询串；请求被取消时原样抛出，其余失败返回空结果并标记降级。
 * @param params 搜索参数
 * @param signal 取消信号
 * @returns 搜索结果（失败时为降级空结果）
 */
export async function searchSites(params: SearchParams, signal?: AbortSignal): Promise<HubSearchResult> {
  const query = new URLSearchParams({ q: params.q })
  if (params.limit) query.set('limit', String(params.limit))
  if (params.offset) query.set('offset', String(params.offset))
  if (params.categoryId) query.set('categoryId', params.categoryId)
  if (params.tag) query.set('tag', params.tag)
  if (params.status) query.set('status', params.status)
  if (params.mode) query.set('mode', params.mode)
  if (params.nocorrect) query.set('nocorrect', '1')
  // 兼容旧中枢：query 保留 anonId；新中枢优先读 X-Navhub-Anon-Id header（防日志泄漏）
  if (params.identity) query.set('anonId', params.identity)
  try {
    return await getJson<HubSearchResult>('/api/search?' + query.toString(), signal, anonHeaders(params.identity))
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err
    return { hits: [], channelsUsed: [], semanticAvailable: false, tookMs: 0, degraded: true }
  }
}

export interface ClickReportContext {
  /** 触发这次点击的搜索词；带上后服务端的 LinUCB 反馈回路才会更新通道权重 */
  query?: string
  /** 该结果真正由哪一路召回（exact/fts/pinyin/semantic/personal） */
  channel?: string
  /** 结果在列表中的名次（1 起） */
  position?: number
  /** 页面停留秒数（由调用方在离开时补报时使用） */
  dwellSeconds?: number
  /**
   * 幂等键：同一次用户动作的重试（含离线出箱重放）必须复用同一个值。
   * 不传则由 reportClick 生成；直接调用 buildClickEventBody 的调用方不传即不带，
   * 保持这个纯函数的既有输出形状。
   */
  eventId?: string
  /** 客户端点击时刻（毫秒）：离线补报时它才是「用户什么时候点的」 */
  clientCreatedAt?: number
}

const CLICK_CHANNELS = new Set(['exact', 'fts', 'pinyin', 'semantic', 'personal'])

/** 与中枢 telemetry schema 同一形状约束，超界的键会被服务端整条拒收 */
const CLICK_EVENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/**
 * 一次点击动作的幂等键。
 *
 * 为什么要自己生成而不是让服务端返回 id：重试发生在「请求根本没到中枢」的时候
 * （断网、进程被杀、页面被卸载），那之后没有任何地方能给出可复用的键。
 * http 内网直连 :8787 没有 crypto.randomUUID（非安全上下文），退回时间+随机串——
 * 幂等只要求「同一次动作的几次尝试共用一个键」，不要求不可猜或全局唯一。
 */
export function newClickEventId(): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (typeof uuid === 'string' && uuid) return uuid
  return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
}

/** 纯函数：把点击上下文收敛成 /api/events 能接受且长度有界的 payload */
export function buildClickEventBody(
  siteId: string,
  context?: ClickReportContext,
): Record<string, unknown> {
  const body: Record<string, unknown> = { kind: 'click', siteId }
  const query = context?.query?.trim().slice(0, 200)
  if (query) body.query = query
  if (context?.channel && CLICK_CHANNELS.has(context.channel)) body.channel = context.channel
  if (typeof context?.position === 'number' && Number.isFinite(context.position) && context.position >= 1) {
    body.position = Math.min(200, Math.floor(context.position))
  }
  if (typeof context?.dwellSeconds === 'number' && Number.isFinite(context.dwellSeconds) && context.dwellSeconds >= 0) {
    body.dwellSeconds = Math.min(3600, context.dwellSeconds)
  }
  const eventId = context?.eventId?.trim()
  if (eventId && CLICK_EVENT_ID_RE.test(eventId)) body.eventId = eventId
  if (typeof context?.clientCreatedAt === 'number' && Number.isFinite(context.clientCreatedAt)) {
    body.clientCreatedAt = Math.floor(context.clientCreatedAt)
  }
  return body
}

/**
 * 点击证据投递：sendBeacon 只在「无凭据可带」时用，其余走 keepalive fetch。
 *
 * 三条通道规则（决定这里不能沿用普通 sendJson）：
 *   1. `navigator.sendBeacon` 是页面卸载后仍能保证送达的通道，但它带不了自定义
 *      header——身份（Bearer / X-Navhub-Anon-Id）会整个丢失，事件变成无主数据，
 *      既进不了画像也无法按身份清理。所以它只在「匿名、无 token、且页面确实正在
 *      离开」时使用；可见状态下没有任何卸载压力，keepalive fetch 反而能拿到送达回执。
 *   2. `fetch(keepalive: true)` 能带 header 且活过卸载，代价是每源 64 KB 在途配额，
 *      所以它只用于点击这一类几十字节的事件，不用于批量写。
 *   3. 两条都没送达 = 数据已经没了。端侧必须落盘（出箱），回到线上再补，
 *      否则「99.8% 的站点 visit_count 为 0」这类读数永远解释不清是没人点还是没收到。
 *
 * 返回是否送达（HTTP 2xx）；网络异常在此不抛，由调用方决定入队。
 */
async function deliverClickEvent(body: Record<string, unknown>, identity?: string): Promise<boolean> {
  const url = hubUrl('/api/events')
  const payload = JSON.stringify(body)
  const hasCredentials = Boolean(getApiToken()) || Boolean(identity)
  // 规则 1 的收紧：匿名直投只在**页面正在离开**时走 beacon。可见状态下 beacon 换不到
  // 送达回执（返回 false 只能入队重来），还会顺手丢掉 anonId；keepalive fetch 两样都保。
  if (!hasCredentials && isDocumentGoingAway()) {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        // sendBeacon 返回 false 表示载荷被浏览器丢弃（配额/大小），不能当成功
        if (navigator.sendBeacon(url, new Blob([payload], { type: 'application/json' }))) return true
      }
    } catch {
      // 落到 fetch 兜底
    }
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...authHeaders(),
        ...anonHeaders(identity),
      },
      body: payload,
      keepalive: true,
    })
    return res.ok
  } catch {
    return false
  }
}

/** 页面是否正在离开（卸载前的最后一段时间）。SSR / 测试环境都按「没离开」处理 */
function isDocumentGoingAway(): boolean {
  if (typeof document === 'undefined') return false
  return document.visibilityState === 'hidden'
}

/**
 * 投递漏斗信号（kind=click_delivery）：只在「差点丢了」的时刻发一条。
 *
 * 不进出箱、不重试：它是观测数据本身，补送它等于给漏斗加噪声。失败静默——
 * 观测失败不该影响真正要保护的那条点击证据。
 */
function reportClickDelivery(outcome: 'success' | 'failed' | 'deleted', code: string): void {
  if (typeof window === 'undefined') return
  if (!readLocalUserSettings().telemetryEnabled) return
  const body: Record<string, unknown> = {
    kind: 'click_delivery',
    outcome,
    code,
    eventId: newClickEventId(),
    clientCreatedAt: Date.now(),
  }
  void deliverClickEvent(body).catch(() => {
    // 观测信号投递失败就算了：它只在「差点丢了」时发，不参与证据链
  })
}

/** 出箱排空互斥位：多个组件同时触发 flush，也只允许一条串行队列在跑 */
let clickOutboxDraining = false

/** 补送触发器是否已安装：同一页面只装一次，避免每张卡片点击都挂一对监听 */
let clickOutboxTriggersInstalled = false

/**
 * 装上「回到线上 / 页面回到前台」两个补送触发器。
 *
 * 为什么必须挂在事件上而不是定时器：出箱里的条目是用户真实点过的证据，
 * 定时器要么太密（后台标签页里空转）要么太稀（用户半小时后才回来看）；
 * `online` 与 `visibilitychange` 恰好是「刚才送不出去的原因消失了」的时刻。
 * 不挂 `pagehide`：那时页面正在离开，只能发不能读，补送交给下一次进入。
 */
function ensureOutboxDrainTriggers(): void {
  if (clickOutboxTriggersInstalled || typeof window === 'undefined') return
  const target = window as unknown as {
    addEventListener?: (type: string, listener: () => void) => void
    removeEventListener?: (type: string, listener: () => void) => void
  }
  if (typeof target.addEventListener !== 'function') return
  clickOutboxTriggersInstalled = true
  // 补送点击事件发件箱：失败时静默，留待下次触发再补送
  const drain = () => {
    void flushClickOutbox().catch(() => {
      // 补送失败留待下一次触发：这两个事件本身还会再来
    })
  }
  target.addEventListener('online', drain)
  target.addEventListener('visibilitychange', () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') drain()
  })
}

/**
 * 排空端侧点击出箱（机会主义触发：每次新点击后顺带一次，不挂定时器、不进 Service Worker）。
 *
 * 串行、旧→新、只删已确认的：一条没送达就停在这里，别把后面 19 条都烧成失败重试。
 * 服务端按 eventId 去重，所以中途崩在删除之前也只会多送一次、不会多计一次。
 * 返回确认送达的条数。
 */
export async function flushClickOutbox(): Promise<number> {
  if (typeof window === 'undefined' || clickOutboxDraining) return 0
  clickOutboxDraining = true
  try {
    const pending: ClickOutboxEntry[] = await readClickOutbox(20)
    if (pending.length === 0) return 0
    // 用户中途关了遥测开关：这些带查询词的证据既不该再发，也不该继续留在本机
    if (!readLocalUserSettings().telemetryEnabled) {
      await removeClickReports(pending.map((e) => e.eventId))
      reportClickDelivery('deleted', 'consent_off')
      return 0
    }
    const confirmed: string[] = []
    for (const entry of pending) {
      if (!(await deliverClickEvent(entry.body, entry.identity))) break
      confirmed.push(entry.eventId)
    }
    await removeClickReports(confirmed)
    if (confirmed.length > 0) reportClickDelivery('success', 'drained')
    return confirmed.length
  } catch {
    return 0
  } finally {
    clickOutboxDraining = false
  }
}

/** 点击上报（fire-and-forget，失败落端侧出箱，永不冒泡到页面逻辑） */
export function reportClick(siteId: string, identity?: string, context?: ClickReportContext): void {
  const eventId = context?.eventId?.trim() || newClickEventId()
  const clientCreatedAt = context?.clientCreatedAt ?? Date.now()
  const body = buildClickEventBody(siteId, { ...context, eventId, clientCreatedAt })
  // 匿名遥测开关（「匿名行为遥测上报」）关掉后，点击事件仍可送达计数，
  // 但不再带稳定身份：服务端对登录态已有同口径的去标识门（telemetry.ts
  // 查服务端 user_settings 行，无身份即记为无主事件、visit_count 照涨），
  // 这里补的是匿名态本机开关到不了服务端的那半边——否则开关只对出箱
  // 落盘与漏斗信号生效，live 投递照样带 anon 身份落库（与 11-13 搜索
  // 历史开关同类问题的复发）。开关开启或未设置时行为完全不变。
  const effectiveIdentity = readLocalUserSettings().telemetryEnabled ? identity : undefined
  ensureOutboxDrainTriggers()
  void (async () => {
    const delivered = await deliverClickEvent(body, effectiveIdentity)
    if (delivered) return
    // 只在「确实没送达」时落盘，且落盘前先问同意开关：
    // 关掉遥测还往 IndexedDB 写带查询词的流水，等于把「已关闭」变成只对服务端生效的谎。
    if (typeof window === 'undefined') return
    if (!readLocalUserSettings().telemetryEnabled) return
    await enqueueClickReport({ eventId, body, queuedAt: clientCreatedAt, identity: effectiveIdentity }).catch(() => {
      // 出箱落盘失败不算事件丢失：内存态上报已尽力送达，落盘只是离线补送的机会
    })
    reportClickDelivery('failed', 'enqueued')
  })().catch(() => {
    // 点击上报是 fire-and-forget：离线、被拦截、匿名模式都算正常，不该冒泡到页面逻辑
  })
  void flushClickOutbox().catch(() => {
    // 出箱刷新失败留待下次触发：fire-and-forget，失败不该冒泡到页面逻辑
  })
}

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
 * 拉取标签列表：只取 count ≥ 1 的前 100 个；失败返回空列表并触发降级回调。
 * @param onDegraded 降级回调
 * @returns 标签列表
 */
export async function fetchTags(onDegraded?: DegradedHandler): Promise<HubTag[]> {
  // 读契约类型（而不是手写的 HubTag）：中枢若改名 name/slug/count，
  // 这里的返回值就无法赋给 HubTag[]，编译期直接红。
  return degrade([], () => getJson<TagListResponse>('/api/tags?minCount=1&limit=100'), onDegraded)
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
interface TrendingMeta {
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

interface HubHyperbolicPayload {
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
export async function fetchSite(idOrUrl: string, onDegraded?: DegradedHandler): Promise<HubSite | null> {
  try {
    // id 或 URL 都走 /api/sites/:id —— URL 必须先 encodeURIComponent，
    // 否则斜杠会被切成多段导致 404（实测：编码后 200，不编码 404）。
    // 形状取自生成契约「GET /api/sites/{id}」，与列表共用同一份 SitePayload。
    return await getJson<ContractSite>('/api/sites/' + encodeURIComponent(idOrUrl))
  } catch (error) {
    if (!isNotFound(error)) notifyDegraded(onDegraded, error)
    return null
  }
}

/** 相似站点（语义不可用时返回空数组） */
export async function fetchSimilar(siteId: string, limit = 6, onDegraded?: DegradedHandler): Promise<HubSite[]> {
  return degrade(
    [],
    async () => {
      const data = await getJson<{ hits: Array<{ site: HubSite }> }>(
        '/api/rank/similar/' + encodeURIComponent(siteId) + '?limit=' + limit,
      )
      return data.hits.map((h) => h.site).filter(Boolean)
    },
    onDegraded,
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
): Promise<HubSite[]> {
  return degrade(
    [],
    async () => {
      const sites = await getJson<HubSite[]>(
        '/api/sites/' + encodeURIComponent(siteId) + '/similar?limit=' + limit,
      )
      return Array.isArray(sites) ? sites.filter((s) => s && s.id !== siteId) : []
    },
    onDegraded,
  )
}

/* ---------------------- SimilarSites 多信号相似发现 ---------------------- */

export type HubSimilarScopeFilter = 'all' | 'same-category' | 'cross-category'
export type HubSimilarSortBy = 'similarity' | 'popularity' | 'latency' | 'tags'
export type HubSimilarPricingTier = 'open-source' | 'free' | 'freemium' | 'paid' | 'unknown'
export type HubSimilarScenarioGroup =
  | 'featured'
  | 'ai-dev'
  | 'productivity'
  | 'media'
  | 'cloud-biz'
  | 'commerce'

export interface HubSimilarDecisionAttributes {
  cnDirect: boolean
  pricing: HubSimilarPricingTier
  noLogin: boolean
  zhNative: boolean
  isTrending: boolean
}

export interface HubSimilarAppliedConstraints {
  rawQuery: string
  baseQuery: string
  cnDirectOnly?: boolean
  openSourceOnly?: boolean
  freeOnly?: boolean
  noLoginOnly?: boolean
  zhNativeOnly?: boolean
  labels: string[]
}

export interface HubSimilarExternalPreview {
  url: string
  host: string
  title: string | null
  description: string | null
  liveFetched: boolean
}

export interface HubSimilarSignalBreakdown {
  tags: number
  semantic: number
  category: number
  facets: number
  graph: number
}

export interface HubSimilarSiteMatch {
  site: HubSite
  categoryName: string | null
  parentCategoryName: string | null
  displayTarget?: string
  similarityPercent: number
  siteRank: number
  categoryRank: number
  sameCategory: boolean
  sameParentCategory: boolean
  relationType: string | null
  relationNote: string | null
  isOpenSource: boolean
  isHealthy: boolean
  isSameBrand: boolean
  sharedTags: string[]
  uniqueTags: string[]
  sharedFacets: string[]
  reasons: string[]
  matchSummary?: string
  decision?: HubSimilarDecisionAttributes
  breakdown: HubSimilarSignalBreakdown
}

export interface HubSimilarTargetProfile {
  site: HubSite
  categoryName: string | null
  parentCategoryName: string | null
  displayTarget?: string
  siteRank: number
  totalActiveSites: number
  categoryRank: number
  categoryTotal: number
  isOpenSource: boolean
  decision?: HubSimilarDecisionAttributes
}

interface HubSimilarSitesSummary {
  totalFound: number
  sameCategoryCount: number
  crossCategoryCount: number
  openSourceCount: number
  healthyCount: number
  sameBrandCount: number
  cnDirectCount?: number
  freeCount?: number
  noLoginCount?: number
  zhNativeCount?: number
  trendingCount?: number
  topSharedTags: Array<{ tag: string; count: number }>
  categories: Array<{ id: string; name: string; count: number }>
  signalMode: 'hybrid-vector' | 'hybrid-lexical'
}

export interface HubSimilarSitesReport {
  matchType: 'exact-site' | 'matched-site' | 'topic-discovery'
  query: string
  target: HubSimilarTargetProfile | null
  summary: HubSimilarSitesSummary
  items: HubSimilarSiteMatch[]
  ecosystemItems?: HubSimilarSiteMatch[]
  appliedConstraints?: HubSimilarAppliedConstraints | null
  externalPreview?: HubSimilarExternalPreview | null
}

export interface HubSimilarQueryParams {
  limit?: number
  scope?: HubSimilarScopeFilter
  categoryId?: string
  openSource?: boolean
  healthyOnly?: boolean
  excludeSameBrand?: boolean
  tag?: string
  sort?: HubSimilarSortBy
}

export interface HubSimilarSuggestion {
  id: string
  title: string
  url: string
  displayTarget?: string
  iconKey: string | null
  description: string | null
  categoryName: string | null
  tags: string[]
  scenarioGroup?: Exclude<HubSimilarScenarioGroup, 'featured'>
  decision?: HubSimilarDecisionAttributes
  similarCount?: number
  topAlternatives?: Array<{
    id: string
    title: string
    url: string
    iconKey: string | null
    similarityPercent: number
  }>
}

// 拼相似站点查询串：只传非默认值的筛选条件
function buildSimilarSearchParams(params?: HubSimilarQueryParams): string {
  const sp = new URLSearchParams()
  if (params?.limit) sp.set('limit', String(params.limit))
  if (params?.scope && params.scope !== 'all') sp.set('scope', params.scope)
  if (params?.categoryId) sp.set('categoryId', params.categoryId)
  if (params?.openSource) sp.set('openSource', '1')
  if (params?.healthyOnly) sp.set('healthyOnly', '1')
  if (params?.excludeSameBrand) sp.set('excludeSameBrand', '1')
  if (params?.tag) sp.set('tag', params.tag)
  if (params?.sort && params.sort !== 'similarity') sp.set('sort', params.sort)
  return sp.toString()
}

/** 指定站点的多信号相似站分析报告（走 Next BFF：原生中枢优先 + 零停机无缝降级） */
export async function fetchSiteSimilarInsights(
  siteId: string,
  params?: HubSimilarQueryParams,
  onDegraded?: DegradedHandler,
): Promise<HubSimilarSitesReport | null> {
  return degrade<HubSimilarSitesReport | null>(
    null,
    async () => {
      const sp = new URLSearchParams(buildSimilarSearchParams(params))
      sp.set('mode', 'insights')
      sp.set('siteId', siteId)
      const res = await fetch(`/api/similar?${sp.toString()}`, {
        headers: { accept: 'application/json' },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as HubSimilarSitesReport
    },
    onDegraded,
  )
}

/** 输入任意网址/域名/站点名/关键词查找相似站点（SimilarSites 风格） */
export async function lookupSimilarSites(
  query: string,
  params?: HubSimilarQueryParams,
  onDegraded?: DegradedHandler,
): Promise<HubSimilarSitesReport | null> {
  const q = query.trim()
  if (!q) return null
  return degrade<HubSimilarSitesReport | null>(
    null,
    async () => {
      const sp = new URLSearchParams(buildSimilarSearchParams(params))
      sp.set('mode', 'lookup')
      sp.set('q', q)
      const res = await fetch(`/api/similar?${sp.toString()}`, {
        headers: { accept: 'application/json' },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as HubSimilarSitesReport
    },
    onDegraded,
  )
}

/** 获取 /similar 发现页精选种子站 */
export async function fetchSimilarSuggestions(
  limit = 12,
  onDegraded?: DegradedHandler,
): Promise<{ totalActiveSites: number; items: HubSimilarSuggestion[] }> {
  return degrade(
    { totalActiveSites: 0, items: [] },
    async () => {
      const res = await fetch(`/api/similar?mode=suggestions&limit=${limit}`, {
        headers: { accept: 'application/json' },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as { totalActiveSites: number; items: HubSimilarSuggestion[] }
    },
    onDegraded,
  )
}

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

interface HubFavoritesPayload {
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
  version: number
  items: HubFavoriteSyncItem[]
  folders: HubFavoriteFolder[]
}

export interface FavoriteSyncOp {
  op: 'add' | 'update' | 'remove'
  siteId: string
  folderId?: string | null
  note?: string | null
  /** 标签（T22）：add 全量覆盖；update 显式传入才写；null = 清除 */
  tags?: string[] | null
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
    async () => {
      const res = await fetch('/api/me/favorites/sync', {
        method: 'POST',
        signal: readSignal(undefined),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops, since }),
      })
        if (!res.ok) {
          const detail = await hubServerMessage(res)
          throw hubError(res.status, detail.message, detail.payload)
        }
        const text = await res.text()
        return (text ? JSON.parse(text) : {}) as HubFavoritesSyncPayload
    },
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
    async () => {
      const res = await fetch('/api/me/watchlist/sync', {
        method: 'POST',
        signal: readSignal(undefined),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops, since }),
      })
      if (!res.ok) {
        const detail = await hubServerMessage(res)
        throw hubError(res.status, detail.message, detail.payload)
      }
      const text = await res.text()
      return (text ? JSON.parse(text) : {}) as HubWatchSyncPayload
    },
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

interface HubExamFollowItem {
  examId: string
  checked: string[]
  createdAt: number
  updatedAt: number
  deletedAt?: number | null
}

export interface HubMyExamsSyncPayload {
  ok: boolean
  applied: number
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
    async () => {
      const res = await fetch('/api/me/exams/sync', {
        method: 'POST',
        signal: readSignal(undefined),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops, since }),
      })
      if (!res.ok) {
        const detail = await hubServerMessage(res)
        throw hubError(res.status, detail.message, detail.payload)
      }
      const text = await res.text()
      return (text ? JSON.parse(text) : {}) as HubMyExamsSyncPayload
    },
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

interface HubFavoriteTrashList {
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

type RestoreFavoriteTrashResult =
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

interface RestoreFavoriteTrashBatchResult {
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

/**
 * 分页拉取云端搜索历史：默认每页 20 条；失败返回空页并触发降级回调。
 * @param identity 匿名身份
 * @param options 每页条数与偏移
 * @param onDegraded 降级回调
 * @returns 搜索历史页
 */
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

/**
 * 删除一条云端搜索历史：成功返回 true，失败返回 false。
 * @param identity 匿名身份
 * @param id 历史记录 id
 * @param onDegraded 降级回调
 * @returns 是否删除成功
 */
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

/**
 * 清空云端搜索历史：成功返回 true，失败返回 false。
 * @param identity 匿名身份
 * @param onDegraded 降级回调
 * @returns 是否清空成功
 */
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
export { recordLocalSearchHistory } from './search-history-record'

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

/**
 * 拉取用户画像解释：失败返回 null 并触发降级回调。
 * @param identity 匿名身份
 * @param onDegraded 降级回调
 * @returns 画像解释或 null
 */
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

/* ------------------------ E2EE 零知识云端金库 ------------------------ */

export interface CloudVaultData {
  userId: string
  payload: string
  version: number
  updatedAt: number
}

/**
 * 拉取云端金库数据：失败返回 null 并触发降级回调。
 * @param identity 匿名身份
 * @param onDegraded 降级回调
 * @returns 金库数据或 null
 */
export async function fetchCloudVault(identity: string, onDegraded?: DegradedHandler): Promise<CloudVaultData | null> {
  return degrade<CloudVaultData | null>(null, async () => {
    const data = await getJson<{ ok: boolean; vault: CloudVaultData | null }>(
      '/api/vault/sync',
      undefined,
      anonHeaders(identity),
    )
    return data.vault ?? null
  }, onDegraded)
}

/**
 * 服务端 PUT /api/vault/sync 在 409 里给的机读码。
 *
 * 两种成因的纠正动作相反，不能合并成一句「被其它设备更新」：
 *  - VAULT_CLEARED：云端那份已被清除（或在别处注销），本机版本号指向不存在的备份 → 拉取是空循环，正确动作是以 version=0 重建；
 *  - VERSION_CONFLICT：云端仍有内容且版本被推进 → 正确动作是先拉取再合并推送。
 */
type VaultConflictCode = 'VAULT_CLEARED' | 'VERSION_CONFLICT'

interface VaultSaveOutcome {
  ok: boolean
  version?: number
  updatedAt?: number
  /** 云端版本与 expectedVersion 不一致（409） */
  conflict?: boolean
  /** 409 的成因；旧中枢不给 code 时缺省，由调用方按 current 回退判别 */
  code?: VaultConflictCode
  current?: { version: number; updatedAt: number } | null
  /** 服务端原文的纠正建议（WCAG 3.3.3：知道怎么纠正就必须给出做法） */
  hint?: string
  error?: string
}

/**
 * 推送金库密文。
 *
 * expectedVersion 为空时保持旧行为（无条件覆盖）；带上时只有云端仍是该版本才写入，
 * 否则返回 conflict —— 多端同时编辑时，覆盖别人的密文等于静默丢数据。
 */
export async function saveCloudVault(
  identity: string,
  payload: string,
  expectedVersion?: number,
  onDegraded?: DegradedHandler,
): Promise<VaultSaveOutcome> {
  try {
    const body: Record<string, unknown> = { payload }
    if (typeof expectedVersion === 'number') body.version = expectedVersion
    const res = await fetch(hubUrl('/api/vault/sync'), {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...authHeaders(), ...anonHeaders(identity) },
      body: JSON.stringify(body),
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(READ_TIMEOUT_MS)
        : undefined,
    })
    const text = await res.text()
    const parsed = (text ? JSON.parse(text) : {}) as Record<string, unknown>
    if (res.status === 409) {
      const rawCode = typeof parsed.code === 'string' ? parsed.code : undefined
      return {
        ok: false,
        conflict: true,
        // 只认这两个字面量：中枢将来新增码时宁可退回「按 current 判别」，
        // 也不能把未知原因硬塞进已知话术分支。
        code: rawCode === 'VAULT_CLEARED' || rawCode === 'VERSION_CONFLICT' ? rawCode : undefined,
        current: (parsed.current as { version: number; updatedAt: number } | null | undefined) ?? null,
        hint: typeof parsed.hint === 'string' ? parsed.hint : undefined,
        // B1 后 error 为机器码（VAULT_CLEARED / VERSION_CONFLICT），人话在 message 里。
        error:
          typeof parsed.message === 'string' && parsed.message.trim()
            ? parsed.message
            : typeof parsed.error === 'string' && parsed.error.trim()
              ? parsed.error
              : '云端金库版本冲突',
      }
    }
    if (!res.ok) throw hubError(res.status, typeof parsed.error === 'string' ? parsed.error : undefined)
    return {
      ok: true,
      version: typeof parsed.version === 'number' ? parsed.version : undefined,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : undefined,
    }
  } catch (error) {
    notifyDegraded(onDegraded, error)
    return { ok: false, error: error instanceof Error ? error.message : '云端金库同步失败' }
  }
}

/* ------------------------ 导入 E2EE 加密信封同步 ------------------------ */

/** 导入信封：以 `@/lib/vault` 的原生类型为准（生产者口径）。
 * 注意：不要改成生成的 ImportVaultSyncGetResponse['envelope']——
 * 生成器把 zod looseObject 译成带 `[key: string]: unknown` 索引签名的
 * 类型，原生信封没有该签名，传参会报 TS2345。fetch 侧回的生成类型
 * 往原生类型收窄是允许的（解密入口只认原生类型）。 */
export type ImportVaultEnvelope = EncryptedVaultEnvelope

/**
 * 服务端 POST /api/vault/import-sync 在 409 里给的机读码。
 *
 * 两种成因的纠正动作相反，不能合并成一句「被其它设备更新」：
 *  - IMPORT_VAULT_CLEARED：云端那份已被清除，本机 revision 指向不存在的备份 → 正确动作是以 expectedRevision=0 重建；
 *  - IMPORT_VERSION_CONFLICT：云端仍有内容且 revision 被推进 → 正确动作是先拉取 current.envelope 合并，再以返回的 revision 重推。
 */
export type ImportVaultConflictCode = 'IMPORT_VAULT_CLEARED' | 'IMPORT_VERSION_CONFLICT'

export interface ImportVaultSaveOutcome {
  ok: boolean
  revision?: number
  updatedAt?: number
  envelopeVersion?: number
  /** 云端 revision 与 expectedRevision 不一致（409） */
  conflict?: boolean
  /** 409 的成因；旧中枢不给 code 时缺省，由调用方按 current 回退判别 */
  code?: ImportVaultConflictCode
  current?: {
    revision: number
    envelopeVersion: number
    envelope: ImportVaultEnvelope
    updatedAt: number
    deletedAt: number | null
  } | null
  /** 409 冲突快照 id：服务端已把冲突时的现行信封原样存了一份，供合并/恢复 */
  conflictSnapshotId?: string
  /** 服务端原文的纠正建议（WCAG 3.3.3：知道怎么纠正就必须给出做法） */
  hint?: string
  /** 413 超限：信封超过 512KB 上限 */
  tooLarge?: boolean
  limitBytes?: number
  sizeBytes?: number
  error?: string
}

/**
 * 推送导入 E2EE 加密信封到云端（commit 6 Step 4 加密上锁）。
 *
 * expectedRevision 为空时无条件覆盖（新建为 revision 1）；带上时只有云端仍是
 * 该 revision 才写入，否则返回 conflict —— 多端同时上锁时，覆盖别人的信封
 * 等于静默丢数据。409 之前服务端已写冲突快照，conflictSnapshotId 原样穿上来。
 */
export async function saveImportVaultEnvelope(
  identity: string,
  envelope: ImportVaultEnvelope,
  expectedRevision?: number,
  onDegraded?: DegradedHandler,
): Promise<ImportVaultSaveOutcome> {
  try {
    const body: Record<string, unknown> = { envelope }
    if (typeof expectedRevision === 'number') body.expectedRevision = expectedRevision
    const res = await fetch(hubUrl('/api/vault/import-sync'), {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...authHeaders(), ...anonHeaders(identity) },
      body: JSON.stringify(body),
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(READ_TIMEOUT_MS)
        : undefined,
    })
    const text = await res.text()
    const parsed = (text ? JSON.parse(text) : {}) as Record<string, unknown>
    if (res.status === 409) {
      const rawCode = typeof parsed.code === 'string' ? parsed.code : undefined
      return {
        ok: false,
        conflict: true,
        code: rawCode === 'IMPORT_VAULT_CLEARED' || rawCode === 'IMPORT_VERSION_CONFLICT' ? rawCode : undefined,
        current: (parsed.current as ImportVaultSaveOutcome['current']) ?? null,
        conflictSnapshotId: typeof parsed.conflictSnapshotId === 'string' ? parsed.conflictSnapshotId : undefined,
        hint: typeof parsed.hint === 'string' ? parsed.hint : undefined,
        error: typeof parsed.error === 'string' ? parsed.error : '云端导入信封版本冲突',
      }
    }
    if (res.status === 413) {
      return {
        ok: false,
        tooLarge: true,
        limitBytes: typeof parsed.limitBytes === 'number' ? parsed.limitBytes : undefined,
        sizeBytes: typeof parsed.sizeBytes === 'number' ? parsed.sizeBytes : undefined,
        hint: typeof parsed.hint === 'string' ? parsed.hint : undefined,
        error: typeof parsed.error === 'string' ? parsed.error : '导入信封超过 512KB 上限',
      }
    }
    if (!res.ok) throw hubError(res.status, typeof parsed.error === 'string' ? parsed.error : undefined)
    return {
      ok: true,
      revision: typeof parsed.revision === 'number' ? parsed.revision : undefined,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : undefined,
      envelopeVersion: typeof parsed.envelopeVersion === 'number' ? parsed.envelopeVersion : undefined,
    }
  } catch (error) {
    notifyDegraded(onDegraded, error)
    return { ok: false, error: error instanceof Error ? error.message : '导入信封同步失败' }
  }
}

export type ImportVaultFetchOutcome =
  | { ok: true; envelope: ImportVaultEnvelope; revision: number; envelopeVersion: number; updatedAt: number }
  | { ok: false; cleared: boolean; revision?: number | null; error: string }

/**
 * 拉取当前导入 E2EE 加密信封（换设备解密验证用）。
 *
 * 404 + IMPORT_VAULT_CLEARED = 云端没有可拉取的信封（从未上锁，或已被清除），
 * 不是网络失败：cleared=true 原样穿上来，调用方不得把它说成「同步失败」。
 * 网络/5xx 走降级回调，cleared=false。
 */
export async function fetchImportVaultEnvelope(
  identity: string,
  onDegraded?: DegradedHandler,
): Promise<ImportVaultFetchOutcome> {
  try {
    const res = await fetch(hubUrl('/api/vault/import-sync'), {
      headers: { Accept: 'application/json', ...authHeaders(), ...anonHeaders(identity) },
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(READ_TIMEOUT_MS)
        : undefined,
    })
    const text = await res.text()
    const parsed = (text ? JSON.parse(text) : {}) as Record<string, unknown>
    if (res.status === 404) {
      return {
        ok: false,
        cleared: true,
        revision: typeof parsed.revision === 'number' ? parsed.revision : null,
        error: typeof parsed.error === 'string' ? parsed.error : '云端没有导入信封',
      }
    }
    if (!res.ok) throw hubError(res.status, typeof parsed.error === 'string' ? parsed.error : undefined)
    return {
      ok: true,
      envelope: parsed.envelope as ImportVaultEnvelope,
      revision: typeof parsed.revision === 'number' ? parsed.revision : 0,
      envelopeVersion: typeof parsed.envelopeVersion === 'number' ? parsed.envelopeVersion : 2,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    }
  } catch (error) {
    notifyDegraded(onDegraded, error)
    return { ok: false, cleared: false, error: error instanceof Error ? error.message : '导入信封拉取失败' }
  }
}

/**
 * 删除云端金库的回执。
 *
 * 服务端（DELETE /api/vault/sync）已经区分「真删掉一份」与「云端本来就没有」，
 * 旧实现把任何 2xx 一律折成 true，于是 UI 能对从未存在过的备份宣称「已删除」——
 * 用户会以为自己拥有一份其实没有的备份。这里把事实原样穿上来。
 */
type CloudVaultDeleteOutcome =
  | { ok: true; deleted: boolean }
  | { ok: false; status?: number; error: string }

/**
 * 删除云端金库：成功返回是否真的删掉；失败返回错误信息与状态码。
 * @param identity 匿名身份
 * @param onDegraded 降级回调
 * @returns 删除结果
 */
export async function deleteCloudVault(
  identity: string,
  onDegraded?: DegradedHandler,
): Promise<CloudVaultDeleteOutcome> {
  try {
    const body = await sendJson<{ ok?: boolean; deleted?: boolean }>(
      '/api/vault/sync',
      'DELETE',
      undefined,
      undefined,
      anonHeaders(identity),
    )
    return { ok: true, deleted: body.deleted === true }
  } catch (error) {
    notifyDegraded(onDegraded, error)
    const status = (error as { status?: number })?.status
    return {
      ok: false,
      status,
      error: error instanceof Error ? error.message : '删除云端金库失败',
    }
  }
}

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
): Promise<Array<HubCollection & { collectionNote: string | null }>> {
  return degrade([], () => getJson<Array<HubCollection & { collectionNote: string | null }>>('/api/sites/' + encodeURIComponent(siteId) + '/collections'), onDegraded)
}

/* ------------------------------ 实体关系与知识图谱 ------------------------------ */

export async function fetchSiteRelations(siteId: string, onDegraded?: DegradedHandler): Promise<HubSiteRelationsPayload | null> {
  return degrade<HubSiteRelationsPayload | null>(
    null,
    () => getJson<HubSiteRelationsPayload>('/api/sites/' + encodeURIComponent(siteId) + '/relations'),
    onDegraded,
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
export async function fetchSiteHealthHistory(siteId: string, limit = 30, onDegraded?: DegradedHandler): Promise<HealthCheckPoint[]> {
  return degrade<HealthCheckPoint[]>(
    [],
    async () => {
      const data = await getJson<{ checks: HealthCheckPoint[] }>(
        '/api/sites/' + encodeURIComponent(siteId) + '/health-history?limit=' + limit,
      )
      return data.checks ?? []
    },
    onDegraded,
  )
}

/**
 * 站点平替（死链时的替代推荐回退）。
 *
 * 详情页已有来自 site_relations 的「对标平替」；但关系表只覆盖人工/AI 标注过的站点，
 * 死链站点常常没有 relations。此时回退到 /api/rank/alternatives（双曲测地线评分），
 * 让用户至少看到可用的替代，而不是一个死链孤页。
 */
export async function fetchSiteAlternatives(siteId: string, limit = 6, onDegraded?: DegradedHandler): Promise<HubSite[]> {
  return degrade<HubSite[]>(
    [],
    async () => {
      const data = await getJson<{ hits: Array<{ site: HubSite }> }>(
        '/api/rank/alternatives/' + encodeURIComponent(siteId) + '?limit=' + limit,
      )
      return data.hits.map((h) => h.site).filter(Boolean)
    },
    onDegraded,
  )
}

/* ------------------------------ 插件市场 (Plugin Marketplace) ------------------------------ */

/** 版本升级变动明细（已安装版本 → 市场最新版本；与核心 diffPluginManifests 的 PluginDiffResult 对齐，缺省表示无可对比数据） */
export type PluginUpgradeDiff = PluginDiffResult

/** 插件生态大盘遥测（服务端 GET /api/admin/plugins/metrics） */
export interface HubPluginTelemetryMetrics {
  totalPlugins: number
  publishedCount: number
  pendingCount: number
  rejectedCount: number
  delistedCount: number
  quarantinedCount?: number
  totalInstalls: number
  activeInstalls: number
  totalStars: number
  totalReports: number
  kindDistribution: { sitePack: number; workspacePreset: number; theme: number; searchPack?: number; bundle?: number }
  topInstalled: Array<{
    id: string
    slug: string
    name: string
    kind: string
    version: string
    installCount: number
    starCount: number
  }>
}

/** 拉取大盘遥测；失败降级为 null（管理页隐藏面板，不打断插件列表渲染） */
export async function fetchPluginTelemetry(): Promise<HubPluginTelemetryMetrics | null> {
  return degrade<HubPluginTelemetryMetrics | null>(null, () =>
    getJson<HubPluginTelemetryMetrics>('/api/admin/plugins/metrics'),
  )
}

interface HubPluginBundleMember {
  slug: string
  kind: string
  name: string | null
  icon: string | null
  version: string | null
  status: string
  available: boolean
  reason?: string
  summary?: {
    siteCount?: number
    categoryCount?: number
    engineCount?: number
    themeTokenCount?: number
    boardCount?: number
    bundleItemCount?: number
    bundleKinds?: string[]
  } | null
}

export interface HubPluginItem {
  id: string
  slug: string
  kind: 'site-pack' | 'workspace-preset' | 'theme' | 'search-pack' | 'bundle'
  name: string
  description: string
  icon?: string | null
  author?: string | null
  authorKind?: string | null
  /** 作者公开页 key（身份不可逆哈希） */
  ownerKey?: string | null
  version: string
  tags?: string[]
  homepage?: string | null
  license?: string | null
  manifest: any
  summary?: any
  source: string
  status: 'pending' | 'published' | 'rejected' | 'delisted' | 'quarantined'
  installCount: number
  starCount: number
  reportCount: number
  featured?: boolean
  featuredRank?: number
  ratingAvg?: number
  reviewCount?: number
  /** 待审版本的变更说明（仅作者中心/作者本人可见） */
  pendingChangelog?: string | null
  reviewNote?: string | null
  reviewedAt?: number | null
  publishedAt?: number | null
  createdAt: number
  updatedAt: number
  installed?: boolean
  starred?: boolean
  installedVersion?: string | null
  installedAt?: number | null
  upgradeDiff?: PluginUpgradeDiff | null
  /** 组合包成员解析结果（仅 kind=bundle 的详情响应返回） */
  bundleItems?: HubPluginBundleMember[]
  /** 组合包全部成员可用时为 true；任一成员失效则安装 fail closed */
  bundleReady?: boolean
  isOwner?: boolean
  authorVerified?: boolean
  forkedFromSlug?: string | null
  remixCount?: number
  pendingVersion?: string | null
  /** 待审新版完整清单（仅作者/管理员视图返回，公开接口已剥离，C-2） */
  pendingManifest?: PluginManifest
  /** 驳回快照（B6，仅 ownerView 返回）：被驳回的版本/驳回前状态/时间/备注；
   * 全为 null = 无待撤销的驳回。快照清单（rejectedManifest）永不返回。 */
  rejectedVersion?: string | null
  rejectedPrevStatus?: string | null
  rejectedAt?: number | null
  rejectedNote?: string | null
  aiAudit?: {
    score: number
    level: string
    auditedAt: number
  } | null
  reviewStats?: {
    avgRating: number
    reviewCount: number
    ratingDistribution: Record<number, number>
  } | null
  myReview?: HubPluginReviewItem | null
}

/** 作者中心全量聚合（/api/plugins/mine 一次 SQL 算全，不限前 100 个） */
export interface HubMyPluginStats {
  total: number
  pending: number
  published: number
  rejected: number
  /** 除 pending/published/rejected 外的全部状态（delisted/quarantined 等） */
  other: number
  installs: number
  stars: number
  remixes: number
}

export interface HubPluginsResponse {
  items: HubPluginItem[]
  total: number
  pending?: number
  /** 仅管理端返回：已上架插件里挂了待审新版本的有多少（C-2） */
  pendingVersionCount?: number
  limit: number
  offset: number
  /** 仅 /mine 返回：全量聚合；缺失时调用方回落到当页求和 */
  stats?: HubMyPluginStats
}

/** 已装插件条目：形状直接取生成契约（GET /api/plugins/installed） */
export type HubPluginInstalledItem = InstalledPluginsResponse['items'][number]

/**
 * 拉取插件列表：按类型/关键词/排序/精选/作者/已标星筛选并分页；带身份以便服务端标注已装态；失败返回空列表。
 * @param params 筛选与分页参数
 * @param onDegraded 降级回调
 * @returns 插件列表响应
 */
export async function fetchPlugins(
  params: { kind?: string; q?: string; sort?: string; featured?: boolean; ownerKey?: string; starred?: boolean; limit?: number; offset?: number } = {},
  onDegraded?: DegradedHandler,
): Promise<HubPluginsResponse> {
  const sp = new URLSearchParams()
  if (params.kind) sp.set('kind', params.kind)
  if (params.q) sp.set('q', params.q)
  if (params.sort) sp.set('sort', params.sort)
  if (params.featured !== undefined) sp.set('featured', String(params.featured))
  if (params.starred) sp.set('starred', 'true')
  if (params.ownerKey) sp.set('ownerKey', params.ownerKey)
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  const qs = sp.toString()
  const path = '/api/plugins' + (qs ? `?${qs}` : '')
  // 列表必须带身份，否则服务端无法标注 installed：卡片装完重取也拿不到
  // 已装态、按钮永远翻不过来。与 fetchInstalledPlugins / fetchPluginDetail
  // 同口径；SSR 下 getIdentity() 返回空串，不带头、不读 window。
  const effectiveIdentity = typeof window !== 'undefined' ? getIdentity() : ''
  return degrade<HubPluginsResponse>(
    { items: [], total: 0, limit: params.limit ?? 24, offset: params.offset ?? 0 },
    () => getJson<HubPluginsResponse>(path, undefined, effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined),
    onDegraded,
  )
}

/**
 * 拉取管理端插件列表：按审核状态/类型/关键词/待审版本筛选并分页；失败返回空列表。
 * @param params 筛选与分页参数
 * @param onDegraded 降级回调
 * @returns 插件列表响应
 */
export async function fetchAdminPlugins(
  params: { status?: string; kind?: string; q?: string; sort?: string; limit?: number; offset?: number; hasPendingVersion?: boolean } = {},
  onDegraded?: DegradedHandler,
): Promise<HubPluginsResponse> {
  const sp = new URLSearchParams()
  if (params.status) sp.set('status', params.status)
  if (params.kind) sp.set('kind', params.kind)
  if (params.q) sp.set('q', params.q)
  if (params.sort) sp.set('sort', params.sort)
  if (params.hasPendingVersion) sp.set('hasPendingVersion', 'true')
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  const qs = sp.toString()
  const path = '/api/admin/plugins' + (qs ? `?${qs}` : '')
  return degrade<HubPluginsResponse>(
    { items: [], total: 0, limit: params.limit ?? 24, offset: params.offset ?? 0 },
    () => getJson<HubPluginsResponse>(path),
    onDegraded,
  )
}

/**
 * 拉取已安装插件：404 只返回空列表不触发降级（真不存在与加载失败是两回事）；其余失败返回空列表。
 * @param identity 匿名身份，缺省用当前身份
 * @param onDegraded 降级回调
 * @returns 已安装插件响应
 */
export async function fetchInstalledPlugins(
  identity?: string,
  onDegraded?: DegradedHandler,
): Promise<InstalledPluginsResponse> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  // 404 不触发 onDegraded（与 fetchPluginDetail 同口径）：真不存在与加载失败是两回事，
  // 后者必须由调用方渲染失败态、绝不能渲染成「你尚未安装任何插件」。
  try {
    return await getJson<InstalledPluginsResponse>(
      `/api/plugins/installed`,
      undefined,
      effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
    )
  } catch (error) {
    if (!isNotFound(error)) notifyDegraded(onDegraded, error)
    return { items: [], total: 0 }
  }
}

/**
 * 拉取插件详情：404 只返回 null 不触发降级；其余失败返回 null。
 * @param slug 插件标识
 * @param identity 匿名身份，缺省用当前身份
 * @param onDegraded 降级回调
 * @returns 插件详情或 null
 */
export async function fetchPluginDetail(
  slug: string,
  identity?: string,
  onDegraded?: DegradedHandler,
): Promise<{ plugin: HubPluginItem; summary: any } | null> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  try {
    return await getJson<{ plugin: HubPluginItem; summary: any }>(
      `/api/plugins/${encodeURIComponent(slug)}`,
      undefined,
      effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
    )
  } catch (error) {
    if (!isNotFound(error)) notifyDegraded(onDegraded, error)
    return null
  }
}

export interface HubPluginSearchResponse {
  items: HubPluginItem[]
  total: number
  mode: 'semantic' | 'keyword'
  degraded: boolean
}

/**
 * 语义优先的插件检索（描述需求即可找到）。
 *
 * 服务端在模型不可用时自动关键词回退并用 degraded 标注；这里不再二次兜底，
 * 请求失败才走 degrade 的兜底值（mode 标 keyword + degraded，等价于"什么都没找到"）。
 */
export async function searchPlugins(
  params: { q: string; kind?: string; limit?: number },
  onDegraded?: DegradedHandler,
  signal?: AbortSignal,
): Promise<HubPluginSearchResponse> {
  const sp = new URLSearchParams()
  sp.set('q', params.q)
  if (params.kind) sp.set('kind', params.kind)
  if (params.limit) sp.set('limit', String(params.limit))
  return degrade<HubPluginSearchResponse>(
    { items: [], total: 0, mode: 'keyword', degraded: true },
    () => getJson<HubPluginSearchResponse>(`/api/plugins/search?${sp.toString()}`, signal),
    onDegraded,
  )
}

/** 相似插件（详情页发现回路，语义近邻） */
export async function fetchSimilarPlugins(
  slug: string,
  limit = 6,
  onDegraded?: DegradedHandler,
): Promise<{ items: HubPluginItem[]; total: number; degraded: boolean }> {
  return degrade<{ items: HubPluginItem[]; total: number; degraded: boolean }>(
    { items: [], total: 0, degraded: true },
    () =>
      getJson<{ items: HubPluginItem[]; total: number; degraded: boolean }>(
        `/api/plugins/${encodeURIComponent(slug)}/similar?limit=${limit}`,
      ),
    onDegraded,
  )
}

/**
 * 校验插件清单：把 manifest 发给中枢校验，返回是否通过与错误列表。
 * @param manifest 待校验的清单
 * @returns 校验结果
 */
export async function validatePlugin(
  manifest: unknown,
): Promise<{ ok: boolean; manifest?: any; summary?: any; error?: string; errors?: string[] }> {
  return sendJson('/api/plugins/validate', 'POST', { manifest })
}

/**
 * 发布插件：默认进入待审队列，只有显式 autoAudit=true 才自动上架。
 * @param manifest 插件清单
 * @param identity 匿名身份，缺省用当前身份
 * @param options 是否自动审核
 * @returns 发布后的插件与可选的审核报告
 */
export async function publishPlugin(
  manifest: unknown,
  identity?: string,
  options?: { autoAudit?: boolean }
): Promise<HubPluginItem & { audit?: HubPluginAuditReport }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  // API 合约：默认进入 pending 待审队列，只有显式 autoAudit=true 才自动上架。
  // 手动投稿页/导出弹窗都承诺“已提交审核”，别让这句文案变成已上架。
  const shouldAutoAudit = options?.autoAudit === true
  return sendJson<HubPluginItem & { audit?: HubPluginAuditReport }>(
    `/api/plugins`,
    'POST',
    { manifest, autoAudit: shouldAutoAudit },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 对指定插件发起 AI 智能自动审查与即时审批 */
export async function runAiPluginAudit(
  slug: string,
  identity?: string
): Promise<{ success: boolean; plugin: HubPluginItem; audit: HubPluginAuditReport }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson<{ success: boolean; plugin: HubPluginItem; audit: HubPluginAuditReport }>(
    `/api/plugins/${encodeURIComponent(slug)}/ai-audit`,
    'POST',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 我的插件（作者中心）：全部状态 + 待审说明 */
export async function fetchMyPlugins(
  params: { limit?: number; offset?: number; identity?: string } = {},
  onDegraded?: DegradedHandler,
): Promise<HubPluginsResponse> {
  const effectiveIdentity = params.identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  const sp = new URLSearchParams()
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  return degrade<HubPluginsResponse>(
    { items: [], total: 0, limit: params.limit ?? 24, offset: params.offset ?? 0 },
    () =>
      getJson<HubPluginsResponse>(
        `/api/plugins/mine${qs}`,
        undefined,
        effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
      ),
    onDegraded,
  )
}

export interface PluginAuthorProfile {
  ownerKey: string
  displayName: string | null
  bio: string | null
  avatar: string | null
  links: { homepage?: string; github?: string; x?: string }
  donateUrl: string | null
  createdAt: number
  updatedAt: number
}

export interface HubPluginAuthorResponse {
  ownerKey: string
  author: string
  authorKind?: string | null
  /** 作者档案（D 批）：未填过为 null，调用方只渲染真实填过的内容 */
  profile?: PluginAuthorProfile | null
  /** 调用方身份与作者 key 一致时为 true，前端才展示「编辑我的档案」入口 */
  isOwner?: boolean
  stats: { plugins: number; installs: number; stars: number }
  items: HubPluginItem[]
  total: number
  limit: number
  offset: number
}

/** 作者本人维护档案（D 批）：ownerKey 由调用方身份派生，写不了别人的 */
export async function saveAuthorProfile(input: {
  displayName?: string | null
  bio?: string | null
  avatar?: string | null
  links?: { homepage?: string; github?: string; x?: string }
  donateUrl?: string | null
}): Promise<{ ok: boolean; profile: PluginAuthorProfile }> {
  const effectiveIdentity = typeof window !== 'undefined' ? getIdentity() : ''
  return sendJson<{ ok: boolean; profile: PluginAuthorProfile }>(
    '/api/plugins/author/profile',
    'POST',
    input,
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 单插件安装趋势（D 批）：按天聚合真实安装事件，零安装的日子补 0 */
export interface PluginInstallTrendDay {
  date: string
  installs: number
}
export interface PluginInstallTrend {
  pluginId: string
  slug: string
  days: number
  total: number
  series: PluginInstallTrendDay[]
}
/**
 * 拉取插件安装趋势：指定天数内的安装量；失败返回 null。
 * @param slug 插件标识
 * @param days 天数，默认 30
 * @param onDegraded 降级回调
 * @returns 安装趋势或 null
 */
export async function fetchPluginInstallTrend(
  slug: string,
  days = 30,
  onDegraded?: DegradedHandler,
): Promise<PluginInstallTrend | null> {
  try {
    return await getJson<PluginInstallTrend>(
      `/api/plugins/${encodeURIComponent(slug)}/trend?days=${days}`,
    )
  } catch (error) {
    notifyDegraded(onDegraded, error)
    return null
  }
}

/** 公开作者页 */
export async function fetchAuthorPlugins(
  ownerKey: string,
  params: { limit?: number; offset?: number } = {},
  onDegraded?: DegradedHandler,
): Promise<HubPluginAuthorResponse | null> {
  const sp = new URLSearchParams()
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  // 404 不触发 onDegraded（与 fetchPluginDetail 同口径）：作者 key 查无此人是
  // 真不存在，调用方仍显示「作者不存在」；其它失败才渲染失败态（带重试）。
  // 带身份头：服务端据此算 isOwner，作者本人才能看到「编辑我的档案」入口
  // （SSR 下 getIdentity() 返回空串，不带头、不读 window）。
  const effectiveIdentity = typeof window !== 'undefined' ? getIdentity() : ''
  try {
    return await getJson<HubPluginAuthorResponse>(
      `/api/plugins/author/${encodeURIComponent(ownerKey)}${qs}`,
      undefined,
      effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
    )
  } catch (error) {
    if (!isNotFound(error)) notifyDegraded(onDegraded, error)
    return null
  }
}

/** 作者自助提交新版本（支持 autoAudit 自动严审即时上架） */
export async function submitPluginVersion(
  slug: string,
  manifest: unknown,
  changelog: string,
  identity?: string,
  options?: { autoAudit?: boolean }
): Promise<HubPluginItem & { audit?: HubPluginAuditReport }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  // 同 publishPlugin：版本提交默认也进人工审核队列，AI 工坊显式传 true。
  const shouldAutoAudit = options?.autoAudit === true
  return sendJson<HubPluginItem & { audit?: HubPluginAuditReport }>(
    `/api/plugins/${encodeURIComponent(slug)}/versions`,
    'POST',
    { manifest, changelog, autoAudit: shouldAutoAudit },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 插件清单提交前 AI 预检 (Pre-flight Audit) */
export async function preAuditPlugin(
  manifest: unknown,
  identity?: string
): Promise<{ ok: boolean; audit: HubPluginAuditReport; summary: any }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson<{ ok: boolean; audit: HubPluginAuditReport; summary: any }>(
    `/api/plugins/pre-audit`,
    'POST',
    { manifest },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 插件清单 AI 自动深度修复与规范化 (Auto-Remediate) */
export async function autoFixPlugin(
  manifest: unknown,
  identity?: string
): Promise<{ ok: boolean; manifest: any; changes: string[]; audit: HubPluginAuditReport; summary: any }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson<{ ok: boolean; manifest: any; changes: string[]; audit: HubPluginAuditReport; summary: any }>(
    `/api/plugins/auto-fix`,
    'POST',
    { manifest },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 导入插件：按清单与可选显式标识导入，返回是否已存在。
 * @param manifest 插件清单
 * @param explicitSlug 显式指定的标识
 * @param identity 匿名身份，缺省用当前身份
 * @returns 导入结果
 */
export async function importPlugin(
  manifest: unknown,
  explicitSlug?: string,
  identity?: string,
): Promise<{ success: boolean; plugin: HubPluginItem; alreadyExisted: boolean }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    '/api/plugins/import',
    'POST',
    { manifest, slug: explicitSlug },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 更新插件：按标识提交新清单。
 * @param slug 插件标识
 * @param manifest 新清单
 * @param identity 匿名身份，缺省用当前身份
 * @returns 更新结果
 */
export async function updatePlugin(
  slug: string,
  manifest: unknown,
  identity?: string,
): Promise<{ success: boolean; plugin: HubPluginItem }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}`,
    'PUT',
    { manifest },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 审核插件：通过/拒绝/下架/隔离，可附备注。
 * @param slug 插件标识
 * @param action 审核动作
 * @param note 备注
 * @returns 审核结果
 */
export async function reviewPlugin(
  slug: string,
  action: 'approve' | 'reject' | 'delist' | 'quarantine',
  note?: string,
): Promise<{ success: boolean; plugin: HubPluginItem; action: string }> {
  return sendJson(`/api/plugins/${encodeURIComponent(slug)}/review`, 'POST', { action, note })
}

/** 撤销一次驳回（B6，仅管理员）：服务端按 rejected_* 快照恢复驳回前状态 */
export async function undoPluginReject(
  slug: string,
): Promise<{ ok: boolean; plugin: HubPluginItem; action: string; restoredVersion: string | null }> {
  return sendJson(`/api/plugins/${encodeURIComponent(slug)}/review/undo-reject`, 'POST', {})
}

/** 安装时冲突（D 批）：服务端 detectInstallConflicts 的返回形状 */
export interface PluginInstallConflict {
  type: 'search-prefix' | 'site-url' | 'bundle-member'
  severity: 'warn' | 'info'
  message: string
  otherSlug?: string
  otherName?: string
  detail?: Record<string, unknown>
}

/**
 * 安装插件：先记一次安装点击埋点；可选指定版本、选中站点与冲突确认。
 * @param slug 插件标识
 * @param identity 匿名身份，缺省用当前身份
 * @param options 版本/选中站点/冲突确认
 * @returns 安装结果
 */
export async function installPlugin(
  slug: string,
  identity?: string,
  options?: { version?: string; selectedSites?: string[]; acknowledgeConflicts?: boolean },
): Promise<PluginInstallResponse> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  trackPluginEvent('plugin_install_click', slug, effectiveIdentity)
  const qs = new URLSearchParams()
  if (options?.version) qs.set('version', options.version)
  const qsStr = qs.toString() ? `?${qs.toString()}` : ''
  const body: Record<string, unknown> = {}
  if (options?.selectedSites) body.selectedSites = options.selectedSites
  // 冲突确认（D 批）：用户在 409 冲突清单上点了「仍要安装」后才带上，服务端才继续安装
  if (options?.acknowledgeConflicts === true) body.acknowledgeConflicts = true
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/install${qsStr}`,
    'POST',
    body,
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 真实回滚到历史版本（B-1）：服务端先移除新版独有站点再按目标清单安装，
 * 安装记录版本与实际内容一致；返回体含 rolledBackFrom/To 与 sitesRemoved。
 * 旧时间轴只调 install(version) 是假回滚——只新增不删除、版本号还撒谎。
 */
export async function rollbackPlugin(
  slug: string,
  version: string,
  identity?: string,
): Promise<PluginInstallResponse & { rolledBackFrom: string; rolledBackTo: string; sitesRemoved: number }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  trackPluginEvent('plugin_rollback_click', slug, effectiveIdentity)
  const qs = new URLSearchParams()
  qs.set('version', version)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/rollback?${qs.toString()}`,
    'POST',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 卸载插件：先记一次卸载点击埋点；默认同时移除插件带来的站点。
 * @param slug 插件标识
 * @param identity 匿名身份，缺省用当前身份
 * @param removeSites 是否同时移除站点，默认 true
 * @returns 卸载结果
 */
export async function uninstallPlugin(
  slug: string,
  identity?: string,
  removeSites = true,
): Promise<PluginUninstallResponse> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  trackPluginEvent('plugin_uninstall_click', slug, effectiveIdentity)
  const qs = new URLSearchParams()
  if (effectiveIdentity) qs.set('anonId', effectiveIdentity)
  if (removeSites) qs.set('removeSites', 'true')
  const qsStr = qs.toString() ? `?${qs.toString()}` : ''
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/uninstall${qsStr}`,
    'POST',
    { removeSites },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 禁用 / 启用已安装插件（D 批）：只停运行效果，不删数据、不降版本。
 * 返回体含 disabled（当前状态）与 changed（本次是否真的改了状态，幂等时为 false）。
 * 运行效果的同步停用/恢复由调用方按 kind 执行（见 installed 页：主题回落默认、
 * 搜索引擎注销注册，与卸载同机制；site-pack/preset 已导入内容保留原处）。
 */
export async function disablePlugin(
  slug: string,
  identity?: string,
): Promise<{ success: boolean; slug: string; version: string; disabled: boolean; disabledAt: number | null; changed: boolean }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/disable`,
    'POST',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 启用已安装的插件。
 * @param slug 插件标识
 * @param identity 匿名身份，缺省用当前身份
 * @returns 启用结果
 */
export async function enablePlugin(
  slug: string,
  identity?: string,
): Promise<{ success: boolean; slug: string; version: string; disabled: boolean; disabledAt: number | null; changed: boolean }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/enable`,
    'POST',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 给插件标星。
 * @param slug 插件标识
 * @param identity 匿名身份，缺省用当前身份
 * @returns 标星结果
 */
export async function starPlugin(
  slug: string,
  identity?: string,
): Promise<PluginStarResponse> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/star`,
    'POST',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 取消插件标星。
 * @param slug 插件标识
 * @param identity 匿名身份，缺省用当前身份
 * @returns 取消标星结果
 */
export async function unstarPlugin(
  slug: string,
  identity?: string,
): Promise<PluginStarResponse> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/star`,
    'DELETE',
    undefined,
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 举报插件：提交举报原因，返回累计举报数与是否去重。
 * @param slug 插件标识
 * @param reason 举报原因
 * @param identity 匿名身份，缺省用当前身份
 * @returns 举报结果
 */
export async function reportPlugin(
  slug: string,
  reason: string,
  identity?: string,
): Promise<{ success: boolean; reportCount: number; deduplicated?: boolean; message?: string }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/report`,
    'POST',
    { reason },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/* ------------------------------ 多版本历史与清单对比 ------------------------------ */

export interface HubPluginVersionItem {
  id: string
  version: string
  changelog?: string | null
  checksum: string
  publishedAt: number
  createdAt: number
}

export interface HubPluginVersionDetail {
  slug: string
  version: string
  manifest: any
  changelog?: string | null
  checksum: string
  publishedAt: number
  diffAgainstCurrent: any
}

/** 查询插件版本时间轴历史 */
export async function fetchPluginVersions(
  slug: string,
  onDegraded?: DegradedHandler,
): Promise<{ slug: string; versions: HubPluginVersionItem[] }> {
  // 404 不触发 onDegraded：插件真不存在时时间轴仍显示空态；其它失败才渲染失败态。
  try {
    return await getJson(`/api/plugins/${encodeURIComponent(slug)}/versions`)
  } catch (error) {
    if (!isNotFound(error)) notifyDegraded(onDegraded, error)
    return { slug, versions: [] }
  }
}

/** 查询特定历史版本的清单快照与对比 */
export async function fetchPluginVersionDetail(
  slug: string,
  version: string,
  onDegraded?: DegradedHandler,
): Promise<HubPluginVersionDetail | null> {
  return degrade<HubPluginVersionDetail | null>(
    null,
    () => getJson(`/api/plugins/${encodeURIComponent(slug)}/versions/${encodeURIComponent(version)}`),
    onDegraded,
  )
}

/* ------------------------------ 真实安装用户评价与评分 ------------------------------ */

export interface HubPluginReviewItem {
  id: string
  pluginId: string
  identity: string
  rating: number
  title?: string | null
  content?: string | null
  installedVersion: string
  status?: 'visible' | 'hidden' | string
  reportCount?: number
  moderationNote?: string | null
  moderatedAt?: number | null
  moderatedBy?: string | null
  /** 作者官方回复（仅插件作者可写；服务端按作者身份校验） */
  authorReply?: string | null
  authorRepliedAt?: number | null
  /** 被投「有用」的累计次数（P2-3） */
  helpfulCount: number
  /** 当前请求身份是否给这条评价投过「有用」（列表带 identity 时回填） */
  helpfulByMe?: boolean
  /** 评价作者当前是否仍处于活跃安装状态（B-3）：false = 发表时已验证安装，现已卸载 */
  installedNow?: boolean
  createdAt: number
  updatedAt: number
}

/** 评价列表排序（P2-3）：helpful = 有用票数倒序；newest = 最新；highest/lowest = 评分高/低优先 */
export type PluginReviewSort = 'helpful' | 'newest' | 'highest' | 'lowest'

export const PLUGIN_REVIEW_SORTS: Array<{ value: PluginReviewSort; label: string }> = [
  { value: 'helpful', label: '最有帮助' },
  { value: 'newest', label: '最新' },
  { value: 'highest', label: '评分最高' },
  { value: 'lowest', label: '评分最低' },
]

export interface HubPluginReviewsResponse {
  slug: string
  stats: {
    avgRating: number
    reviewCount: number
    ratingDistribution: Record<number, number>
  }
  myReview: HubPluginReviewItem | null
  items: HubPluginReviewItem[]
  total: number
  limit: number
  offset: number
  /** 服务端实际采用的排序（非法 sort 回落 newest 后回显，见路由层） */
  sort?: PluginReviewSort
}

/** 获取插件评价列表与大盘统计 */
export async function fetchPluginReviews(
  slug: string,
  params: { limit?: number; offset?: number; identity?: string; sort?: PluginReviewSort } = {},
  onDegraded?: DegradedHandler,
): Promise<HubPluginReviewsResponse> {
  const effectiveIdentity = params.identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  const sp = new URLSearchParams()
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  if (params.sort) sp.set('sort', params.sort)
  if (effectiveIdentity) sp.set('identity', effectiveIdentity)
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  // 404 不触发 onDegraded：插件真不存在时评价区仍显示空态；其它失败才渲染失败态。
  const fallback: HubPluginReviewsResponse = {
    slug,
    stats: { avgRating: 0, reviewCount: 0, ratingDistribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } },
    myReview: null,
    items: [],
    total: 0,
    limit: params.limit ?? 20,
    offset: params.offset ?? 0,
  }
  try {
    return await getJson(`/api/plugins/${encodeURIComponent(slug)}/reviews${qs}`)
  } catch (error) {
    if (!isNotFound(error)) notifyDegraded(onDegraded, error)
    return fallback
  }
}

/** 提交或修改评价（需活跃安装） */
export async function submitPluginReview(
  slug: string,
  input: { rating: number; title?: string; content?: string },
  identity?: string,
): Promise<{ ok: boolean; created: boolean; review: HubPluginReviewItem; stats: any }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/reviews`,
    'POST',
    { ...input, identity: effectiveIdentity },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 举报评价（进入治理队列，不自动隐藏） */
/** 作者官方回复评价 */
export async function replyPluginReview(
  slug: string,
  reviewId: string,
  reply: string,
  identity?: string,
): Promise<{ ok: boolean; review: HubPluginReviewItem }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  // B-2：旧客户端调的是 /api/plugins/reviews/:id/reply，服务端根本没有这条路由
  // （真实路由是 /api/plugins/:slug/reviews/:id/reply），作者回复永远 404。
  // 改为按 slug 调真实路由。
  // B2 包络统一后服务端回 {ok:true, review}（原 {success:true} 已废止）：
  // 类型与调用方判式都按 ok 对齐，判 success 会恒为 undefined（P1-1 旧错的新形态）。
  return sendJson<{ ok: boolean; review: HubPluginReviewItem }>(
    `/api/plugins/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(reviewId)}/reply`,
    'POST',
    { reply },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 评价「有用」投票切换（P2-3）：一人一票，再点即撤回；不能投自己的评价 */
export async function markPluginReviewHelpful(
  slug: string,
  reviewId: string,
  identity?: string,
): Promise<{ ok: boolean; helpful: boolean; helpfulCount: number; review: HubPluginReviewItem }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson<{ ok: boolean; helpful: boolean; helpfulCount: number; review: HubPluginReviewItem }>(
    `/api/plugins/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(reviewId)}/helpful`,
    'POST',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 删除自己的评价（B-3）：本人或管理员可删；服务端按身份 + actorKind 判定 */
export async function deletePluginReview(
  slug: string,
  reviewId: string,
  identity?: string,
): Promise<{ success: boolean; deleted: boolean; review: HubPluginReviewItem }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(reviewId)}`,
    'DELETE',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 举报一条插件评价：提交举报原因，返回累计举报数与是否去重。
 * @param slug 插件标识
 * @param reviewId 评价 id
 * @param reason 举报原因
 * @param identity 匿名身份，缺省用当前身份
 * @returns 举报结果
 */
export async function reportPluginReview(
  slug: string,
  reviewId: string,
  reason: string,
  identity?: string,
): Promise<{ ok: boolean; reportCount: number; deduplicated?: boolean }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(reviewId)}/report`,
    'POST',
    { reason },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/* ------------------------------ 治理 / 漏斗 / 短链 ------------------------------ */

interface HubPluginFunnelDay {
  date: string
  views: number
  installClicks: number
  installs: number
  uninstalls: number
  reports: number
}

export interface HubPluginFunnel {
  days: number
  totals: { views: number; installClicks: number; installs: number; uninstalls: number; reports: number }
  conversion: { viewToClick: number; clickToInstall: number; viewToInstall: number }
  series: HubPluginFunnelDay[]
  topInstalled: Array<{ slug: string; name: string; installCount: number }>
}

/**
 * 拉取插件转化漏斗：指定天数内的管理端漏斗数据；失败返回 null。
 * @param days 天数，默认 30
 * @param onDegraded 降级回调
 * @returns 漏斗数据或 null
 */
export async function fetchPluginFunnel(
  days = 30,
  onDegraded?: DegradedHandler,
): Promise<HubPluginFunnel | null> {
  return degrade<HubPluginFunnel | null>(
    null,
    () => getJson(`/api/admin/plugins/funnel?days=${days}`),
    onDegraded,
  )
}

export interface HubPluginGovernanceAlert {
  kind: 'pending_sla' | 'reported' | 'review_reported'
  slug: string
  name: string
  status: string
  detail: string
  value: number
  createdAt: number
}

/**
 * 拉取插件治理告警：管理端治理告警列表与生成时间；失败返回空告警。
 * @param onDegraded 降级回调
 * @returns 治理告警与生成时间
 */
export async function fetchPluginGovernance(
  onDegraded?: DegradedHandler,
): Promise<{ alerts: HubPluginGovernanceAlert[]; generatedAt: number }> {
  return degrade(
    { alerts: [] as HubPluginGovernanceAlert[], generatedAt: 0 },
    () => getJson('/api/admin/plugins/governance'),
    onDegraded,
  )
}

export interface HubAdminPluginReview extends HubPluginReviewItem {
  pluginSlug: string
  pluginName: string
  pluginKind: string
}

/**
 * 拉取管理端插件评价：按可见/隐藏状态筛选并分页；失败返回空列表。
 * @param params 状态与分页参数
 * @param onDegraded 降级回调
 * @returns 评价列表响应
 */
export async function fetchAdminPluginReviews(
  params: { status?: 'visible' | 'hidden'; limit?: number; offset?: number } = {},
  onDegraded?: DegradedHandler,
): Promise<{ items: HubAdminPluginReview[]; total: number; limit: number; offset: number }> {
  const sp = new URLSearchParams()
  if (params.status) sp.set('status', params.status)
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  return degrade(
    { items: [] as HubAdminPluginReview[], total: 0, limit: params.limit ?? 30, offset: params.offset ?? 0 },
    () => getJson(`/api/admin/plugin-reviews${qs}`),
    onDegraded,
  )
}

/**
 * 审核一条插件评价：隐藏或恢复，可附备注。
 * @param reviewId 评价 id
 * @param action 隐藏或恢复
 * @param note 备注
 * @returns 审核结果
 */
export async function moderatePluginReview(
  reviewId: string,
  action: 'hide' | 'restore',
  note?: string,
): Promise<{ ok: boolean; review: HubPluginReviewItem }> {
  return sendJson(`/api/admin/plugin-reviews/${encodeURIComponent(reviewId)}`, 'PATCH', { action, note })
}

/**
 * 设置插件是否精选及精选排序。
 * @param slug 插件标识
 * @param featured 是否精选
 * @param rank 精选排序，默认 0
 * @returns 设置结果
 */
export async function setPluginFeatured(
  slug: string,
  featured: boolean,
  rank = 0,
): Promise<{ ok: boolean; plugin: HubPluginItem }> {
  return sendJson(`/api/plugins/${encodeURIComponent(slug)}/featured`, 'PATCH', { featured, rank })
}

/** 创建分享短链（只允许 /marketplace/ 目标） */
export async function createPluginShortLink(
  slug: string,
  options: { install?: boolean } = {},
): Promise<{ success: boolean; code: string; path: string; target: string }> {
  return sendJson('/api/shortlinks', 'POST', { slug, install: options.install === true })
}

/**
 * 按目标路径创建分享短链（`POST /api/shortlinks` 的 `{ target }` 形态）。
 *
 * 与 createPluginShortLink 的唯一区别是目标由调用方直接给：DIY 分享要缩的
 * 是首页 `#diy=` 链接（`<pathname>#diy=<base64>`），没有插件 slug 可传。
 * 目标口径仍由中枢把关（路由 + 入库两层 `isInternalShortLinkTarget`）：
 * 今天只认 `/marketplace/` 内、≤500 字符的目标，首页 `#diy=` 目标会被 400
 * 拒掉——调用方（home-diy-io 的 requestDiyShareShortLink）必须把 400 翻成
 * `unsupported-target` 并回退到完整链接，绝不能替用户编一个短链出来。
 * 中枢放开首页目标的那天，这里的调用不用改，短链自动生效。
 */
export async function createShortLinkForTarget(
  target: string,
): Promise<{ success: boolean; code: string; path: string; target: string }> {
  return sendJson('/api/shortlinks', 'POST', { target })
}

/** 插件漏斗埋点：浏览 / 安装点击 / 卸载点击 / 分享（fire-and-forget，不阻塞 UI） */
export function trackPluginEvent(
  kind: 'plugin_view' | 'plugin_install_click' | 'plugin_uninstall_click' | 'plugin_rollback_click' | 'plugin_share',
  slug: string,
  identity?: string,
): void {
  if (typeof window === 'undefined') return
  const body = JSON.stringify({ kind, pluginSlug: slug, anonId: identity || getIdentity() })
  // 必须走同源代理前缀 /api/hub/*；裸 /api/events 在 Next 应用里没有对应路由
  const url = hubUrl('/api/events')
  try {
    if (navigator.sendBeacon) {
      // 返回 false 表示载荷被浏览器丢弃（配额/大小），不能当成功；落到下面的 fetch 兜底。
      if (navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))) return
    }
  } catch {
    // 落到 fetch 兜底
  }
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => {
    // 埋点数据上报失败静默忽略，绝不阻塞或影响主流程体验
    return undefined
  })
}

/**
 * 云端金库漏斗（首页 DIY）埋点的事件字典。
 *
 * 数组是唯一的声明处，类型从它派生 —— 这样守卫测试既能在运行期跟服务端白名单逐字对，
 * 也不会有「类型加了一个值、数组忘了加」这种两边各自漂移的空间。
 *
 * kind / outcome 必须与 telemetry.ts 的 EVENT_KINDS / EVENT_OUTCOMES 逐字一致：
 * 那里是白名单（不在名单里的 kind 直接 400），分支不拆成多个 kind，
 * 同一行为的不同结局用 outcome + code 表达，漏斗才连得上。
 *
 * code 有界且不含任何内容信息 —— 金库是端侧零知识加密，
 * 任何「顺手带上的字段」都会把隐私承诺变成口头承诺；服务端只限长度（max 32），
 * 这里的联合类型才是编译期那道闸。
 */
export const VAULT_TELEMETRY_KINDS = ['vault_status', 'vault_sync', 'vault_pull', 'vault_delete'] as const

export const VAULT_TELEMETRY_OUTCOMES = [
  'success',
  'failed',
  'conflict',
  'empty',
  'deleted',
  'absent',
  'no_identity',
] as const

export const VAULT_RESULT_CODES = [
  'has_vault',
  'no_vault',
  'check_failed',
  'vault_cleared',
  'version_conflict',
  'hub_error',
  'encrypt_failed',
  'decrypt_failed',
  'passphrase_rejected',
  'invalid_cipher_package',
  'validation_failed',
  'invalid_json',
  'no_identity',
  'version_unknown',
] as const

type VaultTelemetryKind = (typeof VAULT_TELEMETRY_KINDS)[number]
export type VaultTelemetryOutcome = (typeof VAULT_TELEMETRY_OUTCOMES)[number]
export type VaultResultCode = (typeof VAULT_RESULT_CODES)[number]

/** 运行期词表视图，供守卫测试逐项与服务端白名单比对 */
export const vaultTelemetryVocabulary = {
  kinds: VAULT_TELEMETRY_KINDS,
  outcomes: VAULT_TELEMETRY_OUTCOMES,
  codes: VAULT_RESULT_CODES,
}

// 上报金库遥测事件：服务端渲染时无操作，埋点失败静默不影响金库操作本身
export function trackVaultEvent(
  kind: VaultTelemetryKind,
  outcome: VaultTelemetryOutcome,
  code?: VaultResultCode,
): void {
  if (typeof window === 'undefined') return
  const identity = getIdentity()
  const body = JSON.stringify({ kind, outcome, ...(code ? { code } : {}), anonId: identity })
  try {
    // 身份优先走 header（shared.ts 的 identityOf 是 Header 优先、body 回退）；
    // 金库动作不是页面卸载，用 fetch(keepalive) 比 sendBeacon 更能带上 header。
    void fetch(hubUrl('/api/events'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...anonHeaders(identity) },
      body,
      keepalive: true,
    }).catch(() => {
      // 埋点失败绝不冒泡：金库操作本身已经成功/失败，这一层不改变任何事实
    })
  } catch {
    // 构造请求即失败（极端环境）：静默，与 reportClick / trackPluginEvent 同口径
  }
}

/**
 * DIY 入口漏斗埋点已抽到独立模块（首屏瘦身）：保留 re-export，
 * 既有从 '@/lib/navhub-api' import 的调用方与测试一行不改即可继续工作。
 */
export { DIY_TELEMETRY_KINDS, diyTelemetryVocabulary, trackDiyEvent } from './diy-telemetry'
export type { DiyTelemetryKind } from './diy-telemetry'

/**
 * 「本机偏好 → 云端」交接的埋点字典（run45）。
 *
 * 只有被尝试过的交接才上报：云端已经有行是正常运行时，每次都发会把漏斗
 * 分母灌成噪声、也违反自己的遥测最小化承诺。
 * kind / outcome 同样必须与 telemetry.ts 的白名单逐字一致（不在名单里的 kind 直接 400）。
 */
export const SETTINGS_HANDOFF_TELEMETRY_KINDS = ['settings_handoff'] as const

export const SETTINGS_HANDOFF_TELEMETRY_OUTCOMES = ['success', 'failed'] as const

/** 失败成因：断网（请求没发出去）与中枢非 2xx 是两种纠正动作，不能同形 */
export const SETTINGS_HANDOFF_CODES = ['network_unavailable', 'hub_error'] as const

type SettingsHandoffTelemetryKind = (typeof SETTINGS_HANDOFF_TELEMETRY_KINDS)[number]
type SettingsHandoffTelemetryOutcome = (typeof SETTINGS_HANDOFF_TELEMETRY_OUTCOMES)[number]
type SettingsHandoffCode = (typeof SETTINGS_HANDOFF_CODES)[number]

/** 运行期词表视图，供守卫测试与服务端白名单逐项比对 */
export const settingsHandoffTelemetryVocabulary = {
  kinds: SETTINGS_HANDOFF_TELEMETRY_KINDS,
  outcomes: SETTINGS_HANDOFF_TELEMETRY_OUTCOMES,
  codes: SETTINGS_HANDOFF_CODES,
}

// 上报设置交接遥测事件：服务端渲染时无操作，埋点失败静默不影响交接本身
export function trackSettingsHandoffEvent(
  outcome: SettingsHandoffTelemetryOutcome,
  code?: SettingsHandoffCode,
): void {
  if (typeof window === 'undefined') return
  const identity = getIdentity()
  const body = JSON.stringify({
    kind: 'settings_handoff' as SettingsHandoffTelemetryKind,
    outcome,
    ...(code ? { code } : {}),
    anonId: identity,
  })
  try {
    void fetch(hubUrl('/api/events'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...anonHeaders(identity) },
      body,
      keepalive: true,
    }).catch(() => {
      // 埋点失败不改变交接事实（同 trackVaultEvent 口径）
    })
  } catch {
    // 静默
  }
}

/** 任意清单比对接口 */
export async function diffPluginManifestsApi(
  baseManifest: unknown,
  targetManifest: unknown,
): Promise<{ ok: boolean; diff: any }> {
  return sendJson('/api/plugins/diff', 'POST', { baseManifest, targetManifest })
}

/** 插件链接健康度并发体检 */
export async function checkPluginUrls(
  urls: string[],
): Promise<{
  success: boolean
  total: number
  okCount: number
  failedCount: number
  results: Array<{ url: string; ok: boolean; status: number; error?: string }>
}> {
  return sendJson('/api/plugins/check-urls', 'POST', { urls })
}

/* ------------------------------ AI 模型配置 ------------------------------ */

export type HubJsonMode = 'auto' | 'response_format' | 'prompt'

/** 备用模型视图（密钥只回显掩码） */
interface HubLlmFallbackView {
  id: string
  enabled: boolean
  name: string
  baseUrl: string
  model: string
  hasApiKey: boolean
  apiKeyMasked: string
  timeoutMs: number
  temperature: number
  maxTokens: number
  jsonMode: HubJsonMode
  allowPrivateNetwork: boolean
  thinking?: boolean
}

/** 系统级模型配置视图（密钥只回显掩码） */
interface HubLlmConfigView {
  configured: boolean
  source: 'db' | 'env' | 'default'
  enabled: boolean
  name: string
  baseUrl: string
  model: string
  hasApiKey: boolean
  apiKeyMasked: string
  timeoutMs: number
  temperature: number
  maxTokens: number
  jsonMode: HubJsonMode
  allowPrivateNetwork: boolean
  thinking?: boolean
  /** 观测大盘折算花费的单价（¥/1K token）；0 = 未配置，大盘写「未配置单价」 */
  costPer1kTokensRmb?: number
  fallbacks: HubLlmFallbackView[]
  updatedAt: number | null
  updatedBy: string | null
  effective?: { source: 'system' | 'env' | 'default'; name: string; model: string; baseUrl: string }
}

/** 用户级模型配置视图 */
export interface HubUserLlmConfigView {
  configured: boolean
  enabled: boolean
  name: string
  baseUrl: string
  model: string
  hasApiKey: boolean
  apiKeyMasked: string
  timeoutMs: number
  temperature: number
  maxTokens: number
  jsonMode: HubJsonMode
  thinking?: boolean
  updatedAt: number | null
  system: { source: 'db' | 'env' | 'default'; name: string; model: string }
  effective?: { source: 'user' | 'system' | 'env' | 'default'; name: string; model: string; baseUrl: string }
}

interface HubLlmFallbackInput {
  /** 沿用已存密钥时必传（与后端 fallbacks[].id 对应） */
  id?: string
  enabled?: boolean
  name?: string
  baseUrl: string
  model: string
  apiKey?: string
  timeoutMs?: number
  temperature?: number
  maxTokens?: number
  jsonMode?: HubJsonMode
  allowPrivateNetwork?: boolean
}

interface HubLlmConfigInput {
  enabled?: boolean
  name?: string
  baseUrl: string
  model: string
  /** 省略 = 保持原密钥；空串 = 清除；非空 = 覆盖 */
  apiKey?: string
  timeoutMs?: number
  temperature?: number
  maxTokens?: number
  jsonMode?: HubJsonMode
  allowPrivateNetwork?: boolean
  /** 观测大盘折算花费的单价（¥/1K token）；填 0 = 清除，大盘回落到「未配置单价」 */
  costPer1kTokensRmb?: number
  /** 备用模型池（整表替换；最多 3 个） */
  fallbacks?: HubLlmFallbackInput[]
}

export interface HubLlmTestResult {
  ok: boolean
  latencyMs: number
  model: string
  replyPreview: string
  error?: string
  code?: string
  status?: number
}

export interface HubAdminLlmConfigResponse {
  config: HubLlmConfigView
  effective: { source: 'user' | 'system' | 'env' | 'default'; name?: string; model: string; hasApiKey: boolean }
}

/**
 * 拉取管理端 AI 配置。
 * @returns 管理端 AI 配置响应
 */
export async function fetchAdminLlmConfig(): Promise<HubAdminLlmConfigResponse> {
  return getJson('/api/admin/ai/config')
}

/* ------------------------- 富化结果字段级审核 ------------------------- */

/**
 * `/api/enrich` 的字段级来源（AI-4c）。
 *
 * 为什么不直接写 `Partial<EnrichmentResult>`：web 侧没有 @navhub/core 的运行时
 * 依赖，类型也不能从 apps/api 拉进来；这里只声明审核界面实际消费的子集。
 * 「字段名必须与中枢一致」由 test/enrich-review.test.ts 的契约守卫钉住
 * （读 apps/api/src/enrich-fields.ts 的 ENRICH_FIELD_KEYS 做比对）。
 */
export type EnrichFieldSource = 'llm' | 'scraped' | 'heuristic' | 'missing'

export interface HubEnrichField<T> {
  value: T
  source: EnrichFieldSource
  note?: string
}

export interface HubEnrichmentFields {
  title: HubEnrichField<string>
  description: HubEnrichField<string>
  tags: HubEnrichField<string[]>
  category: HubEnrichField<string | null>
  icon: HubEnrichField<string | null>
}

export interface HubEnrichPreview {
  url: string
  httpStatus: number | null
  title: string
  description: string
  tags: string[]
  keywords: string[]
  suggestedCategory: string
  suggestedFacets: unknown[]
  suggestedRelations: unknown[]
  // P3-10：顶层 iconUrl 已去掉——它与 fields.icon.value 恒等（中枢同源），
  // UI 只读 fields.icon 渲染图标；服务端仍返回该键，客户端忽略，不影响 API 侧 favicon 逻辑。
  imageUrl: string | null
  lang: string | null
  provenance: 'llm' | 'heuristic'
  fields: HubEnrichmentFields
  warnings: string[]
  /** 额度到顶时中枢只做抓取，不调模型 */
  aiSkipped?: 'quota'
}

/** 解析一个 URL：抓取 +（可用时）AI 归纳，回传逐字段来源。会真实抓取目标站。 */
export async function enrichSitePreview(url: string): Promise<HubEnrichPreview> {
  return sendJson('/api/enrich', 'POST', { url })
}

interface ReviewedSiteDraft {
  url: string
  title: string
  categoryId: string
  description?: string
  tags?: string[]
  iconKey?: string
}

/** 按审核结果直接建站（不带 enrich:true —— 不再二次调用模型/抓取） */
export async function createSiteFromReview(draft: ReviewedSiteDraft): Promise<HubSite> {
  return sendJson('/api/sites', 'POST', draft)
}


/**
 * 保存管理端 AI 配置。
 * @param input AI 配置输入
 * @returns 保存后的配置视图
 */
export async function saveAdminLlmConfig(input: HubLlmConfigInput): Promise<{ config: HubLlmConfigView }> {
  return sendJson('/api/admin/ai/config', 'PUT', input)
}

/**
 * 重置管理端 AI 配置为默认值。
 * @returns 重置后的配置视图
 */
export async function resetAdminLlmConfig(): Promise<{ config: HubLlmConfigView }> {
  return sendJson('/api/admin/ai/config/reset', 'POST', {})
}

/**
 * 测试管理端 AI 配置：用给定配置跑一次连通性测试。
 * @param input 待测试的 AI 配置
 * @returns 测试结果
 */
export async function testAdminLlmConfig(input: HubLlmConfigInput): Promise<{ result: HubLlmTestResult }> {
  return sendJson('/api/admin/ai/config/test', 'POST', input)
}

// 生成匿名身份请求头
function identityHeaders(identity: string): Record<string, string> {
  return { 'X-Navhub-Anon-Id': identity }
}

/**
 * 拉取用户自己的 AI 配置。
 * @param identity 匿名身份
 * @returns 用户 AI 配置视图
 */
export async function fetchUserLlmConfig(identity: string): Promise<{ config: HubUserLlmConfigView }> {
  return getJson(
    '/api/user/ai/config',
    undefined,
    identityHeaders(identity),
  )
}

/**
 * 保存用户自己的 AI 配置。
 * @param identity 匿名身份
 * @param input AI 配置输入
 * @returns 保存后的配置视图
 */
export async function saveUserLlmConfig(
  identity: string,
  input: HubLlmConfigInput,
): Promise<{ config: HubUserLlmConfigView }> {
  return sendJson(
    '/api/user/ai/config',
    'PUT',
    input,
    undefined,
    identityHeaders(identity),
  )
}

/**
 * 删除用户自己的 AI 配置。
 * @param identity 匿名身份
 * @returns 删除后的配置视图
 */
export async function deleteUserLlmConfig(identity: string): Promise<{ config: HubUserLlmConfigView }> {
  return sendJson(
    '/api/user/ai/config',
    'DELETE',
    undefined,
    undefined,
    identityHeaders(identity),
  )
}

/**
 * 测试用户自己的 AI 配置：用给定配置跑一次连通性测试。
 * @param identity 匿名身份
 * @param input 待测试的 AI 配置
 * @returns 测试结果
 */
export async function testUserLlmConfig(
  identity: string,
  input: HubLlmConfigInput,
): Promise<{ result: HubLlmTestResult }> {
  return sendJson(
    '/api/user/ai/config/test',
    'POST',
    input,
    undefined,
    identityHeaders(identity),
  )
}

interface HubAiChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface HubAiChatResult {
  reply: string
  reasoningContent?: string
  model: string
  source: 'user' | 'system' | 'env' | 'default'
  usage: { promptTokens: number; completionTokens: number; totalTokens: number }
  latencyMs: number
}

/** 个人试聊与 Copilot 问答：按解析链（个人 → 系统 → 环境，含备用池）调用模型 */
export async function chatWithUserLlm(
  identity: string,
  messages: HubAiChatMessage[],
  maxTokens?: number,
  context?: { activeTab?: string; categories?: string[] },
  thinking?: boolean,
): Promise<HubAiChatResult> {
  return sendJson(
    '/api/user/ai/chat',
    'POST',
    {
      messages,
      ...(maxTokens ? { maxTokens } : {}),
      ...(context ? { context } : {}),
      ...(thinking !== undefined ? { thinking } : {}),
    },
    undefined,
    identityHeaders(identity),
  )
}

export interface HubAiCanvasGenerateResult {
  success: boolean
  layout: {
    version: number
    updatedAt: number
    title: string
    description?: string
    rationale?: string
    widgets: Array<{
      id: string
      type: string
      customTitle?: string
      colSpan: number
      rowSpan: number
      config: Record<string, unknown>
      createdAt: number
    }>
  }
  model: string
  latencyMs: number
  /**
   * 模型规划了但本部署没有对应卡片的模块类型（已丢弃、不会出现在 layout.widgets 里）。
   * 后端只返回这个字段时前端必须说出来：否则用户只会觉得「AI 少给我排了几张卡」。
   */
  droppedTypes?: string[]
  /**
   * true = 模型这次没给出任何合法模块，layout 是系统保底布局。
   * 前端必须据此标注「未按原规划生成」，不能把它当成模型规划的结果展示。
   */
  fallbackUsed?: boolean
  /** 逐条改动台账（跨度夹紧 / 配置回退 / 非法字段丢弃）；后端最多随响应给 20 条 */
  canvasIssues?: Array<{
    index: number
    type: string
    field: string
    key: string
    message: string
    action: string
  }>
  /** 台账总条数（可能大于 canvasIssues 的长度） */
  canvasIssueTotal?: number
}

/** 一句话自然语言规划并生成模块化工作台画布 */
export async function generateAiCanvas(
  identity: string,
  prompt: string,
  categories?: string[],
): Promise<HubAiCanvasGenerateResult> {
  return sendJson(
    '/api/user/ai/canvas/generate',
    'POST',
    { prompt, ...(categories ? { categories } : {}) },
    undefined,
    identityHeaders(identity),
  )
}

/* ------------------------------ Wayback 时间机器自愈 ------------------------------ */

interface HubWaybackInfo {
  ok: boolean
  siteId: string
  url: string
  snapshot: {
    available: boolean
    url?: string
    timestamp?: string
    status?: number
  }
  recoveryUrl: string
  saveUrl: string
  error?: string
}

interface HubWaybackHealResult {
  ok: boolean
  healed: boolean
  site?: HubSite
  recoveryUrl?: string
  saveUrl?: string
  snapshot?: {
    available: boolean
    url?: string
    timestamp?: string
    status?: number
  }
  message?: string
  error?: string
}

/** 查询站点的 Wayback 历史归档快照 */
export async function fetchSiteWayback(siteId: string): Promise<HubWaybackInfo> {
  return getJson<HubWaybackInfo>(`/api/sites/${encodeURIComponent(siteId)}/wayback`)
}

/** 一键自愈死链站点为 Wayback Machine 历史快照镜像 */
export async function healSiteWayback(
  siteId: string,
  options: { replaceUrl?: boolean; markActive?: boolean } = { replaceUrl: true, markActive: true }
): Promise<HubWaybackHealResult> {
  return sendJson<HubWaybackHealResult>(`/api/sites/${encodeURIComponent(siteId)}/wayback/heal`, 'POST', options)
}

/* ------------------------------ 开放生态 2.0: Taps 远程订阅源 & 安全审计 ------------------------------ */

/** 管理面订阅源条目：形状取生成契约（GET /api/plugins/taps） */
export type HubPluginTap = PluginTapsResponse['items'][number]
/** 公开面订阅源条目：没有 url（凭据不外发），不能与管理面条目混为一谈 */
export type HubPublicPluginTap = PublicPluginTapsResponse['items'][number]

export interface HubPluginAuditReport {
  slug: string
  score: number
  level: 'safe' | 'low_risk' | 'medium_risk' | 'high_risk'
  verifiedAuthor: boolean
  checks: Array<{
    name: string
    passed: boolean
    detail: string
    /** 这一项本次根本没跑：不等于通过，也不等于失败 */
    skipped?: boolean
  }>
  auditedAt: number
  decision?: 'approve' | 'reject' | 'pending_review'
  aiRationale?: string
  /**
   * null = 该维度未测量；0 = 测了且不及格。渲染时两者必须分开，
   * 否则「AI 没审」会被显示成「合规 0 分」这种更吓人的假信息。
   */
  dimensionScores?: {
    security: number
    availability: number | null
    compliance: number | null
    relevance: number | null
  }
  linkSurvivalRate?: number | null
  suggestions?: string[]
  model?: string
  /** 模型是否真的给出了合规/相关性结论 */
  llmReviewed?: boolean
  /** 模型审理被跳过的原因；not_audited = 这份报告只有静态清单 */
  reviewSkipped?: 'quota' | 'unconfigured' | 'error' | 'not_audited' | null
  /** 分数口径：full=四维齐全；static_plus_probe=模型缺席；static_only=连探活也没跑 */
  scoreBasis?: 'full' | 'static_plus_probe' | 'static_only'
  quota?: {
    scope: string
    metric: string
    limit: number
    used: number
    retryAfterSeconds: number
  } | null
}

/** 精选推荐源条目：形状取生成契约的 featuredTaps */
export type HubFeaturedTapItem = PluginTapsResponse['featuredTaps'][number]

export interface HubSeedCatalogStatus {
  ok: boolean
  catalogVersion: string
  totalCatalog: number
  missingCount: number
  needUpdateCount: number
  upToDateCount: number
  hasAvailableUpdates: boolean
}

export interface HubSeedSyncResult {
  ok: boolean
  summary: {
    total: number
    added: number
    updated: number
    upToDate: number
    failed: number
  }
  details: Array<{
    slug: string
    action: "added" | "updated" | "up_to_date" | "failed"
    version: string
    error?: string
  }>
  syncedAt: number
}

/** 获取已配置的远程插件市场订阅源列表（附带官方推荐源；管理面才带 url） */
export async function fetchPluginTaps(): Promise<PluginTapsResponse> {
  return getJson<PluginTapsResponse>('/api/plugins/taps')
}

/** 公开获取可读的 Taps 与官方推荐精选源（不依赖管理员权限；条目不含 url） */
export async function fetchPublicPluginTaps(): Promise<PublicPluginTapsResponse> {
  return getJson<PublicPluginTapsResponse>('/api/plugins/taps/public')
}

/** 获取官方插件资源库同步状态 */
export async function fetchOfficialSeedStatus(): Promise<HubSeedCatalogStatus> {
  return getJson<HubSeedCatalogStatus>('/api/admin/plugins/seed-status')
}

/** 插件同步任务的状态快照（GET .../status/:jobId，与 backup 的状态端点同形） */
interface HubPluginSyncJobStatus<T> {
  jobId: string
  status: string
  progress: { done: number; total: number }
  error: string | null
  retryAfterMs: number | null
  result: T | null
}

/**
 * 轮询插件同步任务直到终态（B3 异步化）。
 *
 * 服务端 POST 只入队（202 + statusUrl），结果在状态端点。轮询间隔由服务端
 * 指挥（retryAfterMs，取不到用 2 秒）；10 分钟上限——到点抛错转后台，
 * 任务在服务端继续跑，回来还能看（与备份恢复页的轮询同款口径）。
 */
async function pollPluginSyncJob<T>(statusUrl: string, label: string): Promise<T> {
  const deadline = Date.now() + 10 * 60 * 1000
  for (;;) {
    if (Date.now() > deadline) {
      throw new Error(`${label}已转为后台运行（超过 10 分钟仍未结束），任务不受影响，稍后可到任务管理查看结果`)
    }
    const st = await getJson<HubPluginSyncJobStatus<T>>(statusUrl)
    if (st.status === 'done') {
      if (!st.result) throw new Error(`${label}已完成但未返回结果`)
      return st.result
    }
    if (st.status === 'failed') {
      throw new Error(st.error || `${label}失败`)
    }
    if (st.status === 'cancelled') {
      throw new Error(`${label}已取消`)
    }
    const delay = Number(st.retryAfterMs)
    await new Promise((resolve) => setTimeout(resolve, Number.isFinite(delay) && delay > 0 ? delay : 2000))
  }
}

/**
 * 一键增量无损同步官方最新插件资源库。
 *
 * B3 异步化：POST 只入队（202），这里轮询状态端点到终态再返回结果——
 * 调用方（管理页的「同步完成」toast 与结果弹窗）看到的仍是旧的同步结果体，
 * 只是等待过程从「一个长请求」变成了「入队 + 轮询」。
 */
export async function syncOfficialSeedCatalog(): Promise<HubSeedSyncResult> {
  const queued = await sendJson<{ ok: boolean; jobId: string; statusUrl: string }>(
    '/api/admin/plugins/seed-sync',
    'POST',
  )
  return pollPluginSyncJob<HubSeedSyncResult>(queued.statusUrl, '官方资源同步')
}

/** 添加远程插件市场订阅源 */
export async function addPluginTap(data: {
  name: string
  url: string
  description?: string
}): Promise<{ ok: boolean; tap: HubPluginTap }> {
  return sendJson<{ ok: boolean; tap: HubPluginTap }>('/api/plugins/taps', 'POST', data)
}

/** 删除指定的远程插件市场订阅源 */
export async function deletePluginTap(id: string): Promise<{ ok: boolean }> {
  return sendJson<{ ok: boolean }>(`/api/plugins/taps/${encodeURIComponent(id)}`, 'DELETE')
}

/** 同步指定的远程插件市场订阅源 */
export interface PluginTapSyncResult {
  ok: boolean
  /** 订阅源清单里的条目总数 */
  fetchedCount: number
  /** 真正进入处理流程的条数（被 importCap 截断时小于 fetchedCount） */
  processedCount: number
  importedCount: number
  /** 远程版本更新同步条数 */
  updatedCount?: number
  /** 市场里已有同名插件：本源这次没有新增 */
  skippedDuplicate: number
  /** 清单校验不通过被拒收 */
  rejectedInvalid: number
  /** 校验通过但写库失败 */
  failedWrite: number
  truncated: boolean
  importCap: number
  tap: HubPluginTap
}

/**
 * 同步一次插件点击记录：把点击事件同步到中枢。
 * B3 异步化：POST 只入队（202），内部轮询状态端点到终态再返回结果。
 * @param id 点击记录 id
 * @returns 同步结果
 */
export async function syncPluginTap(id: string): Promise<PluginTapSyncResult> {
  const queued = await sendJson<{ ok: boolean; jobId: string; statusUrl: string }>(
    `/api/plugins/taps/${encodeURIComponent(id)}/sync`,
    'POST',
  )
  return pollPluginSyncJob<PluginTapSyncResult>(queued.statusUrl, '订阅源同步')
}

/** 获取插件的全自动代码与外链安全扫描报告 */
export async function fetchPluginAudit(slug: string): Promise<{ ok: boolean; report: HubPluginAuditReport }> {
  return getJson<{ ok: boolean; report: HubPluginAuditReport }>(`/api/plugins/${encodeURIComponent(slug)}/audit`)
}

/* ------------------------------------------------------------------ *
 * Phase 4: AI 效能与 Token 遥测大盘 (AI Observability)
 * ------------------------------------------------------------------ */

interface HubAiScenarioStat {
  scenario: string
  name: string
  count: number
  tokens: number
  avgLatencyMs: number
  errorCalls?: number
  /** 场景成本（元）；窗口内该场景一条带单价的调用都没有时为 null，不是 0 */
  costRmb?: number | null
  pricedCalls?: number
}

/** 分模型读数：多模型/备用池下成本与失败率必须能拆开看 */
interface HubAiModelStat {
  model: string
  count: number
  tokens: number
  errorCalls: number
  costRmb: number | null
  pricedCalls: number
}

/** 成本覆盖率：有多少调用带了调用时单价快照、覆盖多少 token */
interface HubAiCostCoverage {
  totalCalls: number
  pricedCalls: number
  unpricedCalls: number
  totalTokens: number
  pricedTokens: number
}

/** 画布生成质量（首过率）：来自 canvas_generate 事件 */
interface HubAiCanvasQuality {
  windowDays: number
  generations: number
  cleanGenerations: number
  fallbackGenerations: number
  droppedWidgets: number
  /** cleanGenerations / generations；无样本时为 null */
  firstPassRate: number | null
}

interface HubAiHourlyTrendPoint {
  time: string
  calls: number
  tokens: number
  latencyMs: number
}

interface HubAiInvocationLog {
  id: string
  timestamp: number
  scenario: string
  model: string
  source: string
  latencyMs: number
  tokens: number
  promptTokens?: number
  completionTokens?: number
  status: 'success' | 'error'
  error?: string
}

/** 额度档位的一根计量条：limit=0 表示该档未启用 */
export interface HubAiQuotaMeter {
  limit: number
  /** null = 这一档整体用量测不出来（单身份档是按人分别限的，合并总数无意义） */
  used: number | null
}

/** 24 小时滚动额度闸门的实时状态，来自主中枢配置与 llm_usage 明细 */
interface HubAiQuotaSnapshot {
  windowHours: number
  identity: { calls: HubAiQuotaMeter; tokens: HubAiQuotaMeter }
  anonymous: { calls: HubAiQuotaMeter; tokens: HubAiQuotaMeter }
  system: { calls: HubAiQuotaMeter; tokens: HubAiQuotaMeter }
}

interface HubAiDailyModelPoint {
  model: string
  calls: number
  tokens: number
  /** 该模型当日已知成本（元）；无价快照为 null，绝不折算成 0 */
  costRmb: number | null
}

/** 按本地自然日分桶：日堆叠柱 + 累计花费线的数据源（day 为 YYYY-MM-DD，升序） */
export interface HubAiDailyTrendPoint {
  day: string
  calls: number
  tokens: number
  errorCalls: number
  /** 当日已知成本合计；一条带价调用都没有时为 null */
  costRmb: number | null
  pricedCalls: number
  models: HubAiDailyModelPoint[]
}

export interface HubAiObservabilityResponse {
  hasData?: boolean
  window: string
  totalCalls: number
  successCalls: number
  errorCalls: number
  thinkingCalls?: number
  successRate: number
  avgLatencyMs: number
  p95LatencyMs: number
  totalTokens: number
  promptTokens: number
  completionTokens: number
  /**
   * 只有在管理端显式配了 `NAVHUB_LLM_COST_PER_1K_TOKENS` 时才有数值。
   * 以前这里无条件按一个凭空写的单价折算，面板上的 ¥ 数不可信也不可变。
   */
  estimatedCostRmb: number | null
  costUnitPriceRmb?: number | null
  /**
   * 成本口径：
   *   - snapshot：调用时按「分模型单价簿」快照折算的合计（首选）；
   *   - legacy：没有快照时用旧版单一价 × 全部 token 的近似估算；
   *   - none：两档都未配置，estimatedCostRmb 为 null。
   */
  costSource?: 'snapshot' | 'legacy' | 'none'
  costCoverage?: HubAiCostCoverage | null
  canvasQuality?: HubAiCanvasQuality | null
  /** 当前真正生效的模型名；没配到就回 null，由界面写「未采集到模型名」 */
  activeModel: string | null
  quota?: HubAiQuotaSnapshot | null
  byScenario: HubAiScenarioStat[]
  byModel?: HubAiModelStat[]
  hourlyTrend: HubAiHourlyTrendPoint[]
  /** 按本地自然日×模型分桶（日堆叠柱 + 累计花费线）；旧中枢不返回时为 undefined */
  dailyTrend?: HubAiDailyTrendPoint[]
  /** 明细样本被截断：日柱/分位数只反映最近一批样本，与窗口合计对不上 */
  truncated?: boolean
  recentLogs: HubAiInvocationLog[]
}

/**
 * 拉取管理端 AI 可观测数据：指定时间窗口内的 AI 调用观测。
 * @param window 时间窗口，默认 '24h'
 * @returns AI 可观测响应
 */
export async function fetchAdminAiObservability(window = '24h'): Promise<HubAiObservabilityResponse> {
  return getJson<HubAiObservabilityResponse>(`/api/admin/ai/observability?window=${encodeURIComponent(window)}`)
}

/* ------------------------------------------------------------------ *
 * 分模型单价簿（¥/1K tokens，输入/输出分开）
 * ------------------------------------------------------------------ */

export interface HubLlmModelPrice {
  model: string
  promptPer1kRmb: number
  completionPer1kRmb: number
  updatedAt: number
}

interface HubAdminAiPricesResponse {
  prices: HubLlmModelPrice[]
  /** 旧版单一价：单价簿没命中的模型回落到它；null = 未配置 */
  legacyUnitPriceRmb: number | null
}

/**
 * 拉取管理端 AI 价格配置。
 * @returns 管理端 AI 价格响应
 */
export async function fetchAdminAiPrices(): Promise<HubAdminAiPricesResponse> {
  return getJson<HubAdminAiPricesResponse>('/api/admin/ai/prices')
}

/** 全量替换单价簿（PUT 语义：缺席的模型会被删除） */
export async function saveAdminAiPrices(
  items: Array<{ model: string; promptPer1kRmb: number; completionPer1kRmb: number }>,
): Promise<HubAdminAiPricesResponse> {
  return sendJson<HubAdminAiPricesResponse>('/api/admin/ai/prices', 'PUT', { items })
}

/* ------------------------------------------------------------------ *
 * Phase 4: 多租户团队空间与 RBAC 权限规范 (Workspaces & RBAC)
 * ------------------------------------------------------------------ */

export type HubWorkspaceRole = 'owner' | 'maintainer' | 'member' | 'viewer'
export type HubWorkspaceType = 'personal' | 'team'

export interface HubWorkspace {
  id: string
  name: string
  slug: string
  description?: string
  type: HubWorkspaceType
  role: HubWorkspaceRole
  icon?: string
  memberCount: number
  isDefault?: boolean
  createdAt: number
  updatedAt: number
}

export interface HubWorkspaceMember {
  userId: string
  username: string
  role: HubWorkspaceRole
  joinedAt: number
  avatar?: string
  email?: string
}

let inflightWorkspaces: Promise<{ ok: boolean; items: HubWorkspace[] }> | null = null

/**
 * 拉取工作区列表：并发请求复用同一在途请求，完成后清掉。
 * @returns 工作区列表响应
 */
export async function fetchWorkspaces(): Promise<{ ok: boolean; items: HubWorkspace[] }> {
  if (inflightWorkspaces) return inflightWorkspaces
  inflightWorkspaces = getJson<{ ok: boolean; items: HubWorkspace[] }>('/api/workspaces').finally(() => {
    inflightWorkspaces = null
  })
  return inflightWorkspaces
}

/**
 * 创建工作区：名称必填，可选标识、描述与个人/团队类型。
 * @param data 工作区创建数据
 * @returns 创建结果与新工作区
 */
export async function createWorkspace(data: {
  name: string
  slug?: string
  description?: string
  type?: 'personal' | 'team'
}): Promise<{ ok: boolean; workspace: HubWorkspace }> {
  return sendJson<{ ok: boolean; workspace: HubWorkspace }>('/api/workspaces', 'POST', data)
}

/**
 * 更新工作区：改名或改描述。
 * @param id 工作区 id
 * @param data 名称/描述补丁
 * @returns 更新结果与工作区
 */
export async function updateWorkspace(
  id: string,
  data: { name?: string; description?: string },
): Promise<{ ok: boolean; workspace: HubWorkspace }> {
  return sendJson<{ ok: boolean; workspace: HubWorkspace }>(
    `/api/workspaces/${encodeURIComponent(id)}`,
    'PATCH',
    data,
  )
}

/**
 * 删除工作区。
 * @param id 工作区 id
 * @returns 删除结果与被删 id
 */
export async function deleteWorkspace(id: string): Promise<{ ok: boolean; deletedId: string }> {
  return sendJson<{ ok: boolean; deletedId: string }>(
    `/api/workspaces/${encodeURIComponent(id)}`,
    'DELETE',
  )
}

/**
 * 拉取工作区成员：成员列表与当前用户在该工作区的权限。
 * @param id 工作区 id
 * @returns 成员与权限
 */
export async function fetchWorkspaceMembers(id: string): Promise<{
  ok: boolean
  workspaceId: string
  members: HubWorkspaceMember[]
  permissions: Record<string, boolean>
}> {
  return getJson<{
    ok: boolean
    workspaceId: string
    members: HubWorkspaceMember[]
    permissions: Record<string, boolean>
  }>(`/api/workspaces/${encodeURIComponent(id)}/members`)
}

/**
 * 添加工作区成员：按用户名与角色添加，可选邮箱。
 * @param id 工作区 id
 * @param data 用户名、角色与可选邮箱
 * @returns 添加结果与成员列表
 */
export async function addWorkspaceMember(
  id: string,
  data: { username: string; role: HubWorkspaceRole; email?: string }
): Promise<{ ok: boolean; members: HubWorkspaceMember[] }> {
  return sendJson<{ ok: boolean; members: HubWorkspaceMember[] }>(
    `/api/workspaces/${encodeURIComponent(id)}/members`,
    'POST',
    data
  )
}

/**
 * 移除工作区成员。
 * @param id 工作区 id
 * @param userId 成员用户 id
 * @returns 移除结果与剩余成员
 */
export async function removeWorkspaceMember(
  id: string,
  userId: string
): Promise<{ ok: boolean; members: HubWorkspaceMember[] }> {
  return sendJson<{ ok: boolean; members: HubWorkspaceMember[] }>(
    `/api/workspaces/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
    'DELETE'
  )
}

/* ------------------------------------------------------------------ *
 * Phase 4: CRDT 多端协同漫游 (CRDT Sync)
 * ------------------------------------------------------------------ */

const inflightCrdtSync = new Map<string, Promise<{ ok: boolean; operations: any[]; state: any }>>()

/**
 * 拉取 CRDT 同步状态：同一地址的并发请求复用同一在途请求。
 * @param identity 匿名身份
 * @returns 同步操作与合并后状态
 */
export async function fetchCrdtSync(identity?: string): Promise<{ ok: boolean; operations: any[]; state: any }> {
  const url = identity ? `/api/crdt/sync?userId=${encodeURIComponent(identity)}` : '/api/crdt/sync'
  const cached = inflightCrdtSync.get(url)
  if (cached) return cached
  const promise = getJson<{ ok: boolean; operations: any[]; state: any }>(url).finally(() => {
    inflightCrdtSync.delete(url)
  })
  inflightCrdtSync.set(url, promise)
  return promise
}

/**
 * 推送 CRDT 同步操作：把本地操作发给中枢合并。
 * @param operations 待同步的操作列表
 * @param identity 匿名身份
 * @returns 合并结果与合并的操作数
 */
export async function pushCrdtSync(
  operations: any[],
  identity?: string
): Promise<{ ok: boolean; operations: any[]; state: any; mergedCount?: number }> {
  const url = identity ? `/api/crdt/sync?userId=${encodeURIComponent(identity)}` : '/api/crdt/sync'
  return sendJson<{ ok: boolean; operations: any[]; state: any; mergedCount?: number }>(url, 'POST', { operations })
}

/* ------------------------------------------------------------------ *
 * 站点自治巡检与无感自愈 (Autonomous Health Audit & Self-Healing)
 * ------------------------------------------------------------------ */

export interface HubSiteHealthIssue {
  siteId: string
  url: string
  title: string
  status: 'broken' | 'pending' | 'archived' | 'active'
  statusCode?: number
  cause: string
  severity: 'critical' | 'warning' | 'temporary'
  description: string
  diagnosedAt: number
  waybackRecoveryUrl?: string
  suggestedReplacements?: Array<{
    id: string
    title: string
    url: string
    reason: string
    matchScore: number
  }>
  recommendedAction: 'wayback_fallback' | 'redirect_to_alternative' | 'archive_and_notify'
  autoResolvable: boolean
}

export interface HubSiteHealthSummary {
  scannedAt: number
  totalSites: number
  activeCount: number
  brokenCount: number
  healthScore: number
  issues: HubSiteHealthIssue[]
}

/**
 * 拉取站点健康审计报告（管理端）。
 * @returns 审计摘要
 */
export async function fetchSiteHealthAuditReport(): Promise<{ ok: boolean; summary: HubSiteHealthSummary }> {
  return getJson<{ ok: boolean; summary: HubSiteHealthSummary }>('/api/admin/audit/report')
}

/**
 * 触发一次站点健康扫描（管理端）：返回扫描站点数与审计摘要。
 * @returns 扫描结果
 */
export async function runSiteHealthScan(): Promise<{ ok: boolean; scanned: number; summary: HubSiteHealthSummary }> {
  return sendJson<{ ok: boolean; scanned: number; summary: HubSiteHealthSummary }>('/api/admin/audit/scan', 'POST', {})
}

/**
 * 应用站点修复动作（管理端）：用存档替换、换替代站或忽略；目标 URL 已收录时中枢会归档原站并返回关联结果。
 * @param data 站点 id、修复动作与可选目标链接/标题
 * @returns 修复结果
 */
export async function applySiteHealingAction(data: {
  siteId: string
  action: 'wayback' | 'replacement' | 'dismiss'
  targetUrl?: string
  targetTitle?: string
}): Promise<{
  ok: boolean
  action: string
  site?: any
  /** 目标 URL 已在站内收录时：中枢把原站点归档并返回既有条目，这里带上关联结果 */
  merged?: { siteId: string; title: string; url: string }
  archivedSiteId?: string
}> {
  return sendJson<{
    ok: boolean
    action: string
    site?: any
    merged?: { siteId: string; title: string; url: string }
    archivedSiteId?: string
  }>('/api/admin/audit/apply', 'POST', data)
}

/**
 * 候选平替的实测档位。
 *
 * `unverified` 与 `dead` 是两件不同的事：前者是「这次没测到」（超时、连接中断），
 * 后者是「测到了且确认不可用」（404、域名解析失败、内网地址被拦）。
 * 界面把它们都渲染成「不可达」，运营就会放弃一个其实活着的站点。
 */
export type HubCandidateGrade = 'verified' | 'blocked' | 'unverified' | 'suspicious' | 'dead'

/** 可信度分解：总分能追到「可达性 / 内容健康 / 领域匹配」三个来源，不是一个无法解释的数字 */
export interface HubCandidateConfidence {
  total: number
  reachability: number
  contentHealth: number
  domainFit: number
}

export interface HubSiteAlternative {
  title: string
  url: string
  reason: string
  tag?: string
  qualityScore?: number
  /** 仅实测通过为 true */
  verified?: boolean
  latencyMs?: number
  /** 候选来源：模型 / 站内同类目兜底 / 检索 */
  source?: 'ai' | 'catalog' | 'search'
  grade?: HubCandidateGrade
  /** 未通过时的原因（停放页 / 软 404 / HTTP 状态 / 超时 / 内网地址） */
  gradeReason?: string
  confidence?: HubCandidateConfidence
  domainFit?: number
}

/** 一批候选的整体读数；前端据此写横幅文案，而不是逐条猜「是不是都挂了」 */
export interface HubCandidateProbeSummary {
  checked: number
  verified: number
  /** dead + suspicious：实测确认不可用 */
  unreachable: number
  /** blocked + unverified：没测准，慢 ≠ 死 */
  inconclusive: number
  /** 未在总预算内给出结论的条数 */
  pending: number
  budgetMs: number
  hasVerified: boolean
  /** 口径声明：结论只代表「从本机网络实测的即时快照」 */
  caveat: string
}

export interface HubSiteAlternativesResult {
  ok: boolean
  siteId: string
  /** 真实模型名，或哨兵 `fallback-heuristics`（本次是同类活跃站点兜底，没有模型参与） */
  model: string
  recommendations: HubSiteAlternative[]
  probe?: HubCandidateProbeSummary
  aiDegraded?: 'quota' | 'error'
  degradedReason?: string
  quota?: {
    scope: string
    metric: string
    limit: number
    used: number
    retryAfterSeconds: number
  } | null
}

/**
 * 为指定站点推荐替代站。
 * @param siteId 站点 id
 * @returns 替代站推荐结果
 */
export async function recommendSiteAlternatives(siteId: string): Promise<HubSiteAlternativesResult> {
  return sendJson<HubSiteAlternativesResult>(`/api/sites/${encodeURIComponent(siteId)}/recommend-alternative`, 'POST', {})
}

export interface SiteKnowledgeNode {
  id: string
  label: string
  type: 'category' | 'site' | 'tag'
  category?: string
  url?: string
  size?: number
  importance?: number
}

export interface SiteKnowledgeEdge {
  source: string
  target: string
  type: 'belongs_to' | 'tagged_with' | 'alternative_to' | 'complements' | 'cross_link'
  weight?: number
}

export interface SiteKnowledgeMesh {
  nodes: SiteKnowledgeNode[]
  edges: SiteKnowledgeEdge[]
  stats: {
    totalNodes: number
    totalEdges: number
    categoryCount: number
    siteCount: number
  }
}

interface TechGraphStep {
  from: string
  to: string
  relation: string
  direction: 'outgoing' | 'incoming'
  description?: string
}

export interface TechGraphPath {
  from: string
  to: string
  found: boolean
  steps: TechGraphStep[]
  distance: number
}

export interface SiteDuplicatePair {
  siteA: { id: string; title: string; url: string; categoryId?: string }
  siteB: { id: string; title: string; url: string; categoryId?: string }
  similarity: number
  reason: string
  suggestedAction: 'merge_tags' | 'remove_redundant' | 'keep_both'
}

export interface SiteDuplicateReport {
  scannedCount: number
  duplicatePairs: SiteDuplicatePair[]
  highConfidenceCount: number
}

export interface SiteOfflineArchive {
  siteId: string
  url: string
  title: string
  capturedAt: number
  contentLength: number
  readTimeMinutes: number
  htmlContent: string
  plainText: string
  meta: {
    author?: string
    description?: string
    favicon?: string
    keywords?: string[]
  }
}

/**
 * 拉取站点知识图谱：兼容 mesh 包裹与裸节点两种返回形；都不符合返回空图谱。
 * @returns 知识图谱
 */
export async function fetchKnowledgeMesh(): Promise<{ ok: boolean; mesh: SiteKnowledgeMesh }> {
  const raw = await getJson<any>('/api/graph/mesh')
  if (raw && raw.mesh && Array.isArray(raw.mesh.nodes)) {
    return { ok: true, mesh: raw.mesh }
  }
  if (raw && Array.isArray(raw.nodes)) {
    return {
      ok: true,
      mesh: {
        nodes: raw.nodes.map((n: any) => ({
          ...n,
          label: n.label || n.name || n.id,
          category: n.category || (n.categoryId ? `cat_${n.categoryId}` : undefined),
        })),
        edges: raw.edges || [],
        stats: raw.stats || { totalNodes: raw.nodes.length, totalEdges: (raw.edges || []).length, categoryCount: 0, siteCount: 0 },
      },
    }
  }
  return { ok: false, mesh: { nodes: [], edges: [], stats: { totalNodes: 0, totalEdges: 0, categoryCount: 0, siteCount: 0 } } }
}

/**
 * 找技术图谱中两节点间的路径：归一化返回形，缺字段时用入参补齐起止点。
 * @param start 起点
 * @param target 终点
 * @returns 路径查询结果
 */
export async function findTechGraphPath(start: string, target: string): Promise<{ ok: boolean; path: TechGraphPath; result: TechGraphPath }> {
  const raw = await getJson<any>(
    `/api/graph/path?start=${encodeURIComponent(start)}&target=${encodeURIComponent(target)}`
  )
  const payload = raw?.path || raw?.result || raw
  const normalized: TechGraphPath = {
    found: Boolean(payload?.found),
    from: String(payload?.from || payload?.startId || start),
    to: String(payload?.to || payload?.targetId || target),
    distance: typeof payload?.distance === 'number' ? payload.distance : 0,
    steps: Array.isArray(payload?.steps)
      ? payload.steps.map((s: any) => ({
          from: String(s.from || s.fromNode?.name || s.fromNode?.id || ''),
          to: String(s.to || s.toNode?.name || s.toNode?.id || ''),
          relation: String(s.relation || ''),
          direction: s.direction === 'incoming' ? 'incoming' : 'outgoing',
          description: s.description,
        }))
      : [],
  }
  return { ok: Boolean(raw?.ok ?? true), path: normalized, result: normalized }
}

/**
 * 拉取站点重复报告：归一化重复对与相似度，高置信数缺失时按相似度 ≥0.85 现算。
 * @returns 重复报告
 */
export async function fetchSiteDuplicates(): Promise<{ ok: boolean; report: SiteDuplicateReport }> {
  const raw = await getJson<any>('/api/sites/duplicates')
  const base = raw?.report || raw
  if (base && Array.isArray(base.duplicatePairs)) {
    const pairs: SiteDuplicatePair[] = base.duplicatePairs.map((p: any) => ({
      siteA: p.siteA || { id: p.idA, title: p.titleA, url: p.urlA, categoryId: p.categoryA },
      siteB: p.siteB || { id: p.idB, title: p.titleB, url: p.urlB, categoryId: p.categoryB },
      similarity: Number(p.similarity) || 0,
      reason: String(p.reason || ''),
      suggestedAction:
        p.suggestedAction ||
        (p.recommendation === 'merge' ? 'merge_tags' : p.recommendation === 'archive_b' ? 'remove_redundant' : 'keep_both'),
    }))
    return {
      ok: true,
      report: {
        scannedCount: Number(base.scannedCount) || 0,
        duplicatePairs: pairs,
        highConfidenceCount:
          typeof base.highConfidenceCount === 'number'
            ? base.highConfidenceCount
            : pairs.filter((x) => x.similarity >= 0.85).length,
      },
    }
  }
  return { ok: false, report: { scannedCount: 0, duplicatePairs: [], highConfidenceCount: 0 } }
}

// 归一化站点离线存档返回体：缺 siteId 视为失败，正文缺失时用摘要或去标签后的 HTML 补齐
function normalizeArchivePayload(raw: any): { ok: boolean; archive: SiteOfflineArchive } {
  const base = raw?.archive || raw
  if (!base || typeof base !== 'object' || !base.siteId) {
    return { ok: false, archive: null as unknown as SiteOfflineArchive }
  }
  const htmlContent = String(base.htmlContent || '')
  const plainText =
    typeof base.plainText === 'string' && base.plainText.trim()
      ? base.plainText
      : String(base.excerpt || htmlContent.replace(/<[^>]+>/g, ' ').trim())
  return {
    ok: true,
    archive: {
      siteId: String(base.siteId),
      url: String(base.url || ''),
      title: String(base.title || ''),
      capturedAt: Number(base.capturedAt) || Date.now(),
      contentLength: Number(base.contentLength) || Number(base.byteSize) || plainText.length || htmlContent.length,
      readTimeMinutes: Number(base.readTimeMinutes) || 1,
      htmlContent,
      plainText,
      meta: base.meta || {
        description: base.excerpt || undefined,
        keywords: Array.isArray(base.tags) ? base.tags : [],
      },
    },
  }
}

/**
 * 拉取站点离线存档。
 * @param siteId 站点 id
 * @returns 存档结果
 */
export async function fetchSiteArchive(siteId: string): Promise<{ ok: boolean; archive: SiteOfflineArchive }> {
  const raw = await getJson<any>(`/api/sites/${encodeURIComponent(siteId)}/archive`)
  return normalizeArchivePayload(raw)
}

/**
 * 创建站点离线存档：触发中枢抓取并存档该站点。
 * @param siteId 站点 id
 * @returns 存档结果
 */
export async function createSiteArchive(siteId: string): Promise<{ ok: boolean; archive: SiteOfflineArchive }> {
  const raw = await sendJson<any>(`/api/sites/${encodeURIComponent(siteId)}/archive`, 'POST', {})
  return normalizeArchivePayload(raw)
}

export interface CopilotChatResponse {
  ok: boolean
  reply: string
  reasoningContent?: string
  /**
   * 真实模型名，或哨兵 `local-heuristic-match`（本次由站内关键词匹配兜底，
   * 没有模型参与）。UI 显示来源时必须用它，不能再配一句「AI 已回答」。
   */
  model: string
  suggestions: string[]
  error?: string
  /**
   * 降级原因：quota=今日额度用尽 / unconfigured=未配置模型 / error=模型调用失败。
   * 有值时 `model` 必为 local-heuristic-match。
   */
  degraded?: 'quota' | 'unconfigured' | 'error'
  /** degraded=quota 时的额度明细（恢复时间来自后端窗口，不是前端猜） */
  quota?: {
    scope: 'identity' | 'anonymous' | 'system'
    metric: 'calls' | 'tokens'
    limit: number
    used: number
    retryAfterSeconds: number
  } | null
}

/**
 * 上游网关的「取消」哨兵（兜底用）。
 *
 * 后端 `packages/ai` 已在模型边界把这类整段输出判成 cancelled；这里再挡一次，
 * 是为了兼容旧版中枢 / 第三方网关：它们可能直接回 200 + content="用户已取消"。
 * 只认整段相等，避免把「解释用户已取消是什么意思」的长回答误判。
 */
const CANCEL_NOTICE_RE =
  /^(用户已取消|用户取消|请求已取消|本次请求已取消|user cancelled|user canceled|cancelled by user|canceled by user|request cancelled|request canceled|operation cancelled|operation canceled)[。.!！?？]?$/i

// 判断回复是否为上游取消通知（用于把取消转成可重试的失败提示）
function isUpstreamCancelNotice(text: string): boolean {
  return CANCEL_NOTICE_RE.test(text.trim())
}

/**
 * 发 Copilot 对话：支持历史上下文、思考开关与中途取消；上游取消的回复转成可重试的失败提示。
 * @param message 用户消息
 * @param history 对话历史
 * @param options 思考开关与取消信号
 * @returns Copilot 回复
 */
export async function sendCopilotChat(
  message: string,
  history?: Array<{ role: string; content: string }>,
  options?: { thinking?: boolean; signal?: AbortSignal },
): Promise<CopilotChatResponse> {
  // signal 是给「用户中途停止」用的：sendJson 早已支持（:254），此前这里没透传，
  // 抽屉只能干等到底。中枢侧是否随之断开见 copilot 取消链路（run82 只做到前端）。
  const res = await sendJson<CopilotChatResponse>(
    '/api/copilot/chat',
    'POST',
    {
      message,
      history,
      ...(options?.thinking !== undefined ? { thinking: options.thinking } : {}),
    },
    options?.signal,
  )
  // 不把「用户已取消」渲染成模型的回答：转成可重试的失败提示。
  if (res.ok && typeof res.reply === 'string' && isUpstreamCancelNotice(res.reply)) {
    return {
      ...res,
      ok: false,
      reply: '',
      error: '上游模型中断了本次回答（不是你的操作），可直接重试。',
    }
  }
  return res
}

interface AiPluginGenerateParams {
  prompt: string
  kind?: PluginKind | 'auto'
  thinking?: boolean
  existingManifest?: any
  changelogNote?: string
}

interface AiPluginGenerateResponse {
  success: boolean
  manifest?: PluginManifest
  summary?: any
  rationale?: string
  reasoningContent?: string
  model?: string
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  latencyMs?: number
  error?: string
  errors?: string[]
}

/**
 * AI 生成插件：按提示词与类型生成插件清单，可带已有清单与变更说明。
 * @param params 生成参数
 * @returns 生成结果
 */
export async function generateAiPlugin(params: AiPluginGenerateParams): Promise<AiPluginGenerateResponse> {
  const effectiveIdentity = typeof window !== 'undefined' ? getIdentity() : undefined
  return sendJson<AiPluginGenerateResponse>(
    `/api/user/ai/plugin/generate`,
    'POST',
    params,
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

