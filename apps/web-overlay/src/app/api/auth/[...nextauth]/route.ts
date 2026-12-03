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

async function forward(req: NextRequest, path: string): Promise<Response> {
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
  return new Response(body, { status: upstream.status, headers: outHeaders })
}

type RouteContext = { params: Promise<{ nextauth: string[] }> }

/** 把 catch-all 段拼回 api 的 `/api/auth/<rest>`。 */
async function handler(req: NextRequest, ctx: RouteContext): Promise<Response> {
  const { nextauth } = await ctx.params
  const rest = Array.isArray(nextauth) ? nextauth.join('/') : ''
  const search = req.nextUrl.search ?? ''
  try {
    return await forward(req, '/api/auth/' + rest + search)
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
