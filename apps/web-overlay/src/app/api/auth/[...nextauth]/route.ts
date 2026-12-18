import { fetchWithTimeout } from '@/lib/outbound-fetch'
import { hubBaseUrl } from '@/lib/hub-base-url'
import { NextResponse, type NextRequest } from 'next/server'
import { readResponseLimited, UpstreamBodyTooLargeError } from '@/lib/hub-proxy'

/**
 * 认证端点透明转发（ADR-0012 §4 · P2）。
 *
 * 认证宿主在 `apps/api`（ADR 已双签定案：Web 不直连 DB，保持「Web ← BFF → API ← DB」
 * 分层），本文件把 `/api/auth/*` 原样转给 api 侧 better-auth handler。
 *
 * **对外契约零变化**：目录名 `[...nextauth]` 与路径前缀 `/api/auth/*` 都不改——
 * 反代、浏览器、既有书签看到的地址与之前完全一致，变的只是后面接的实现。
 *
 * ## Set-Cookie 为什么必须逐字节透传
 * better-auth 签发的是 `better-auth.session_token=...; Max-Age=...; Path=/; HttpOnly; SameSite=Lax`
 * （生产 https 下由 baseURL 自动加 `__Secure-` 前缀）。如果这里经 Next 的 cookie
 * 辅助方法（`response.cookies.set`）重写，会被重新序列化：可能丢 `__Secure-`、
 * 丢 `HttpOnly`、或把多次 `Set-Cookie` 合并成一条（多 cookie 场景直接丢一半）。
 * 表现为「生产登录成功即掉线」且极难定位，所以这里用 `new Response(body, { headers })`
 * 直接把上游 headers 原样交出去，不碰任何 cookie API。
 *
 * ## 为什么不转发到 `next` 自身
 * 旧实现是 `export { GET, POST } from '@/lib/auth'`（同进程 next-auth）。
 * 现在宿主在另一个服务，必须真网络转发——这也正是 P2 想要的分层。
 */

/** api 基址：与既有 BFF 同一份 env 取值口径（不新增变量）。 */
function apiBase(): string {
  return hubBaseUrl()
}

/**
 * 转发时**不能**带的请求头：逐跳头与长度/编码类头由 undici 重新计算，
 * 原样透传会导致 `content-length` 与实际 body 不符而挂起。
 */
const STRIPPED_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-length',
  'content-encoding',
  'accept-encoding',
])

// 转发认证请求到中枢 API：去掉逐跳头，透传 Cookie
async function forward(
  req: NextRequest,
  path: string,
  adapt?: (payload: unknown) => unknown,
): Promise<Response> {
  const target = new URL(apiBase() + path)

  const headers = new Headers()
  req.headers.forEach((value, key) => {
    if (!STRIPPED_REQUEST_HEADERS.has(key.toLowerCase())) headers.set(key, value)
  })
  // 让 api 知道原始来源（它用 NAVHUB_PUBLIC_URL 做 baseURL 校验）
  const origin = req.headers.get('origin')
  if (origin && !headers.has('origin')) headers.set('origin', origin)

  const method = req.method.toUpperCase()
  const hasBody = method !== 'GET' && method !== 'HEAD'

  const upstream = await fetchWithTimeout(target, {
    method,
    headers,
    body: hasBody ? await req.arrayBuffer() : undefined,
    // 认证请求绝不能走缓存，否则登出后再请求可能拿到旧会话
    cache: 'no-store',
    redirect: 'manual',
  })

  // 逐字节透传响应头（尤其 Set-Cookie 的多条形式）
  const outHeaders = new Headers()
  upstream.headers.forEach((value, key) => {
    // fetch 已把多条 set-cookie 合并成逗号分隔串，Node 的 undici 提供 getSetCookie 取原始数组
    if (key.toLowerCase() === 'set-cookie') return
    outHeaders.set(key, value)
  })
  const rawCookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : []
  if (rawCookies.length > 0) {
    for (const c of rawCookies) outHeaders.append('set-cookie', c)
  } else {
    const single = upstream.headers.get('set-cookie')
    if (single) outHeaders.set('set-cookie', single)
  }

  // 上游响应体有界读（1MB 上限，SSRF-26）：认证响应是小 JSON，超限说明上游异常，
  // 直接 502，不无界读入内存。
  let body: Uint8Array | null = null
  if (method !== 'HEAD') {
    try {
      body = await readResponseLimited(upstream, 1 * 1024 * 1024)
    } catch (err) {
      if (err instanceof UpstreamBodyTooLargeError) {
        return new Response('upstream response too large', { status: 502, headers: outHeaders })
      }
      throw err
    }
  }

  // 形状适配只发生在 2xx 的 JSON 上：非 2xx 是 auth 自己的错误码，原样交给调用方
  if (adapt && upstream.ok && body) {
    const text = new TextDecoder().decode(body)
    try {
      const rewritten = JSON.stringify(adapt(text.trim() === '' ? null : JSON.parse(text)))
      outHeaders.delete('content-length')
      outHeaders.set('content-type', 'application/json')
      return new Response(rewritten, { status: upstream.status, headers: outHeaders })
    } catch {
      // 上游给的不是 JSON（异常实现/网关页）：不解，落回逐字节透传
    }
  }

  return new Response(body ? (body as BodyInit) : null, { status: upstream.status, headers: outHeaders })
}

type RouteContext = { params: Promise<{ nextauth: string[] }> }

/**
 * 客户端会话端点映射（2026-12-03 补，2026-12-18 与服务端同源）。
 *
 * 对外路径承诺「零变化」：浏览器只打 `/api/auth/session`。
 * 此前映射到 better-auth `/api/auth/get-session`，但那份响应不带
 * provider，客户端 canonicalUserId 只能猜 `github:<uuid>`，与服务端
 * `/api/auth-nh/session` 派生的 `credentials:<uuid>` 不一致——
 * SessionSync 每页重同步、同步一失败就按匿名广播，/me 已登录而
 * /favorites、/me/history、/me/settings 匿名（登录态分裂）。
 *
 * 现在客户端与服务端读**同一个** auth-nh/session（同一验签+治理+
 * provider），响应体换回 next-auth 形状 `{ user, expires } | null`，
 * user 白名单含 provider。未登录时 auth-nh 回 401，这里转成合法回答
 * 200 + 字面量 `null`（客户端已按此实现，见 client-session.ts）；
 * 上游真故障（非 401 的非 2xx / 不可达）仍按故障透传，不谎称匿名。
 */
const LEGACY_SESSION_PATH = 'session'

/** auth-nh `{ userId, email, name, provider, …治理 }` → `{ user, expires } | null`。 */
function toLegacySessionPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object') return null
  const raw = payload as Record<string, unknown>
  // 兼容旧 get-session 形状 { session, user }（上游回退时不至于全站掉线）
  const nested = raw.user && typeof raw.user === 'object' ? (raw.user as Record<string, unknown>) : null
  const id = typeof raw.userId === 'string' ? raw.userId : nested?.id
  if (typeof id !== 'string' || id === '') return null
  // 白名单挑字段，不整包转交：sid/passwordVersion 等治理列只应在
  // 服务端出现，不该进浏览器可读的响应。
  const picked: Record<string, unknown> = { id }
  for (const key of ['name', 'email', 'image', 'provider'] as const) {
    const value = raw[key] ?? nested?.[key]
    if (typeof value === 'string' && value) picked[key] = value
  }
  const session = raw.session as { expiresAt?: unknown } | null | undefined
  const rawExpires = session?.expiresAt
  const expires =
    typeof rawExpires === 'string'
      ? rawExpires
      : typeof rawExpires === 'number'
        ? new Date(rawExpires).toISOString()
        : null
  return { user: picked, expires }
}

/** 把 catch-all 段拼回 api 的 `/api/auth/<rest>`；`/session` 与服务端同源走 auth-nh。 */
async function handler(req: NextRequest, ctx: RouteContext): Promise<Response> {
  const { nextauth } = await ctx.params
  const rest = Array.isArray(nextauth) ? nextauth.join('/') : ''
  const search = req.nextUrl.search ?? ''
  const isLegacySession = req.method.toUpperCase() === 'GET' && rest === LEGACY_SESSION_PATH
  const upstreamPath = isLegacySession ? '/api/auth-nh/session' + search : '/api/auth/' + rest + search
  try {
    const res = await forward(req, upstreamPath, isLegacySession ? toLegacySessionPayload : undefined)
    // auth-nh 未登录回 401；客户端契约里「没有会话」是 200 + null，
    // 非 2xx 会被判成故障并保留陈旧身份。只转 401，其余故障原样透传。
    if (isLegacySession && res.status === 401) {
      return new Response('null', {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      })
    }
    return res
  } catch (err) {
    // 上游不可达：给 503 而不是 500——这是依赖不可用，不是本服务的 bug。
    // R30：detail 只回固定文案；err.message 可能含内网地址与端口
    //（如 127.0.0.1:8787），只进服务端日志，不出站。
    const requestId = globalThis.crypto.randomUUID()
    console.error(`Auth upstream unreachable [${requestId}]:`, err)
    return NextResponse.json(
      { error: 'auth upstream unavailable', detail: '上游认证服务不可达', requestId },
      { status: 503 },
    )
  }
}

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

export { handler as GET, handler as POST }
