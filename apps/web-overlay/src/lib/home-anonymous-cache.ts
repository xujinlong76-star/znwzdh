/**
 * 首页匿名 HTML 模板缓存 + 每请求 CSP nonce 片段化重签（2026-12-24）。
 *
 * 架构取舍（方案三选一）：
 * - 方案 1（静态壳 + 登录岛屿）：Next 16 Cache Components 下关 connection()
 *   会使内联 __next_f 脚本无 nonce，无 'unsafe-inline' 则须为每段内联脚本计算
 *   并下发动态 SHA-256 哈希，CSP 头膨胀且对 RSC 分块脆弱；
 * - 方案 2（匿名 s-maxage + SWR + 登录绕过）：对含 nonce 的 HTML 设 s-maxage
 *   会让共享代理/CDN 在 TTL 内复用同一 nonce（攻击者抓取一次即可做反射 XSS
 *   利用），且默认 Nginx proxy_cache 忽略 Vary: Cookie，存在串用户风险；
 * - 方案 3（本模块 · nonce 片段化）：保留 layout.tsx 的 connection() 与全量
 *   enforce CSP（每请求唯一 122 位加密 nonce、无 'unsafe-inline'、无
 *   'strict-dynamic'、保留全部预绘脚本哈希）。只在 Node 进程内缓存**纯匿名
 *   标准视图** GET/HEAD / 的完整 HTML 模板（每轮填充自带随机 templateNonce），
 *   每次命中用新的随机 requestNonce 逐字重签后再回源。对外响应一律带
 *   Cache-Control: private, no-cache, must-revalidate + Vary，阻止共享代理
 *   缓存含 nonce 的 HTML（既杜绝 nonce 复用，也杜绝反代忽略 Vary 串用户）。
 *
 * 安全红线：
 * - 任何携带 Cookie（登录态 / nav_view_mode / 任意未知 cookie）、Authorization、
 *   Proxy-Authorization、x-navhub-subject、RSC/Next 内部导航头、非空 query 或
 *   非 GET/HEAD 的请求一律 BYPASS + private, no-store, max-age=0, must-revalidate；
 * - 仅允许服务端自身用进程内随机令牌（constant-time 比较）发起回环填充，
 *   外部伪造 x-navhub-home-cache-fill 一律当不可信请求处理；
 * - 非 200、Set-Cookie、非 HTML、截断（非 </html> 结尾）、degradedCatalog:true
 *   或超字节上限响应绝不入缓存；
 * - 并发冷启 single-flight 只发一次源站渲染；写侧失效递增 generation，
 *   防止在途旧填充回写覆盖最新失效态。
 */
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import {
  buildCspHeaderValue,
  buildReportingEndpointsValue,
  cspNonceEnabled,
  resolveCspMode,
} from '@/lib/csp-policy'

export const HOME_CACHE_TTL_MS = 60_000
export const HOME_CACHE_SWR_MS = 300_000
export const HOME_CACHE_STALE_IF_ERROR_MS = 30 * 60_000
export const HOME_CACHE_FAIL_COOLDOWN_MS = 5_000
export const HOME_CACHE_MAX_BYTES = 2_000_000
export const HOME_CACHE_FILL_TIMEOUT_MS = 12_000
export const HOME_CACHE_FILL_HEADER = 'x-navhub-home-cache-fill'
export const HOME_CACHE_FILL_NONCE_HEADER = 'x-navhub-fill-nonce'

const HOME_CACHE_VARY = 'Cookie, Authorization, RSC, Next-Router-State-Tree'
const HOME_CACHE_BYPASS_CC = 'private, no-store, max-age=0, must-revalidate'
const HOME_CACHE_STAMPED_CC = 'private, no-cache, must-revalidate'

export interface HomeCacheFillResult {
  status: number
  headers: Headers
  html: string
  templateNonce: string
}

export type HomeCacheEligibility =
  | { eligible: true }
  | {
      eligible: false
      reason:
        | 'disabled'
        | 'method'
        | 'path'
        | 'query'
        | 'cookie'
        | 'auth'
        | 'rsc'
        | 'csp-mode'
    }

interface CachedHomeEntry {
  html: string
  templateNonce: string
  createdAt: number
  generation: number
  byteLength: number
}

interface HomeCacheSingleton {
  entry: CachedHomeEntry | null
  inflight: { generation: number; promise: Promise<CachedHomeEntry | null> } | null
  generation: number
  failCooldownUntil: number
  fillToken: string
}

const SINGLETON_KEY = Symbol.for('navhub.homeAnonymousHtmlCache.v1')

function randomHexToken(bytes = 16): string {
  const buf = new Uint8Array(bytes)
  crypto.getRandomValues(buf)
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('')
}

function getSingleton(): HomeCacheSingleton {
  const g = globalThis as unknown as Record<symbol, HomeCacheSingleton | undefined>
  if (!g[SINGLETON_KEY]) {
    const initial: HomeCacheSingleton = {
      entry: null,
      inflight: null,
      generation: 1,
      failCooldownUntil: 0,
      fillToken: randomHexToken(16),
    }
    Object.defineProperty(g, SINGLETON_KEY, {
      value: initial,
      writable: false,
      configurable: true,
      enumerable: false,
    })
  }
  return g[SINGLETON_KEY]!
}

/** 恒定时间字符串比较（零 node:crypto 依赖，兼容 proxy 运行时）。 */
function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder()
  const ab = enc.encode(a)
  const bb = enc.encode(b)
  if (ab.length !== bb.length || ab.length === 0) return false
  let diff = 0
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i]
  return diff === 0
}

/** 校验回环填充令牌（只有本进程内部发起的填充请求能匹配）。 */
export function verifyInternalFillToken(provided: string | null): boolean {
  if (!provided) return false
  return constantTimeEqual(provided, getSingleton().fillToken)
}

/** 取得本进程内部填充令牌（仅限 proxy 回环自调使用，绝不下发响应）。 */
export function getInternalFillToken(): string {
  return getSingleton().fillToken
}

/** 是否启用匿名首页模板缓存（逃生门：NAVHUB_HOME_CACHE=0）。 */
export function homeAnonymousCacheEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.NAVHUB_HOME_CACHE !== '0'
}

/** 严格匿名判定：任何 Cookie/鉴权/个性化/RSC/query/非 GET-HEAD 一律 BYPASS。 */
export function classifyHomeCacheRequest(
  req: NextRequest,
  env: Record<string, string | undefined> = process.env,
): HomeCacheEligibility {
  if (!homeAnonymousCacheEnabled(env)) return { eligible: false, reason: 'disabled' }
  if (!cspNonceEnabled(env) || resolveCspMode(env) === 'off') {
    return { eligible: false, reason: 'csp-mode' }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return { eligible: false, reason: 'method' }
  }
  if (req.nextUrl.pathname !== '/') {
    return { eligible: false, reason: 'path' }
  }
  if (req.nextUrl.search.length > 0) {
    return { eligible: false, reason: 'query' }
  }
  const cookie = req.headers.get('cookie')
  if (cookie && cookie.trim().length > 0) {
    return { eligible: false, reason: 'cookie' }
  }
  if (
    req.headers.get('authorization') ||
    req.headers.get('proxy-authorization') ||
    req.headers.get('x-navhub-subject') ||
    req.headers.get('x-navhub-internal-token') ||
    req.headers.get('x-navhub-session') ||
    req.headers.get('x-forwarded-user') ||
    req.headers.get('x-auth-request-user') ||
    req.headers.get('x-auth-request-email') ||
    req.headers.get('cf-access-authenticated-user-email')
  ) {
    return { eligible: false, reason: 'auth' }
  }
  if (
    req.headers.get('rsc') ||
    req.headers.get('next-router-state-tree') ||
    req.headers.get('next-router-prefetch') ||
    req.headers.get('next-router-segment-prefetch') ||
    req.headers.get('next-action') ||
    req.headers.get('next-url') ||
    req.headers.get('x-nextjs-data') ||
    req.headers.get('x-middleware-subrequest') ||
    req.headers.get('x-middleware-invoke')
  ) {
    return { eligible: false, reason: 'rsc' }
  }
  return { eligible: true }
}

/** 给旁路或回环失败兜底响应补齐防串/禁缓存头。 */
export function applyHomeCacheBypassHeaders(response: NextResponse): NextResponse {
  response.headers.set('X-Home-Cache', 'BYPASS')
  response.headers.set('Cache-Control', HOME_CACHE_BYPASS_CC)
  response.headers.set('Vary', HOME_CACHE_VARY)
  return response
}

/** 回环填充失败/降级兜底头：private, no-store 防止浏览器或代理固化残缺/降级响应。 */
export function applyHomeCacheErrorBypassHeaders(response: NextResponse): NextResponse {
  response.headers.set('X-Home-Cache', 'BYPASS-FILL-ERROR')
  response.headers.set('Cache-Control', HOME_CACHE_BYPASS_CC)
  response.headers.set('Vary', HOME_CACHE_VARY)
  return response
}

/** 仅允许完整、非降级、无 Set-Cookie、带 templateNonce 的 200 HTML 入缓存。 */
export function isCacheableHomeResponse(res: HomeCacheFillResult): boolean {
  if (res.status !== 200) return false
  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('text/html')) return false
  if (res.headers.has('set-cookie')) return false
  if (!res.templateNonce || res.templateNonce.length < 16) return false
  if (!res.html || !res.html.includes(res.templateNonce)) return false
  if (!/<\/html>\s*$/i.test(res.html)) return false
  if (res.html.includes('degradedCatalog":true') || res.html.includes('degradedCatalog\\":true')) {
    return false
  }
  const bytes = new TextEncoder().encode(res.html).byteLength
  if (bytes <= 0 || bytes > HOME_CACHE_MAX_BYTES) return false
  return true
}

/** 逐字替换模板 nonce 为每请求唯一 nonce（split/join，零正则特殊字符风险）。 */
export function stampHomeHtmlNonce(
  html: string,
  templateNonce: string,
  requestNonce: string,
): string {
  return html.split(templateNonce).join(requestNonce)
}

/** 写侧主动失效匿名首页缓存（递增 generation 防止在途旧填充回写）。 */
export function invalidateHomeAnonymousCache(): void {
  const s = getSingleton()
  s.generation += 1
  s.entry = null
  s.inflight = null
  s.failCooldownUntil = 0
}

/** 测试隔离专用：清空缓存与在途状态。 */
export function resetHomeAnonymousCacheForTests(): void {
  invalidateHomeAnonymousCache()
}

/** 测试只读探针：验证单槽有界内存与无悬空 inflight。 */
export function getHomeCacheStatsForTests() {
  const s = getSingleton()
  return {
    hasEntry: s.entry !== null,
    byteLength: s.entry?.byteLength ?? 0,
    inflightActive: s.inflight !== null,
    generation: s.generation,
    failCooldownUntil: s.failCooldownUntil,
  }
}

/** 构建与 next.config.js 同口径的基础安全头 + 每请求 nonce CSP。 */
function buildStampedHeaders(
  ageSec: number,
  cacheState: 'HIT' | 'STALE' | 'STALE-ERROR' | 'MISS',
  requestNonce: string,
  env: Record<string, string | undefined>,
): Headers {
  const mode = resolveCspMode(env)
  const reportUri = env.NAVHUB_CSP_REPORT_URI || '/api/csp-report'
  const headerName =
    mode === 'enforce'
      ? 'Content-Security-Policy'
      : 'Content-Security-Policy-Report-Only'
  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': HOME_CACHE_STAMPED_CC,
    Vary: HOME_CACHE_VARY,
    'X-Home-Cache': cacheState,
    'X-Home-Cache-Age': String(Math.max(0, Math.floor(ageSec))),
    [headerName]: buildCspHeaderValue({
      nonce: requestNonce,
      reportUri,
      posthogHost: env.NEXT_PUBLIC_POSTHOG_HOST,
    }),
    'Reporting-Endpoints': buildReportingEndpointsValue(reportUri),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    Permissions: '',
    'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
    'Cross-Origin-Resource-Policy': 'same-site',
    'X-Permitted-Cross-Domain-Policies': 'none',
  })
  headers.delete('Permissions')
  if (env.NAVHUB_COOP !== 'off') {
    headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups')
  }
  const publicUrl = env.NAVHUB_PUBLIC_URL || ''
  const hsts =
    env.NAVHUB_HSTS === '1' ||
    (env.NAVHUB_HSTS !== '0' &&
      !publicUrl.startsWith('http://') &&
      (publicUrl.startsWith('https://') || env.NODE_ENV === 'production'))
  if (hsts) {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
  return headers
}

function makeStampedResponse(
  entry: CachedHomeEntry,
  req: NextRequest,
  cacheState: 'HIT' | 'STALE' | 'STALE-ERROR' | 'MISS',
  now: number,
  env: Record<string, string | undefined>,
): NextResponse {
  let requestNonce = btoa(crypto.randomUUID())
  while (requestNonce === entry.templateNonce) {
    requestNonce = btoa(crypto.randomUUID())
  }
  const ageSec = (now - entry.createdAt) / 1000
  const headers = buildStampedHeaders(ageSec, cacheState, requestNonce, env)
  if (req.method === 'HEAD') {
    return new NextResponse(null, { status: 200, headers })
  }
  const html = stampHomeHtmlNonce(entry.html, entry.templateNonce, requestNonce)
  return new NextResponse(html, { status: 200, headers })
}

function startFill(
  fill: () => Promise<HomeCacheFillResult | null>,
  nowFn: () => number,
  failCooldownMs: number,
): Promise<CachedHomeEntry | null> {
  const s = getSingleton()
  if (s.inflight && s.inflight.generation === s.generation) {
    return s.inflight.promise
  }
  const now = nowFn()
  if (now < s.failCooldownUntil) {
    return Promise.resolve(null)
  }
  const gen = s.generation
  const clear = (ref: { generation: number; promise: Promise<CachedHomeEntry | null> }) => {
    if (s.inflight === ref) s.inflight = null
  }
  const promise = (async (): Promise<CachedHomeEntry | null> => {
    try {
      const res = await fill()
      if (!res || !isCacheableHomeResponse(res)) {
        if (s.generation === gen) s.failCooldownUntil = nowFn() + failCooldownMs
        return null
      }
      // 失效竞态保护：若填充期间发生写侧失效，丢弃本次结果，绝不回写旧快照。
      if (s.generation !== gen) return null
      const entry: CachedHomeEntry = {
        html: res.html,
        templateNonce: res.templateNonce,
        createdAt: nowFn(),
        generation: gen,
        byteLength: new TextEncoder().encode(res.html).byteLength,
      }
      s.entry = entry
      s.failCooldownUntil = 0
      return entry
    } catch {
      if (s.generation === gen) s.failCooldownUntil = nowFn() + failCooldownMs
      return null
    }
  })()
  const ref = { generation: gen, promise }
  s.inflight = ref
  void promise.finally(() => clear(ref))
  return promise
}

/**
 * 尝试从匿名模板缓存响应首页请求。
 * - 不符合匿名资格返回 null（调用方须走旁路响应并加 BYPASS 头）；
 * - Fresh 命中返回 HIT + 每请求新 nonce；
 * - SWR 窗口命中返回 STALE + 每请求新 nonce，并异步 single-flight 刷新（受失败冷却保护）；
 * - 冷启/超窗执行 single-flight 填充：成功返回 MISS + 新 nonce；失败且存在有界
 *   stale-if-error 窗口内非降级快照则返回 STALE-ERROR + 新 nonce（抗雪崩）；否则 fail-open 返回 null。
 */
export async function tryServeHomeFromAnonymousCache(
  req: NextRequest,
  fill: () => Promise<HomeCacheFillResult | null>,
  options: {
    now?: number
    ttlMs?: number
    swrMs?: number
    staleIfErrorMs?: number
    failCooldownMs?: number
    env?: Record<string, string | undefined>
  } = {},
): Promise<NextResponse | null> {
  const env = options.env ?? process.env
  const eligibility = classifyHomeCacheRequest(req, env)
  if (!eligibility.eligible) return null

  const now = options.now ?? Date.now()
  const nowFn = () => options.now ?? Date.now()
  const ttlMs = options.ttlMs ?? HOME_CACHE_TTL_MS
  const swrMs = options.swrMs ?? HOME_CACHE_SWR_MS
  const staleIfErrorMs = options.staleIfErrorMs ?? HOME_CACHE_STALE_IF_ERROR_MS
  const failCooldownMs = options.failCooldownMs ?? HOME_CACHE_FAIL_COOLDOWN_MS
  const s = getSingleton()
  const entry = s.entry

  if (entry) {
    const age = now - entry.createdAt
    if (age <= ttlMs) {
      return makeStampedResponse(entry, req, 'HIT', now, env)
    }
    if (age <= ttlMs + swrMs) {
      // SWR：先吐重签后的旧快照，后台 single-flight 异步刷新（失败冷却防重试风暴）。
      void startFill(fill, nowFn, failCooldownMs)
      return makeStampedResponse(entry, req, 'STALE', now, env)
    }
  }

  const filled = await startFill(fill, nowFn, failCooldownMs)
  if (filled) return makeStampedResponse(filled, req, 'MISS', now, env)
  if (entry && now - entry.createdAt <= ttlMs + swrMs + staleIfErrorMs) {
    return makeStampedResponse(entry, req, 'STALE-ERROR', now, env)
  }
  return null
}

/** 构造仅允许本机回环的首页填充 URL（严禁透传用户 Host 头，防 SSRF/缓存投毒）。 */
export function buildLoopbackHomeFillUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const rawPort = Number(env.PORT ?? '3000')
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 3000
  return `http://127.0.0.1:${port}/`
}

/** 通过本机回环渲染一次纯匿名标准首页以填充模板缓存（不透传任何用户 Cookie/鉴权头）。 */
export async function fetchLoopbackHomeFill(
  env: Record<string, string | undefined> = process.env,
): Promise<HomeCacheFillResult | null> {
  try {
    const res = await fetch(buildLoopbackHomeFillUrl(env), {
      method: 'GET',
      headers: {
        accept: 'text/html',
        'accept-encoding': 'identity',
        [HOME_CACHE_FILL_HEADER]: getInternalFillToken(),
      },
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(HOME_CACHE_FILL_TIMEOUT_MS),
    })
    const templateNonce = res.headers.get(HOME_CACHE_FILL_NONCE_HEADER) ?? ''
    const html = await res.text()
    return {
      status: res.status,
      headers: res.headers,
      html,
      templateNonce,
    }
  } catch {
    return null
  }
}
