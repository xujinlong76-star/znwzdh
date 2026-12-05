import { NextResponse, type NextRequest } from 'next/server'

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
  return (
    process.env.NAVHUB_STORAGE_BASE_URL ??
    process.env.NAVHUB_API_BASE_URL ??
    'http://127.0.0.1:8787'
  ).replace(/\/+$/, '')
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

  const upstream = await fetch(target, {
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

  const body = method === 'HEAD' ? null : await upstream.arrayBuffer()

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

  return new Response(body, { status: upstream.status, headers: outHeaders })
}

type RouteContext = { params: Promise<{ nextauth: string[] }> }

/**
 * next-auth → better-auth 会话端点映射（2026-12-03 补，P2 遗留）。
 *
 * 对外路径承诺「零变化」，但实现换成了 better-auth：它只有 `/api/auth/get-session`，
 * 没有 next-auth 的 `/api/auth/session`。原样转发的结果是 404，而 404 会被
 * `lib/client-session.ts` 判成 `kind:'http'`（未登录 ≠ 故障），`SessionSync` 于是
 * **保留** localStorage 里的陈旧身份 → unread-count 带着无效身份去轮询 → 401。
 *
 * 所以这里补一张最小映射：路径换名 + 响应体换回 next-auth 形状
 * `{ user, expires } | null`。只映射读会话这一个动词（next-auth 也没有别的动词）。
 * 未登录的合法回答仍是 200 + 字面量 `null`，客户端已按此实现（见 client-session.ts）。
 */
const LEGACY_SESSION_PATH = 'session'
const BETTER_SESSION_PATH = 'get-session'

/** better-auth `{ session, user } | null` → next-auth `{ user, expires } | null`。 */
function toLegacySessionPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object') return null
  const { user, session } = payload as { user?: unknown; session?: { expiresAt?: unknown } | null }
  if (!user || typeof user !== 'object') return null
  // 白名单挑字段，不整包转交：better-auth 的 user 还带 passwordVersion 等治理列，
  // 那些字段只应在 api 侧（会话治理端点）出现，不该出现在浏览器可读的响应里。
  const raw = user as Record<string, unknown>
  if (typeof raw.id !== 'string' || raw.id === '') return null
  const picked: Record<string, unknown> = { id: raw.id }
  for (const key of ['name', 'email', 'image'] as const) {
    if (typeof raw[key] === 'string') picked[key] = raw[key]
  }
  const rawExpires = session?.expiresAt
  const expires =
    typeof rawExpires === 'string'
      ? rawExpires
      : typeof rawExpires === 'number'
        ? new Date(rawExpires).toISOString()
        : null
  return { user: picked, expires }
}

/**
 * R81：会话读取响应白名单过滤（与 api 侧 routes/auth-better.ts 同口径）。
 *
 * 只剥离四项：会话对象的 `token`（bearer 凭证本身）、`sid` / `issuedAt`
 * （治理列）与用户对象的 `passwordVersion`（治理列）。保留展示字段
 * id / userId / expiresAt / createdAt / updatedAt / ipAddress / userAgent
 * 与用户 id / name / email / image ——设备列表 UI 只需这些。
 * 库内剥离（`returned: false` / hooks.after）已排除：better-auth 把
 * get-session 端点复用为库内会话读取器，解析层剥离会连带弄坏
 * revoke-other-sessions（连当前会话一起吊销）与 update-session；
 * 线上过滤发生在库管线之外，库内形状不动。服务端治理读取走
 * `/api/auth-nh/session`，不受此影响。
 */
const SESSION_READ_DROPPED_SESSION_KEYS = ['token', 'sid', 'issuedAt'] as const

function stripSessionReadSessionObject(session: unknown): unknown {
  if (!session || typeof session !== 'object' || Array.isArray(session)) return session
  const rest = { ...(session as Record<string, unknown>) }
  for (const key of SESSION_READ_DROPPED_SESSION_KEYS) delete rest[key]
  return rest
}

function stripSessionReadUserObject(user: unknown): unknown {
  if (!user || typeof user !== 'object' || Array.isArray(user)) return user
  const { passwordVersion: _dropped, ...rest } = user as Record<string, unknown>
  return rest
}

/** R81：会话读取载荷白名单过滤（`{ session, user }` 或会话数组；其他形状原样返回）。 */
function stripSessionReadPayload(payload: unknown): unknown {
  if (Array.isArray(payload)) return payload.map((item) => stripSessionReadSessionObject(item))
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>
    if (!obj.session || typeof obj.session !== 'object') return payload
    return {
      ...obj,
      session: stripSessionReadSessionObject(obj.session),
      ...(obj.user && typeof obj.user === 'object' ? { user: stripSessionReadUserObject(obj.user) } : {}),
    }
  }
  return payload
}

/** 把 catch-all 段拼回 api 的 `/api/auth/<rest>`；旧 `/session` 换成 better-auth 的 `/get-session`。 */
async function handler(req: NextRequest, ctx: RouteContext): Promise<Response> {
  const { nextauth } = await ctx.params
  const rest = Array.isArray(nextauth) ? nextauth.join('/') : ''
  const search = req.nextUrl.search ?? ''
  const isLegacySession = req.method.toUpperCase() === 'GET' && rest === LEGACY_SESSION_PATH
  // R81：直接读会话（get-session / list-sessions）也在 BFF 线上剥离 token 等治理列；
  // 旧 /session 走上面的 legacy 白名单映射（已剥离），不重复套用。
  const isSessionRead =
    req.method.toUpperCase() === 'GET' && (rest === BETTER_SESSION_PATH || rest === 'list-sessions')
  const upstreamPath = isLegacySession
    ? '/api/auth/' + BETTER_SESSION_PATH + search
    : '/api/auth/' + rest + search
  try {
    return await forward(
      req,
      upstreamPath,
      isLegacySession ? toLegacySessionPayload : isSessionRead ? stripSessionReadPayload : undefined,
    )
  } catch (err) {
    // 上游不可达：给 503 而不是 500——这是依赖不可用，不是本服务的 bug
    return NextResponse.json(
      { error: 'auth upstream unavailable', detail: err instanceof Error ? err.message : String(err) },
      { status: 503 },
    )
  }
}

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export { handler as GET, handler as POST }
