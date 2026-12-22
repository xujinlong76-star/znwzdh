/**
 * NavHub 中枢 API 客户端子模块：检索与点击上报（离线 outbox）。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import type { TelemetryEventKind, TelemetryEventOutcome } from '../telemetry-contract'
import { enqueueClickReport, readClickOutbox, removeClickReports } from '../offline-recent'
import type { ClickOutboxEntry } from '../offline-recent'
import { readLocalUserSettings } from '../user-settings'
import { anonHeaders, authHeaders, getApiToken, getJson, hubUrl } from './core'
import type { HubSearchResult } from './types'

/* ------------------------------ 检索 ------------------------------ */

export interface SearchParams {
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
   * 点击来源归因（与 core 契约 source 枚举同词表，见
   * packages/core/src/contracts/telemetry.ts）：搜索 / Copilot 引用 /
   * AI 找站推荐卡片，以及详情页主出站 / 平替列表 / 平替直答跨页归因。
   * 没有详情页三值，平替直答实验的停损读数（总出站/主出站/平替出站）
   * 无法拆分；白名单外的值在 buildClickEventBody 里丢弃，防服务端整条拒收。
   */
  source?: 'search' | 'copilot_citation' | 'ai_find' | 'detail_main' | 'detail_alt_list' | 'detail_alt_answer'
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
const CLICK_SOURCES = new Set(['search', 'copilot_citation', 'ai_find', 'detail_main', 'detail_alt_list', 'detail_alt_answer'])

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
  // kind 词表单源在 core 契约（ADR-0010）：satisfies 编译期钉住，契约改名即报错
  const body: Record<string, unknown> = { kind: 'click' satisfies TelemetryEventKind, siteId }
  const query = context?.query?.trim().slice(0, 200)
  if (query) body.query = query
  if (context?.channel && CLICK_CHANNELS.has(context.channel)) body.channel = context.channel
  if (context?.source && CLICK_SOURCES.has(context.source)) body.source = context.source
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
function reportClickDelivery(
  outcome: Extract<TelemetryEventOutcome, 'success' | 'failed' | 'deleted'>,
  code: string,
): void {
  if (typeof window === 'undefined') return
  if (!readLocalUserSettings().telemetryEnabled) return
  const body: Record<string, unknown> = {
    kind: 'click_delivery' satisfies TelemetryEventKind,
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

/* ------------------------------ 搜索曝光 ------------------------------ */

/**
 * 搜索曝光上报（P1-1 1e 前端补数）。
 *
 * 此前 impression 只有服务端 kind 定义、前端零发送：query→site CTR 的
 * 曝光分母不存在，聚合只能拿搜索次数凑分母（同一 query 下每个站共用
 * 同一个分母，区分度全靠分子）。补数口径：
 *   - 只报搜索结果列表的前 10 条（与 /api/events 120/min 限流相容，
 *     且 CTR 先验的区分度主要来自首屏名次）；
 *   - 同一 (query, site) 在一次页面会话内只发一次：重渲染、面板重开
 *     不得把分母灌大，否则「曝光多」会变成渲染次数的函数而非用户所见；
 *   - 带 position（1 起）：本期评分不依赖它，为后续位置偏差校正留数据；
 *   - 曝光可丢：不进点击出箱、不重试——丢一条曝光只让分母少 1，
 *     补送它反而会把「补送时刻」误记成曝光时刻。
 */
export interface ImpressionReportItem {
  siteId: string
  /** 结果在列表中的名次（1 起） */
  position: number
  /** 该结果真正由哪一路召回（exact/fts/pinyin/semantic/personal） */
  channel?: string
}

/** 单次曝光上报上限（与 /api/events 120/min 限流相容） */
const IMPRESSION_BATCH_CAP = 10

/** 会话内曝光去重集：key = query + siteId；超限整体清空（会话级近似即可） */
const impressionSentKeys = new Set<string>()
const IMPRESSION_DEDUPE_CAP = 1000

/** 纯函数：把曝光上下文收敛成 /api/events 能接受且长度有界的 payload */
export function buildImpressionEventBody(
  siteId: string,
  context?: { query?: string; channel?: string; position?: number },
): Record<string, unknown> {
  const body: Record<string, unknown> = { kind: 'impression', siteId }
  const query = context?.query?.trim().slice(0, 200)
  if (query) body.query = query
  if (context?.channel && CLICK_CHANNELS.has(context.channel)) body.channel = context.channel
  if (typeof context?.position === 'number' && Number.isFinite(context.position) && context.position >= 1) {
    body.position = Math.min(200, Math.floor(context.position))
  }
  return body
}

/** 曝光上报（fire-and-forget，去重+限量，失败静默不冒泡） */
export function reportImpressions(
  items: readonly ImpressionReportItem[],
  identity?: string,
  query?: string,
): void {
  const effectiveIdentity = readLocalUserSettings().telemetryEnabled ? identity : undefined
  let sent = 0
  for (const item of items) {
    if (sent >= IMPRESSION_BATCH_CAP) break
    if (!item.siteId) continue
    const key = (query ?? '') + '\n' + item.siteId
    if (impressionSentKeys.has(key)) continue
    if (impressionSentKeys.size >= IMPRESSION_DEDUPE_CAP) impressionSentKeys.clear()
    impressionSentKeys.add(key)
    sent += 1
    const body = buildImpressionEventBody(item.siteId, {
      query,
      channel: item.channel,
      position: item.position,
    })
    void deliverClickEvent(body, effectiveIdentity).catch(() => {
      // 曝光可丢：投递失败只让分母少 1，不进出箱、不重试
    })
  }
}

/** 测试专用：清空曝光去重集（模块级状态不清会串用例） */
export function resetImpressionDedupeForTest(): void {
  impressionSentKeys.clear()
}
