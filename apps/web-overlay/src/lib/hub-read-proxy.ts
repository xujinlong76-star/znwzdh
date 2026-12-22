/**
 * 公开只读代理：把 Web 层的裸 `/api/sites`、`/api/categories`、`/api/hotlist`
 * 转发到中枢的同名路由。
 *
 * 为什么需要：这些路由只在 Fastify 中枢（apps/api）注册，Web 层没有处理器、
 * 也没有 rewrite；单层 web 部署（NavSphere tier web）下裸地址无人 serve，
 * 直接返回 Next.js 404（2026-12-10 58q8.com 实测：/api/sites、/api/categories、
 * /api/hotlist 全是 404，/hot 页因此空态）。内部页面不受影响（服务端经 hubGet
 * 直连中枢），受影响的是直接打该地址的外部调用方（浏览器、采集 cron、SEO 审计）。
 *
 * 为什么不用 next.config.js rewrite：目标地址构建期固化，改中枢地址必须重构建
 * （与 /api/hub/[...path]/route.ts 同一理由）；本代理在运行时读
 * NAVHUB_STORAGE_BASE_URL，中枢换地址只需重启前端进程。
 *
 * 为什么不复用 /api/hub/* 的 forward：那条隧道按枢纽 scope 判决，read/write/admin
 * 一律要求管理员会话——匿名打 /api/hub/sites 会 401（按设计）。这里是公开读
 * 入口：只代理 GET，不转发 Authorization，不注入任何管理凭据；权限仍由中枢按
 * 各路由自己的 scope 裁决（开放模式下匿名可读；鉴权模式下 read-scope 路由匿名
 * 401，与直连中枢一致，不扩大权限面）。
 *
 * 超时 / 缓存头 / 空体判定复用 @/lib/hub-proxy（与 /api/hub 代理同一套）；
 * SSRF 钉死 host + 重定向复验复用 @/lib/ssrf-guard。
 */
import { NextResponse } from 'next/server'
import { hubBaseUrl } from '@/lib/hub-base-url'
import {
  createDeadline,
  decodeBody,
  forwardCorrelationHeaders,
  isNullBodyStatus,
  isTextContentType,
  MAX_UPSTREAM_RESPONSE_BYTES,
  pickResponseHeaders,
  readBodyLimited,
  sanitizeForwardedFor,
  UpstreamBodyTooLargeError,
  upstreamTimeoutMs,
} from '@/lib/hub-proxy'
import {
  buildPinnedHubUrl,
  guardedFetch,
  hubGuardOptions,
  SsrfBlockedError,
} from '@/lib/ssrf-guard'

/** 运行时读中枢地址（每次调用都读，测试可改 env；与 /api/hub 代理同一口径）。 */
function hubBase(): string {
  return hubBaseUrl()
}

/**
 * GET 代理到中枢同名公开读路由。
 * @param request 传入请求（取查询串、XFF、取消信号）
 * @param segments 中枢路径段，如 ['sites']、['sites', id, 'similar']
 */
export async function proxyHubRead(
  request: Request,
  segments: string[],
): Promise<Response> {
  const base = hubBase()
  const normalizedBase = base.endsWith('/api') ? base.slice(0, -4) : base
  const url = new URL(request.url)
  const timeoutMs = upstreamTimeoutMs(undefined, segments, 'GET')
  const deadline = createDeadline(timeoutMs)
  /**
   * 客户端断开也要能掐断上游。`createDeadline` 只认自己的定时器，所以在这里
   * 并一路 `request.signal`（与 /api/hub 代理同一做法）。
   */
  const upstreamSignal = AbortSignal.any([deadline.signal, request.signal])
  try {
    const target = buildPinnedHubUrl(normalizedBase, segments, url.search).toString()
    const headers: Record<string, string> = { Accept: 'application/json' }
    // 条件请求透传：上游才能回 304 省掉重复传输（见 hub-proxy 的转发表）。
    const ifNoneMatch = request.headers.get('if-none-match')
    if (ifNoneMatch) headers['if-none-match'] = ifNoneMatch
    const xff = sanitizeForwardedFor(request.headers.get('x-forwarded-for'))
    if (xff) headers['x-forwarded-for'] = xff
    // 请求关联头转发：中枢日志与响应 x-request-id 才能与客户端 trace 对账
    forwardCorrelationHeaders(request.headers, headers)
    const { response: upstream } = await guardedFetch(
      target,
      {
        ...hubGuardOptions(normalizedBase),
        timeoutMs,
        maxBytes: MAX_UPSTREAM_RESPONSE_BYTES,
        signal: upstreamSignal,
      },
      { method: 'GET', headers, cache: 'no-store' },
    )

    const responseHeaders = pickResponseHeaders(upstream.headers)

    // 304/204/205 按 HTTP 规定不能带 body：给 '{}' 会直接抛 TypeError
    if (isNullBodyStatus(upstream.status)) {
      return new NextResponse(null, { status: upstream.status, headers: responseHeaders })
    }

    const contentType = upstream.headers.get('content-type') ?? 'application/json'
    // 二进制响应按字节透传：走 .text() 会按 UTF-8 解码把内容解码坏
    if (!isTextContentType(contentType)) {
      const bytes = await readBodyLimited(upstream.body, MAX_UPSTREAM_RESPONSE_BYTES, upstream.headers)
      return new Response(bytes as BodyInit, { status: upstream.status, headers: responseHeaders })
    }

    const bytes = await readBodyLimited(upstream.body, MAX_UPSTREAM_RESPONSE_BYTES, upstream.headers)
    const text = decodeBody(bytes)
    // 中枢返回空体时给 {}，避免前端 JSON.parse 炸裂
    return new NextResponse(text || '{}', { status: upstream.status, headers: responseHeaders })
  } catch (error) {
    // SSRF 2026-11-25：非法路径段或重定向逃离钉死的 host——不是上游故障，403 明说。
    if (error instanceof SsrfBlockedError) {
      return NextResponse.json(
        { error: '上游重定向目标不在允许范围内', code: 'hub_upstream_redirect_blocked' },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      )
    }
    if (error instanceof UpstreamBodyTooLargeError) {
      return NextResponse.json(
        { error: '中枢响应体超过代理上限', code: 'hub_upstream_too_large', retryable: false },
        { status: 502, headers: { 'cache-control': 'no-store' } },
      )
    }
    /**
     * 三态分不开就会说谎：合并信号后 `deadline.signal.aborted` 不再等价于「等到期限」——
     * 用户按「停止」也会走到这里，此前一律记成 504 + console.error，
     * 等于把一次正常取消写成一条上游故障（与 /api/hub 代理同一做法）。
     */
    const clientGone = request.signal.aborted
    if (clientGone) {
      console.info('[hub-read-proxy] client closed before upstream answered:', segments.join('/'))
      // 已经没有人接收这个响应体，不再拼 JSON，也不补 cookie
      return new NextResponse(null, { status: 499, headers: { 'cache-control': 'no-store' } })
    }
    const timedOut = deadline.signal.aborted
    // 超时与"中枢没起来"要能分辨：前者是 504（外部依赖慢），后者是 502（连不上）
    console.error('[hub-read-proxy] upstream ' + (timedOut ? 'timeout' : 'unavailable') + ':', error)
    return NextResponse.json(
      {
        error: timedOut
          ? `58q8中枢响应超时（代理等待 ${Math.round(timeoutMs / 1000)} 秒后中断，不是中枢坏了）`
          : '58q8中枢不可用',
        code: timedOut ? 'hub_upstream_timeout' : 'hub_upstream_unavailable',
        retryable: true,
        timeoutMs,
      },
      { status: timedOut ? 504 : 502, headers: { 'cache-control': 'no-store' } },
    )
  } finally {
    deadline.clear()
  }
}
