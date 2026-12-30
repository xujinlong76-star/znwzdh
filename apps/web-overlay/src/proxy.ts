import { isAdminAccessAllowed, type AdminUserLike } from '@/lib/auth.config'
import { hubBaseUrl } from '@/lib/hub-base-url'
import { NextResponse, type NextRequest } from 'next/server'
import { NAV_VIEW_MODE_COOKIE, parseViewModeCookie } from '@/lib/modular/view-mode-cookie'
import { gateDetailRequest } from '@/lib/detail-gate'
import { resolvePublicAliasRedirect } from '@/lib/public-alias-redirects'
import { sitesQueryRedirectTarget } from '@/lib/search-page'
import { notFoundHtml } from '@/lib/not-found-html'
import { HTML_LANG_HEADER, resolveHtmlLangForPath } from '@/lib/html-lang-prepaint'
import {
  buildCspHeaderValue,
  buildReportingEndpointsValue,
  cspNonceEnabled,
  resolveCspMode,
} from '@/lib/csp-policy'
import {
  HOME_CACHE_HIT_CC,
  HOME_CACHE_PRIVATE_NO_STORE_CC,
  HOME_CACHE_VARY,
  HOME_MICRO_CACHE_FILL_TIMEOUT_MS,
  HOME_MICRO_CACHE_FILL_WAIT_MS,
  buildRejectedFillCsp,
  classifyHomeCacheRequest,
  getOrFillHomeMicroCache,
  homeFillToken,
  recordCoalescedHomeQuery,
  sanitizeCircuitReason,
  tripHomeMicroCacheCircuit,
  type HomeCacheEntry,
  type HomeFillResult,
} from '@/lib/home-micro-cache'

/**
 * Edge 中间件（P2 之后）。
 *
 * ## 与 P1 的差别
 * 以前这里 `createAuthHandler(authConfig)` 构造一个 next-auth 实例，用 `auth(cb)`
 * 包装 /admin 守卫——等于每次 /admin 请求都在 edge 里解一次 JWT。
 * P2 之后 Web 不持有认证实例，改为**问一次 api 的会话端点**。
 *
 * ## P0-6 性能优化**未回退**（硬约束）
 * 首页 `/` 仍然只读 `nav_view_mode` Cookie 决定是否重写到 `/vm/[mode]`，
 * **完全不进认证路径**——不需要 cookie 解析、不需要网络查询。
 * 只有 `/admin/*` 才付出会话查询的成本。这条是既有性能决策，改动不碰。
 * A-03 v2 的存在性闸同理只对公开详情路径付出一次 hub 判定查询，
 * 首页与非详情路径零网络成本（planDetailGate 直接放行）。
 *
 * ## 为什么这里不用 `cookies()` / `readServerSession()`
 * 中间件没有 `next/headers` 的服务端上下文，且必须在请求进入前返回。
 * 直接从 `req` 取 cookie 头转发即可，逻辑与 readServerSession 同构但更轻。
 */

function apiBase(): string {
  return hubBaseUrl()
}

/** 问 api 要会话；失败/无会话一律返回 null（fail-closed）。 */
async function fetchAdminUser(req: NextRequest): Promise<AdminUserLike | null> {
  const cookie = req.headers.get('cookie') ?? ''
  if (!cookie) return null
  try {
    // 单跳自解（§6.2）：auth-nh/session 在 api 进程内验 cookie 并回治理会话，
    // 身份只来自验签结果；旧两跳（get-session 取 id 再带 subject）的等式恒真，
    // 已删除。带 subject 的严格绑定路径保留给 session-governance 等独立来源调用方。
    const res = await fetch(apiBase() + '/api/auth-nh/session', {
      method: 'GET',
      headers: { cookie, accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { userId?: unknown; email?: unknown; name?: unknown }
    if (typeof data.userId !== 'string' || !data.userId) return null
    return {
      id: data.userId,
      email: typeof data.email === 'string' ? data.email : null,
      name: typeof data.name === 'string' ? data.name : null,
    }
  } catch {
    return null
  }
}

/**
 * /admin 页面层守卫：未登录或非白名单一律回登录页。
 * 与 verifyAdminSession（API 守卫）、admin layout 共用 isAdminAccessAllowed 唯一口径。
 */
async function guardAdmin(req: NextRequest): Promise<NextResponse> {
  const user = await fetchAdminUser(req)

  if (!user) {
    const callbackUrl = req.url
    return NextResponse.redirect(
      new URL(`/auth/signin?callbackUrl=${encodeURIComponent(callbackUrl)}`, req.url),
    )
  }

  if (!isAdminAccessAllowed(user)) {
    const callbackUrl = req.url
    return NextResponse.redirect(
      new URL(
        `/auth/signin?callbackUrl=${encodeURIComponent(callbackUrl)}&error=AccessDenied`,
        req.url,
      ),
    )
  }
  return NextResponse.next()
}

/**
 * 统一入口（P0-6 优化，未回退）：
 * - 首页 `/` 仅读取 `nav_view_mode` Cookie 决定是否透明重写到 `/vm/[mode]`，
 *   **不进入任何认证路径**，彻底省去每次首页请求的会话/JWT 解码开销；
 * - 仅 `/admin/*` 路由执行管理员鉴权（一次会话端点查询）。
 */
export function resolveHomeViewModeRewrite(req: NextRequest): NextResponse | null {
  if (req.nextUrl.pathname !== '/') return null
  const mode = parseViewModeCookie(req.cookies.get(NAV_VIEW_MODE_COOKIE)?.value)
  if (mode && mode !== 'standard') {
    return NextResponse.rewrite(new URL(`/vm/${mode}`, req.nextUrl))
  }
  return NextResponse.next()
}

/** 首页视图模式重写目标（nonce 档下 proxy 用它构造带 x-nonce 的 rewrite）。 */
function resolveHomeViewModeTarget(req: NextRequest): URL | null {
  if (req.nextUrl.pathname !== '/') return null
  const mode = parseViewModeCookie(req.cookies.get(NAV_VIEW_MODE_COOKIE)?.value)
  if (mode && mode !== 'standard') return new URL(`/vm/${mode}`, req.nextUrl)
  return null
}

/**
 * CSP nonce 路线（§6.1，默认启用，NAVHUB_CSP_NONCE=0 时关闭回构建期路径）：
 * 按请求生成唯一 nonce，把 nonce 档 CSP 写进响应头，并以 x-nonce 请求头
 * 传给服务端组件（layout/JSON-LD 据此给内联脚本挂 nonce；Next 自身的
 * 内联启动脚本由框架读取响应头 CSP 自动挂 nonce）。
 *
 * 与构建期路径的分工：nonce 档下 next.config.js 不再下发 CSP（构建期与
 * 运行时同口径，默认两边都开；关须两边同设 NAVHUB_CSP_NONCE=0），档位
 * （enforce/report-only/off）改在本文件按运行时 env 求值——这是 nonce
 * 档与构建期档的唯一语义差别，见 docs/CSP-ROLLOUT.md。默认档位为
 * enforce（2026-12-07 拍板；dev 默认观察档，见 resolveCspMode）。未启用
 * nonce 时本函数恒返回 null，proxy 行为与改造前逐字一致（P0-6：首页
 * 不进认证路径的硬约束不回退——nonce 生成是本地随机数，不发网络请求）。
 */
interface CspNonceContext {
  nonce: string
  headerName: 'Content-Security-Policy' | 'Content-Security-Policy-Report-Only'
  headerValue: string
  reportingEndpoints: string
}

function buildCspNonceContext(): CspNonceContext | null {
  if (!cspNonceEnabled(process.env)) return null
  const mode = resolveCspMode(process.env)
  if (mode === 'off') return null
  const reportUri = process.env.NAVHUB_CSP_REPORT_URI || '/api/csp-report'
  // randomUUID 提供 122 位熵，base64 后作 nonce（Next 官方 nonce 模式同款做法）
  const nonce = btoa(crypto.randomUUID())
  return {
    nonce,
    headerName: mode === 'enforce' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only',
    headerValue: buildCspHeaderValue({
      nonce,
      reportUri,
      posthogHost: process.env.NEXT_PUBLIC_POSTHOG_HOST,
    }),
    reportingEndpoints: buildReportingEndpointsValue(reportUri),
  }
}

/**
 * 把 nonce 上下文落到响应：CSP 头 + Reporting-Endpoints；x-nonce 随请求头传给服务端组件。
 * 收口不变量（143 合并门 G1）：凡经本函数的文档响应，内部 html lang 头恒由
 * proxy 按 pathname 无条件覆写，与 CSP 档位无关——ctx 空有二因：nonce=0 时
 * 布局不读头（无害），CSP=off 且 nonce 开时布局仍按 cspNonceEnabled 读头，
 * 不覆写则伪造头直达布局且 /en 拿不到 en。ctx 空时不发明 x-nonce、不下发 CSP 头。
 */
/** 无条件剥离全部内部安全请求头，防客户端伪造 x-csp-mode: hash / x-home-fill-token / x-nonce 降级 CSP。 */
function stripInternalHeaders(headers: Headers): void {
  headers.delete('x-csp-mode')
  headers.delete('x-home-fill-token')
  headers.delete('x-nonce')
  headers.delete(HTML_LANG_HEADER)
}

function applyCspNonce(
  req: NextRequest,
  makeResponse: (requestHeaders: Headers) => NextResponse,
  ctx: CspNonceContext | null,
): NextResponse {
  const requestHeaders = new Headers(req.headers)
  stripInternalHeaders(requestHeaders)
  // 无条件覆写内部 html lang 头（防客户端伪造）：nonce 档下根布局本就已调
  // connection()，借此在 SSR 首字节直出 <html lang="en">，不再只靠客户端脚本。
  requestHeaders.set(HTML_LANG_HEADER, resolveHtmlLangForPath(req.nextUrl.pathname))
  if (!ctx) return makeResponse(requestHeaders)
  requestHeaders.set('x-nonce', ctx.nonce)
  // Next 官方 nonce 模式：请求头须同时带 CSP 本身，框架据此给自身脚本标签
  // 盖 nonce（只带 x-nonce 时框架脚本无 nonce，strict-dynamic 下会被拦）。
  requestHeaders.set(ctx.headerName, ctx.headerValue)
  const response = makeResponse(requestHeaders)
  response.headers.set(ctx.headerName, ctx.headerValue)
  response.headers.set('Reporting-Endpoints', ctx.reportingEndpoints)
  return response
}

function homeCacheResponse(
  req: NextRequest,
  html: string,
  cacheState: string,
  queryMode: 'canonical' | 'coalesced',
  cspPair: { headerName: 'Content-Security-Policy' | 'Content-Security-Policy-Report-Only'; value: string } | null,
  reportingEndpoints: string | null,
  isCacheHit: boolean,
  circuitState: 'closed' | 'recovered' = 'closed',
): NextResponse {
  const headers: Record<string, string> = {
    'content-type': 'text/html; charset=utf-8',
    // 严格 private（禁 public/s-maxage）：微缓存只在应用进程内承接匿名流量，避免共享反代串话
    'cache-control': isCacheHit ? HOME_CACHE_HIT_CC : HOME_CACHE_PRIVATE_NO_STORE_CC,
    vary: HOME_CACHE_VARY,
    'x-home-cache': cacheState,
    'x-home-cache-query': queryMode,
    'x-home-cache-circuit': circuitState,
  }
  if (cspPair) {
    if (cspPair.headerName === 'Content-Security-Policy') {
      headers['Content-Security-Policy'] = cspPair.value
    } else {
      headers['Content-Security-Policy-Report-Only'] = cspPair.value
    }
  }
  if (reportingEndpoints) headers['Reporting-Endpoints'] = reportingEndpoints
  return new NextResponse(req.method === 'HEAD' ? null : html, { status: 200, headers })
}

function entryResponse(
  req: NextRequest,
  entry: HomeCacheEntry,
  state: string,
  queryMode: 'canonical' | 'coalesced',
  circuitState: 'closed' | 'recovered' = 'closed',
): NextResponse {
  return homeCacheResponse(
    req,
    entry.html,
    state,
    queryMode,
    entry.cspHeaderName && entry.cspValue
      ? { headerName: entry.cspHeaderName, value: entry.cspValue }
      : null,
    entry.reportingEndpoints,
    true,
    circuitState,
  )
}

async function fillHomeFromOrigin(req: NextRequest, externalSignal?: AbortSignal): Promise<HomeFillResult | null> {
  const rawPort = process.env.PORT || req.nextUrl.port || '3000'
  const port = /^\d{1,5}$/.test(rawPort) ? rawPort : '3000'
  const timeoutSignal = AbortSignal.timeout(HOME_MICRO_CACHE_FILL_TIMEOUT_MS)
  const signal =
    externalSignal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : externalSignal ?? timeoutSignal
  const res = await fetch(`http://127.0.0.1:${port}/`, {
    method: 'GET',
    headers: {
      accept: 'text/html',
      'accept-language': 'zh-CN',
      'x-csp-mode': 'hash',
      'x-home-fill-token': homeFillToken(),
    },
    redirect: 'manual',
    cache: 'no-store',
    signal,
  })
  return {
    status: res.status,
    html: await res.text(),
    contentType: res.headers.get('content-type'),
    setCookie: res.headers.has('set-cookie'),
  }
}

type HomeMicroCacheResult =
  | { kind: 'handled'; response: NextResponse }
  | { kind: 'bypass'; mode: 'disabled' | 'personalized' }

async function handleHomeMicroCache(
  req: NextRequest,
  csp: CspNonceContext | null,
): Promise<HomeMicroCacheResult> {
  const verdict = classifyHomeCacheRequest(
    {
      method: req.method,
      pathname: req.nextUrl.pathname,
      search: req.nextUrl.search,
      headers: req.headers,
    },
    process.env,
  )
  if (!verdict.eligible) {
    // 逃生门关闭态与非 production 态不改响应 Cache-Control / Vary（与主干行为完全一致）
    if (verdict.reason === 'disabled' || verdict.reason === 'non-production') {
      return { kind: 'bypass', mode: 'disabled' }
    }
    return { kind: 'bypass', mode: 'personalized' }
  }
  if (verdict.queryMode === 'coalesced') recordCoalescedHomeQuery()
  const fillAbort = new AbortController()
  const outcomePromise = getOrFillHomeMicroCache(() => fillHomeFromOrigin(req, fillAbort.signal), process.env)
  let waitTimer: ReturnType<typeof setTimeout> | undefined
  const outcome = await Promise.race([
    outcomePromise,
    new Promise<null>((resolve) => {
      waitTimer = setTimeout(() => resolve(null), HOME_MICRO_CACHE_FILL_WAIT_MS)
    }),
  ])
  if (waitTimer !== undefined) clearTimeout(waitTimer)
  if (!outcome) {
    // 先熔断（递增 generation 防 AbortError 重复开熔断），再中止在途填充避免双渲染
    tripHomeMicroCacheCircuit('fill-timeout')
    fillAbort.abort()
    const response = applyCspNonce(req, (headers) => NextResponse.next({ request: { headers } }), csp)
    response.headers.set('cache-control', HOME_CACHE_PRIVATE_NO_STORE_CC)
    response.headers.set('vary', HOME_CACHE_VARY)
    response.headers.set('x-home-cache', 'BYPASS-fill-timeout')
    response.headers.set('x-home-cache-circuit', 'open')
    response.headers.set('x-home-cache-circuit-reason', 'fill-timeout')
    return { kind: 'handled', response }
  }
  switch (outcome.kind) {
    case 'hit':
      return { kind: 'handled', response: entryResponse(req, outcome.entry, 'HIT', verdict.queryMode) }
    case 'miss':
      return {
        kind: 'handled',
        response: entryResponse(
          req,
          outcome.entry,
          'MISS',
          verdict.queryMode,
          outcome.recovered ? 'recovered' : 'closed',
        ),
      }
    case 'stale-good':
      return { kind: 'handled', response: entryResponse(req, outcome.entry, 'STALE-GOOD', verdict.queryMode) }
    case 'rejected': {
      // 冷态降级页：透传但不入缓存，private no-store，下个请求健康恢复即重填
      const primarySignal = sanitizeCircuitReason(
        outcome.primarySignal ?? outcome.inspection.signals[0] ?? 'rejected',
      )
      if (outcome.cspFallback === 'nonce') {
        const response = applyCspNonce(req, (headers) => NextResponse.next({ request: { headers } }), csp)
        response.headers.set('cache-control', HOME_CACHE_PRIVATE_NO_STORE_CC)
        response.headers.set('vary', HOME_CACHE_VARY)
        response.headers.set('x-home-cache', `BYPASS-${primarySignal}`)
        response.headers.set('x-home-cache-query', verdict.queryMode)
        response.headers.set('x-home-cache-circuit', 'closed')
        response.headers.set('x-home-cache-csp-fallback', 'nonce')
        return { kind: 'handled', response }
      }
      const rejectedCsp = buildRejectedFillCsp(outcome.inspection, process.env)
      const reportUri = process.env.NAVHUB_CSP_REPORT_URI || '/api/csp-report'
      return {
        kind: 'handled',
        response: homeCacheResponse(
          req,
          outcome.fill.html,
          `BYPASS-${primarySignal}`,
          verdict.queryMode,
          rejectedCsp,
          rejectedCsp ? `csp-endpoint="${reportUri}"` : null,
          false,
        ),
      }
    }
    case 'unavailable': {
      const safeReason = sanitizeCircuitReason(outcome.reason)
      const safeCircuitReason = sanitizeCircuitReason(outcome.circuitReason ?? outcome.reason)
      const response = applyCspNonce(req, (headers) => NextResponse.next({ request: { headers } }), csp)
      response.headers.set('cache-control', HOME_CACHE_PRIVATE_NO_STORE_CC)
      response.headers.set('vary', HOME_CACHE_VARY)
      response.headers.set('x-home-cache', `BYPASS-${safeReason}`)
      response.headers.set('x-home-cache-circuit', 'open')
      response.headers.set('x-home-cache-circuit-reason', safeCircuitReason)
      return { kind: 'handled', response }
    }
  }
}

/**
 * Edge 中间件：首页视图模式重写、/admin 守卫、公开详情页存在性闸，
 * 其余请求放行；nonce 档下为每个文档请求下发按请求 nonce 的 CSP。
 * @param req 请求
 * @returns 重写/守卫响应或放行
 */
export default async function proxy(req: NextRequest): Promise<NextResponse> {
  // 首页微缓存内部填充请求：严格校验进程内随机令牌 + GET / 才放行 hash 档；
  // 立即剥离令牌与 cookie，外部伪造头一律走 stripInternalHeaders 丢弃。
  if (
    req.nextUrl.pathname === '/' &&
    req.method === 'GET' &&
    req.headers.get('x-csp-mode') === 'hash' &&
    req.headers.get('x-home-fill-token') === homeFillToken()
  ) {
    const requestHeaders = new Headers(req.headers)
    stripInternalHeaders(requestHeaders)
    requestHeaders.delete('cookie')
    requestHeaders.delete('authorization')
    requestHeaders.set('x-csp-mode', 'hash')
    requestHeaders.set(HTML_LANG_HEADER, 'zh-CN')
    return NextResponse.next({ request: { headers: requestHeaders } })
  }
  const csp = buildCspNonceContext()
  // 公开别名真 308（2026-12-13 #643 部署后实测）：next.config redirects
  // 在 standalone 部署后未生效（/plugins 等仍 404），页面级
  // permanentRedirect 又会被流式壳冲成 200（/category/reg-*）。
  // proxy 在渲染前运行、判定随 server bundle 部署，是唯一不依赖
  // routes-manifest 的位置；口径见 lib/public-alias-redirects.ts，
  // query 原样保留。别名判定是纯本地计算，不进网络路径。
  const aliasTarget = resolvePublicAliasRedirect(req.nextUrl.pathname)
  if (aliasTarget) {
    const target = new URL(aliasTarget, req.nextUrl)
    target.search = req.nextUrl.search
    const response = NextResponse.redirect(target, 308)
    if (csp) {
      response.headers.set(csp.headerName, csp.headerValue)
      response.headers.set('Reporting-Endpoints', csp.reportingEndpoints)
    }
    return response
  }
  // /sites?q= 带词去任务搜索页（FIX-QUEUE #6，口径见 lib/search-page）：
  // 必须在 proxy 做，/sites 页面签名读 searchParams 会破 ISR 门禁。
  const sitesTarget = sitesQueryRedirectTarget(
    req.nextUrl.pathname,
    req.nextUrl.searchParams.get('q') ?? undefined,
  )
  if (sitesTarget) {
    const response = NextResponse.redirect(new URL(sitesTarget, req.nextUrl))
    if (csp) {
      response.headers.set(csp.headerName, csp.headerValue)
      response.headers.set('Reporting-Endpoints', csp.reportingEndpoints)
    }
    return response
  }
  if (req.nextUrl.pathname === '/') {
    const micro = await handleHomeMicroCache(req, csp)
    if (micro.kind === 'handled') return micro.response
    const target = resolveHomeViewModeTarget(req)
    const response = target
      ? applyCspNonce(req, (headers) => NextResponse.rewrite(target, { request: { headers } }), csp)
      : applyCspNonce(req, (headers) => NextResponse.next({ request: { headers } }), csp)
    // 仅在微缓存开启且因身份/个性化/RSC/敏感 query 旁路时写 private no-store + Vary；
    // NAVHUB_HOME_MICRO_CACHE=0 逃生门或非 production 关闭态不改 Cache-Control/Vary。
    if (micro.mode === 'personalized') {
      response.headers.set('cache-control', HOME_CACHE_PRIVATE_NO_STORE_CC)
      response.headers.set('vary', HOME_CACHE_VARY)
    }
    return response
  }
  if (req.nextUrl.pathname.startsWith('/admin')) {
    const guarded = await guardAdmin(req)
    // 守卫放行（next）一律走收口（G1：裸 next 会透传原始头含伪造 lang 头）；
    // 重定向响应不渲染布局，原样返回，csp 非空时只补 CSP 头（现状不变）。
    if (guarded.headers.has('location')) {
      if (csp) {
        guarded.headers.set(csp.headerName, csp.headerValue)
        guarded.headers.set('Reporting-Endpoints', csp.reportingEndpoints)
      }
      return guarded
    }
    return applyCspNonce(req, (headers) => NextResponse.next({ request: { headers } }), csp)
  }
  // A-03 v2 存在性闸：Cache Components 下页面级 notFound() 只能产出
  // 软 404（静态壳先刷 200，2026-12-11 生产栈实测），真状态码必须在
  // 渲染前判定。闸只拦 hub 确认不存在的详情路径，故障 fail-open 放行
  // 给页面降级渲染（判定口径见 lib/detail-gate.ts）。命中时直接回
  // 404 响应体（不 rewrite 到路由：PPR 壳/路由缓存会把状态码冲回
  // 200，build11/build12 冷矩阵实测，见 lib/not-found-html.ts）。
  const verdict = await gateDetailRequest(req.nextUrl.pathname)
  if (typeof verdict === 'object') {
    // 旧 UUID → slug 单跳 301（页面 permanentRedirect 只有 308，见 detail-gate）
    const target = new URL(verdict.redirect, req.url)
    target.search = req.nextUrl.search
    return NextResponse.redirect(target, 301)
  }
  if (verdict === 'notfound') {
    const headers: Record<string, string> = {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'private, no-cache, no-store, max-age=0, must-revalidate',
      'x-robots-tag': 'noindex, follow',
    }
    if (csp) {
      headers[csp.headerName] = csp.headerValue
      headers['Reporting-Endpoints'] = csp.reportingEndpoints
    }
    return new NextResponse(notFoundHtml(req.nextUrl.pathname), { status: 404, headers })
  }
  return applyCspNonce(req, (headers) => NextResponse.next({ request: { headers } }), csp)
}

export const config = {
  // nonce 档需要覆盖全部文档路由（含存在性闸的公开详情路径）；API、构建
  // 产物与 public 静态文件不进 proxy（静态文件带 CSP 头无意义，sw.js
  // 更不能被文档策略误伤）。非 nonce 档下宽 matcher 只是多一次本地 env
  // 判断 + 详情路径一次 hub 判定，不进认证路径（P0-6 不回退）。
  matcher: [
    '/((?!api|_next/static|_next/image|favicon.ico|sw.js|manifest.webmanifest|robots.txt|sitemap.xml|brand-icons|assets|xiaomaomao|icons).*)',
  ],
}
