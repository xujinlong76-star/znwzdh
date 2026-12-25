/**
 * 首页 15 秒微缓存 + 填充期 hash CSP（William 2026-12-25 22:41 点选，
 * 规格 cloud10-1225/5219-csp-hash-spec 路径 A′）。
 *
 * 形态：仅匿名零 Cookie 的 GET/HEAD `/`（无 query）走应用内单条目微缓存，
 * TTL 15s、无 SWR、single-flight 合并填充。填充渲染不带 x-nonce，拿到
 * 完整 HTML 后提取全部内联脚本逐段实算 sha256，CSP 头与 HTML 字节配对
 * 存入缓存、命中原样下发（改一字节 hash 全失效，绝不改写 HTML）。
 * 其余路由与带 Cookie/query 的首页请求维持现行 nonce 路线不变。
 *
 * 安全语义（如实标注）：填充期 hash 放行的是「这份 HTML 里已有的内联
 * 脚本」，DOM 型注入（脚本不在原始 HTML 内）仍被拦；但渲染期已注入
 * HTML 的存储/反射型 XSS 段会被 hash 一并放行——弱于 nonce（注入段
 * 拿不到 nonce）。缓解：填充期形态白名单（只允许预绘常量段、
 * self.__next_f flight 段、Next 框架 $RC/$RB/$RV 段、JSON-LD、GA 配置
 * 段、dev SW 清理段），未知形态拒缓存并回落 nonce 直连，同时是 XSS
 * 注入绊线。残余风险：攻击者构造 self.__next_f 前缀伪装段仍会被放行，
 * PR 须明示、复核确认接受或要求收紧，不得写成已防住。
 *
 * 降级守卫多信号（任一命中拒缓存、不覆盖未过期好模板）：degradedCatalog
 * 标记（明文+转义）、降级横幅文案（lib/degrade 常量同源）、体积下限、
 * 站点计数下限（阈值须隔离栈校准后经 env 注入，缺省不启用——完整页
 * 计数形态未实测前不抄死数字误杀）、基础闸（非 200/Set-Cookie/非 HTML/
 * 截断/>2MB/未知内联脚本/nonce 残留/hash 段数或 CSP 头超限）。
 *
 * 本模块纯逻辑 + globalThis 单例（proxy 与 route handler 可能被打包成
 * 不同模块副本，globalThis 保证同进程单例；跨进程不共享，重启冷启动
 * 一次 MISS）。不 import node:*（github.ts 失效接线经 layout 链可能进
 * edge 编译，见 github.ts 头注释），sha256 走 WebCrypto。
 */

import { buildCspHeaderValue, resolveCspMode, type CspMode } from './csp-policy'
import { PREPAINT_SCRIPT_HASHES } from './csp-script-hashes'
import { HOME_DEGRADED_CATALOG_MESSAGE } from './degrade'

export const HOME_MICRO_CACHE_TTL_MS = 15_000
export const HOME_MICRO_CACHE_MAX_BYTES = 2_000_000
/**
 * 体积下限缺省值推导：记忆口径完整页约 811,900B、降级页约 529,049B，
 * 规格要求阈值取完整基线 70% 量级（≈568KB）且实施实测重定。缺省取
 * 550,000（降级口径之上、完整口径 68%），部署前须以隔离栈完整页实测
 * 校准并经 NAVHUB_HOME_MIN_BYTES 注入；校准前本值只作保守下限，
 * 完整页若小于此值结果是永不缓存（fail-safe），不会误缓存降级页。
 */
export const HOME_MICRO_CACHE_MIN_BYTES = 550_000
export const HOME_MICRO_CACHE_MAX_HASHES = 64
export const HOME_MICRO_CACHE_MAX_CSP_BYTES = 8_192
/** 填充等待上限：超时透传 nonce 直连，填充在后台继续 single-flight。 */
export const HOME_MICRO_CACHE_FILL_WAIT_MS = 3_000

export type HomeCacheBypassReason =
  | 'disabled'
  | 'method'
  | 'path'
  | 'query'
  | 'cookie'
  | 'authorization'
  | 'language'

export interface HomeCacheRequestInput {
  method: string
  pathname: string
  search: string
  cookie: string | null
  authorization: string | null
  acceptLanguage: string | null
}

/**
 * 资格闸：任一命中 BYPASS 直连现行 nonce 路径。
 * - 带任意 query 一律 BYPASS（推广链接不命中，换缓存投毒面最小）；
 * - 带任意 Cookie/Authorization 一律 BYPASS（登录态永不拿匿名缓存页，
 *   nav_view_mode 等视图 Cookie 同理走各自重写路径）；
 * - Accept-Language 非中文开头 BYPASS：首页 HTML 是否随语言变化未在
 *   隔离栈实测（INCONCLUSIVE），先保守排除 variant，实测无 variant
 *   后再放宽；
 * - NAVHUB_HOME_MICRO_CACHE=0 逃生门：关微缓存、首页回 nonce 直连，
 *   运行时 env 生效不用重构建。
 * CSP off/report-only 不关缓存：off 不下发 CSP、report-only 下 hash 档
 * 进 Report-Only 头（规格 §2.2 定版）。
 */
export function classifyHomeCacheRequest(
  input: HomeCacheRequestInput,
  env: Record<string, string | undefined>,
): { eligible: true } | { eligible: false; reason: HomeCacheBypassReason } {
  if (env.NAVHUB_HOME_MICRO_CACHE === '0') return { eligible: false, reason: 'disabled' }
  // 仅生产启用：dev/test 回 nonce 直连（HMR 与单测不被微缓存干扰）；
  // 隔离栈验证用生产构建，或 NAVHUB_HOME_MICRO_CACHE=1 显式强制。
  if (env.NODE_ENV && env.NODE_ENV !== 'production' && env.NAVHUB_HOME_MICRO_CACHE !== '1') {
    return { eligible: false, reason: 'disabled' }
  }
  if (input.method !== 'GET' && input.method !== 'HEAD') return { eligible: false, reason: 'method' }
  if (input.pathname !== '/') return { eligible: false, reason: 'path' }
  if (input.search) return { eligible: false, reason: 'query' }
  if (input.cookie) return { eligible: false, reason: 'cookie' }
  if (input.authorization) return { eligible: false, reason: 'authorization' }
  const lang = (input.acceptLanguage ?? '').trim().toLowerCase()
  if (lang && !lang.startsWith('zh') && lang !== '*') return { eligible: false, reason: 'language' }
  return { eligible: true }
}

export interface InlineScript {
  attrs: string
  body: string
  type: string | null
  id: string | null
  hasNonce: boolean
}

/** 提取全部内联 <script>（无 src 属性）。flight 载荷内 </script> 由 Next 转义。 */
export function extractInlineScripts(html: string): InlineScript[] {
  const out: InlineScript[] = []
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1] ?? ''
    if (/\bsrc\s*=/i.test(attrs)) continue
    const type = /\btype\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? /\btype\s*=\s*'([^']*)'/i.exec(attrs)?.[1] ?? null
    const id = /\bid\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? /\bid\s*=\s*'([^']*)'/i.exec(attrs)?.[1] ?? null
    out.push({ attrs, body: m[2] ?? '', type, id, hasNonce: /\bnonce\s*=/i.test(attrs) })
  }
  return out
}

const PREPAINT_HASH_SET = new Set(PREPAINT_SCRIPT_HASHES)

/** sha256-base64，口径与 csp-script-hashes 一致：脚本字节、不含标签。 */
export async function sha256ScriptHash(body: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
  let binary = ''
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte)
  return `sha256-${btoa(binary)}`
}

/**
 * 内联脚本形态白名单。已知形态之外一律未知（拒缓存+回落 nonce 直连）。
 * JSON-LD 非可执行脚本仍入 hash 清单：填充期实算天然覆盖，实测确认
 * CSP 是否拦截前先放行无害（内容为服务端生成的结构化数据）。
 */
export function isKnownInlineScriptShape(script: InlineScript, hash: string): boolean {
  if (script.type === 'application/ld+json') return true
  if (PREPAINT_HASH_SET.has(hash)) return true
  const body = script.body.trimStart()
  if (body.startsWith('self.__next_f')) return true
  if (body.startsWith('(self.__next_f')) return true
  if (body.startsWith('self.__next_r')) return true
  if (/^\$R[CBV]\(/.test(body)) return true
  // GA 配置段（layout CspNonceScripts，gaId 白名单校验后内插）
  if (body.startsWith('window.dataLayer') && body.includes("gtag('config'")) return true
  // dev SW 清理段（仅 localhost 生效，内容静态）
  if (body.includes('serviceWorker') && body.includes('getRegistrations') && body.includes('localhost')) return true
  return false
}

export type HomeGuardSignal =
  | 'degraded-catalog'
  | 'degraded-banner'
  | 'low-volume'
  | 'low-site-count'
  | 'oversize'
  | 'truncated'
  | 'unknown-inline-script'
  | 'nonce-present'
  | 'too-many-hashes'

export interface HomeHtmlInspection {
  /** 可入缓存（无任何守卫信号） */
  cacheable: boolean
  signals: HomeGuardSignal[]
  /** 全部内联脚本 hash（去重）；降级透传时仍可组 hash CSP 下发 */
  hashes: string[]
  bytes: number
  /** flight 内 totalCount 提取值之和（计数信号校准用，形态见下） */
  siteCount: number | null
  unknownScriptCount: number
}

/**
 * 计数提取：category-index flight 载荷含 "totalCount":N（顶级+子分类
 * 双写，和值不是站点总数，只作同形态相对基线）。阈值必须以隔离栈
 * 完整页同口径实测校准后经 NAVHUB_HOME_MIN_SITE_COUNT 注入；未注入
 * 时只提取不判信号，禁止抄 175/1018 记忆数字当阈值（完整页 180/1293
 * 是正常徽标，单看计数必误判）。
 */
export function extractSiteCountSignal(html: string): number | null {
  const re = /\\?"totalCount\\?"\s*:\s*(\d+)/g
  let sum = 0
  let found = false
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    sum += Number(m[1])
    found = true
  }
  return found ? sum : null
}

export async function inspectHomeHtml(
  html: string,
  options: { minBytes?: number; minSiteCount?: number } = {},
): Promise<HomeHtmlInspection> {
  const bytes = new TextEncoder().encode(html).length
  const signals: HomeGuardSignal[] = []
  // 信号 1：degradedCatalog flight 标记（明文 + 转义形态，旧守卫已认）
  if (/\\?"degradedCatalog\\?"\s*:\s*true/.test(html)) signals.push('degraded-catalog')
  // 信号 2：降级横幅文案（与组件同源常量，文案变更守卫同步）
  if (html.includes(HOME_DEGRADED_CATALOG_MESSAGE)) signals.push('degraded-banner')
  // 信号 3：体积下限（完整基线 70% 量级，见常量推导）
  const minBytes = options.minBytes ?? HOME_MICRO_CACHE_MIN_BYTES
  if (bytes < minBytes) signals.push('low-volume')
  if (bytes > HOME_MICRO_CACHE_MAX_BYTES) signals.push('oversize')
  if (!/<\/html>\s*$/.test(html.trimEnd())) signals.push('truncated')
  const siteCount = extractSiteCountSignal(html)
  if (options.minSiteCount !== undefined && siteCount !== null && siteCount < options.minSiteCount) {
    signals.push('low-site-count')
  }
  const scripts = extractInlineScripts(html)
  const hashSet = new Set<string>()
  let unknownScriptCount = 0
  let noncePresent = false
  for (const script of scripts) {
    if (script.hasNonce) noncePresent = true
    const hash = await sha256ScriptHash(script.body)
    hashSet.add(hash)
    if (!isKnownInlineScriptShape(script, hash)) unknownScriptCount += 1
  }
  if (noncePresent) signals.push('nonce-present')
  if (unknownScriptCount > 0) signals.push('unknown-inline-script')
  const hashes = [...hashSet]
  if (hashes.length > HOME_MICRO_CACHE_MAX_HASHES) signals.push('too-many-hashes')
  return { cacheable: signals.length === 0, signals, hashes, bytes, siteCount, unknownScriptCount }
}

export interface HomeCacheEntry {
  html: string
  /** 配对 CSP 头（off 档为 null）；与 html 同生同死，绝不单独失效 */
  cspHeaderName: 'Content-Security-Policy' | 'Content-Security-Policy-Report-Only' | null
  cspValue: string | null
  reportingEndpoints: string | null
  storedAt: number
  expiresAt: number
  bytes: number
  hashCount: number
}

export interface HomeFillResult {
  status: number
  html: string
  contentType: string | null
  setCookie: boolean
}

interface HomeMicroCacheStore {
  entry: HomeCacheEntry | null
  dirty: boolean
  generation: number
  inflight: Promise<HomeFillOutcome> | null
  fillToken: string | null
}

const STORE_KEY = '__navhubHomeMicroCacheStore'

function store(): HomeMicroCacheStore {
  const g = globalThis as Record<string, unknown>
  let s = g[STORE_KEY] as HomeMicroCacheStore | undefined
  if (!s) {
    s = { entry: null, dirty: false, generation: 0, inflight: null, fillToken: null }
    g[STORE_KEY] = s
  }
  return s
}

/**
 * 失效：标记 dirty + generation++（防在途填充回写旧模板）。
 * 不立即删 entry：失效后填充若撞降级，未过期好模板继续下发至 TTL
 * 到期（暖态拒覆盖），到期不续命；填充成功则立即替换（写后新内容）。
 */
export function invalidateHomeMicroCache(): void {
  const s = store()
  s.dirty = true
  s.generation += 1
}

/** 测试/诊断用：当前条目快照（不暴露可变引用语义之外的状态）。 */
export function peekHomeMicroCache(): { hasEntry: boolean; dirty: boolean; generation: number } {
  const s = store()
  return { hasEntry: s.entry !== null, dirty: s.dirty, generation: s.generation }
}

/** 仅测试重置。 */
export function resetHomeMicroCacheForTest(): void {
  const s = store()
  s.entry = null
  s.dirty = false
  s.generation = 0
  s.inflight = null
}

/**
 * 内部填充令牌：proxy 填充请求带此头证明是自家填充（外部伪造
 * x-csp-mode: hash 无令牌一律剥离回 nonce 档，fail-closed）。
 * 令牌只在进程内生成、永不下发给客户端响应。
 */
export function homeFillToken(): string {
  const s = store()
  if (!s.fillToken) s.fillToken = crypto.randomUUID()
  return s.fillToken
}

export type HomeFillOutcome =
  | { kind: 'hit'; entry: HomeCacheEntry }
  | { kind: 'miss'; entry: HomeCacheEntry }
  /** 填充被守卫拒、未过期好模板继续下发（暖态） */
  | { kind: 'stale-good'; entry: HomeCacheEntry; signals: HomeGuardSignal[] }
  /** 填充被守卫拒且无好模板：透传本次响应（hash CSP 配对），不入缓存 */
  | { kind: 'rejected'; fill: HomeFillResult; inspection: HomeHtmlInspection }
  /** 填充不可用（网络/非200/Set-Cookie/非HTML/未知脚本）：回落 nonce 直连 */
  | { kind: 'unavailable'; reason: string; signals?: HomeGuardSignal[] }

function buildEntry(
  html: string,
  inspection: HomeHtmlInspection,
  env: Record<string, string | undefined>,
  now: number,
): HomeCacheEntry | null {
  const mode: CspMode = resolveCspMode(env)
  const reportUri = env.NAVHUB_CSP_REPORT_URI || '/api/csp-report'
  const cspValue =
    mode === 'off'
      ? null
      : buildCspHeaderValue({
          mode: { kind: 'hash', hashes: inspection.hashes },
          reportUri,
          posthogHost: env.NEXT_PUBLIC_POSTHOG_HOST,
        })
  if (cspValue && new TextEncoder().encode(cspValue).length > HOME_MICRO_CACHE_MAX_CSP_BYTES) {
    return null
  }
  return {
    html,
    cspHeaderName:
      mode === 'off' ? null : mode === 'enforce' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only',
    cspValue,
    reportingEndpoints: mode === 'off' ? null : `csp-endpoint="${reportUri}"`,
    storedAt: now,
    expiresAt: now + HOME_MICRO_CACHE_TTL_MS,
    bytes: inspection.bytes,
    hashCount: inspection.hashes.length,
  }
}

/**
 * 取缓存或填充（single-flight：并发只打源站一次）。
 * fill 由 proxy 注入（内部请求本机 Next）；本函数负责守卫、配对、
 * 冷/暖分态与 generation 防回写。
 */
export async function getOrFillHomeMicroCache(
  fill: () => Promise<HomeFillResult | null>,
  env: Record<string, string | undefined>,
  now: () => number = Date.now,
): Promise<HomeFillOutcome> {
  const s = store()
  const t = now()
  if (s.entry && !s.dirty && t < s.entry.expiresAt) return { kind: 'hit', entry: s.entry }
  if (s.inflight) return s.inflight
  const generationAtStart = s.generation
  const promise = (async (): Promise<HomeFillOutcome> => {
    let result: HomeFillResult | null
    try {
      result = await fill()
    } catch {
      result = null
    }
    if (!result) return { kind: 'unavailable', reason: 'fill-failed' }
    if (result.status !== 200) return { kind: 'unavailable', reason: `status-${result.status}` }
    if (result.setCookie) return { kind: 'unavailable', reason: 'set-cookie' }
    if (!result.contentType?.includes('text/html')) return { kind: 'unavailable', reason: 'non-html' }
    const minBytes = Number(env.NAVHUB_HOME_MIN_BYTES) || undefined
    const minSiteCount = Number(env.NAVHUB_HOME_MIN_SITE_COUNT) || undefined
    const inspection = await inspectHomeHtml(result.html, { minBytes, minSiteCount })
    const goodEntry = s.entry && now() < s.entry.expiresAt ? s.entry : null
    // 未知内联脚本/nonce 残留：透传 hash 档会放行未知段或与 nonce 语义
    // 冲突，回落 nonce 直连由源站重新渲染下发（规格 §1.2-4）。
    if (inspection.signals.includes('unknown-inline-script') || inspection.signals.includes('nonce-present')) {
      if (goodEntry) return { kind: 'stale-good', entry: goodEntry, signals: inspection.signals }
      return { kind: 'unavailable', reason: 'unknown-inline-script', signals: inspection.signals }
    }
    if (!inspection.cacheable) {
      // 降级/低体积等：拒缓存、不覆盖好模板；冷态透传本次响应。
      console.warn(
        `[home-micro-cache] fill rejected signals=${inspection.signals.join(',')} bytes=${inspection.bytes} siteCount=${inspection.siteCount ?? 'null'}`,
      )
      if (goodEntry) return { kind: 'stale-good', entry: goodEntry, signals: inspection.signals }
      return { kind: 'rejected', fill: result, inspection }
    }
    const entry = buildEntry(result.html, inspection, env, now())
    if (!entry) {
      if (goodEntry) return { kind: 'stale-good', entry: goodEntry, signals: ['too-many-hashes'] }
      return { kind: 'rejected', fill: result, inspection }
    }
    if (s.generation !== generationAtStart) {
      // 填充期间发生失效：本次模板可能已旧，不回写；下个请求重填。
      // 本次响应仍可下发（MISS 未入缓存语义以 entry 形态返回）。
      return { kind: 'miss', entry }
    }
    s.entry = entry
    s.dirty = false
    return { kind: 'miss', entry }
  })()
  s.inflight = promise
  try {
    return await promise
  } finally {
    if (s.inflight === promise) s.inflight = null
  }
}

/** 降级透传响应组装 hash CSP（与填充 HTML 配对，off 档不下发）。 */
export function buildRejectedFillCsp(
  inspection: HomeHtmlInspection,
  env: Record<string, string | undefined>,
): { headerName: 'Content-Security-Policy' | 'Content-Security-Policy-Report-Only'; value: string } | null {
  const mode = resolveCspMode(env)
  if (mode === 'off') return null
  const reportUri = env.NAVHUB_CSP_REPORT_URI || '/api/csp-report'
  return {
    headerName: mode === 'enforce' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only',
    value: buildCspHeaderValue({
      mode: { kind: 'hash', hashes: inspection.hashes },
      reportUri,
      posthogHost: env.NEXT_PUBLIC_POSTHOG_HOST,
    }),
  }
}
