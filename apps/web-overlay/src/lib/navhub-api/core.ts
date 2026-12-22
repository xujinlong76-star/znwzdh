/**
 * NavHub 中枢 API 客户端子模块：传输核心：路径归一化、GET/写请求、single-flight 去重、错误人话化、身份 token、降级包装。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import type { DegradedHandler } from '../degrade'
import { getIdentity } from '../identity'
import type { TelemetryEventKind } from '../telemetry-contract'
import { readRaw, removeRaw, writeRaw } from '../browser-storage'

const BASE = '/api/hub'

/**
 * 读请求超时：中枢「TCP 连上但不回包」时，没有超时的 fetch 会永远挂起，
 * 按钮一直转圈，用户既看不到错误也没有重试入口。30s 与 Next 代理侧默认超时
 * 对齐；写请求（尤其是 AI 生成）可能合法地跑更久，因此只约束 GET。
 */
export const READ_TIMEOUT_MS = 30_000

/**
 * 归一化路径。
 *
 * BUG 教训（浏览器实测抓到的）：getJson 已拼接 BASE='/api/hub'，而调用方
 * 传入的路径又以 '/api' 开头，产生 '/api/hub/api/search' 这类双重前缀，
 * 中枢返回 404 —— 搜索结果/标签/榜单/详情页数据全部静默变空。
 * 这里统一兼容三种写法：'/api/search'、'/search'、'/api/hub/search'。
 */
export function hubUrl(path: string): string {
  const normalized = path.replace(/^\/api(\/hub)?(?=\/)/, '')
  return BASE + normalized
}

/** 供测试与调试使用：hubUrl 归一化规则由上方导出锁定（拆分后仍为公开导出） */


export function readSignal(signal?: AbortSignal): AbortSignal | undefined {
  const hasTimeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
  if (!signal) {
    // 老浏览器没有 AbortSignal.timeout 时不强行制造超时（保持旧行为，而不是直接抛错）
    return hasTimeout ? AbortSignal.timeout(READ_TIMEOUT_MS) : undefined
  }
  // 调用方信号（组件卸载/参数切换）与读超时合并：任一路触发都掐断请求。
  // 此前有调用方信号时直接用它、丢掉 30s 超时——垂直页接 AbortController 后
  // 若沿用旧口径，中枢「连上不回包」会让页面永远转圈，故合并而非二选一。
  if (hasTimeout && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)])
  }
  return signal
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

export async function getJson<T>(path: string, signal?: AbortSignal, extraHeaders?: Record<string, string>): Promise<T> {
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
  502: '58q8中枢不可用（连接失败），请稍后再试',
  503: '58q8中枢暂时不可用，请稍后再试',
  // 504 由 /api/hub 代理自己发出（等上游到上限主动掐断）：说「慢」而不是说「坏」
  504: '58q8中枢响应超时（代理已等到上限主动中断，这次请求确实算得久，可直接重试）',
}

/**
 * 服务端错误文案脱敏（2026-12-18）：上游原始报错可能带内网地址
 * （如 `API upstream unreachable 127.0.0.1:8787/api/themes`），
 * 原样透传会把内网拓扑画到用户界面上。命中内网地址/端口形态的
 * 文案整句换通用提示；正常人话原样保留。payload 原文不动
 * （调用方按机器码分支，不渲染 payload）。
 */
const INTERNAL_ADDRESS_RE =
  /(127\.0\.0\.1|localhost|0\.0\.0\.0|\b10\.\d+\.\d+\.\d+|\b192\.168\.\d+\.\d+|\b172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?/
export function sanitizeHubMessage(message: string): string {
  return INTERNAL_ADDRESS_RE.test(message) ? '服务暂时不可用，请稍后再试' : message
}

// 构造中枢错误：优先用服务端消息，缺省按状态码给提示，并把响应体挂到 payload 上
export function hubError(
  status: number,
  serverMessage?: string,
  payload?: Record<string, unknown>,
): Error & { status: number; payload?: Record<string, unknown> } {
  const msg = serverMessage && serverMessage.trim()
    ? sanitizeHubMessage(serverMessage.trim())
    : HUB_STATUS_HINT[status] ?? ('58q8中枢返回 HTTP ' + status)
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
export async function hubServerMessage(res: Response): Promise<HubServerErrorDetail> {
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
        return { message: sanitizeHubMessage('参数无效' + where + '：' + first.message), payload }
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
      return { message: sanitizeHubMessage(parsed.message.trim()), payload }
    }
    const detailText = typeof parsed.detail === 'string' ? parsed.detail : typeof parsed.details === 'string' ? parsed.details : ''
    if (detailText.trim()) {
      const errPrefix = typeof parsed.error === 'string' && parsed.error.trim() ? `${parsed.error.trim()}：` : ''
      return { message: sanitizeHubMessage(`${errPrefix}${detailText.trim()}`), payload }
    }
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return { message: sanitizeHubMessage(parsed.error), payload }
    }
    return { payload }
  } catch {
    return {}
  }
}

export async function sendJson<T>(path: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: unknown, signal?: AbortSignal, extraHeaders?: Record<string, string>): Promise<T> {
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
    return readRaw(API_TOKEN_KEY)
  } catch {
    return null
  }
}

// 保存 API token：空值时删键，写失败静默保持匿名
export function setApiToken(token: string | null): void {
  try {
    if (!token || !token.trim()) removeRaw(API_TOKEN_KEY)
    else writeRaw(API_TOKEN_KEY, token.trim())
  } catch {
    // 隐私模式等不可写存储：静默保持匿名行为
  }
}

// 生成鉴权头：有 token 时带 Bearer，未登录返回空对象
export function authHeaders(): Record<string, string> {
  try {
    const t = readRaw(API_TOKEN_KEY)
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
export function notifyDegraded(onDegraded: DegradedHandler | undefined, error: unknown): void {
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
export async function degrade<T>(fallback: T, run: () => Promise<T>, onDegraded?: DegradedHandler, signal?: AbortSignal): Promise<T> {
  try {
    return await run()
  } catch (error) {
    // 调用方主动取消（卸载/参数切换）不是故障：静默回兜底，不触发降级提示，
    // 否则每次快速切页都会闪一条「请求被中断」。超时一路（signal 未 aborted）
    // 仍按真失败走降级回调。
    if (!signal?.aborted) notifyDegraded(onDegraded, error)
    return fallback
  }
}

/** 插件漏斗埋点：浏览 / 安装点击 / 卸载点击 / 分享（fire-and-forget，不阻塞 UI） */
export function trackPluginEvent(
  // kind 词表与 core 契约逐字对齐（ADR-0010）：客户端走本地镜像
  // telemetry-contract（vendored 底座不能 import workspace 包），
  // 两侧相等由 parity 守卫测试钉死；这里只取插件漏斗子集
  kind: Extract<
    TelemetryEventKind,
    'plugin_view' | 'plugin_install_click' | 'plugin_uninstall_click' | 'plugin_rollback_click' | 'plugin_share'
  >,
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

