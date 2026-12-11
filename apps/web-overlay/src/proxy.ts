import { isAdminAccessAllowed, type AdminUserLike } from '@/lib/auth.config'
import { NextResponse, type NextRequest } from 'next/server'
import { NAV_VIEW_MODE_COOKIE, parseViewModeCookie } from '@/lib/modular/view-mode-cookie'
import { gateDetailRequest } from '@/lib/detail-gate'
import { notFoundHtml } from '@/lib/not-found-html'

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
  return (
    process.env.NAVHUB_STORAGE_BASE_URL ??
    process.env.NAVHUB_API_BASE_URL ??
    'http://127.0.0.1:8787'
  ).replace(/\/+$/, '')
}

/** 问 api 要会话；失败/无会话一律返回 null（fail-closed）。 */
async function fetchAdminUser(req: NextRequest): Promise<AdminUserLike | null> {
  const cookie = req.headers.get('cookie') ?? ''
  if (!cookie) return null
  try {
    // auth-nh/session 要求 X-Navhub-Subject 与会话 user.id 一致（防串号）。
    // 先用 better-auth get-session 验 cookie 拿到 user.id，再带 subject 读治理会话；
    // 只转发 cookie 不带 subject 会恒 401，/admin 对所有已登录用户不可达。
    const sessRes = await fetch(apiBase() + '/api/auth/get-session', {
      method: 'GET',
      headers: { cookie, accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!sessRes.ok) return null
    const sess = (await sessRes.json()) as { user?: { id?: unknown } } | null
    const subject = typeof sess?.user?.id === 'string' ? sess.user.id : ''
    if (!subject) return null
    const res = await fetch(apiBase() + '/api/auth-nh/session', {
      method: 'GET',
      headers: { cookie, accept: 'application/json', 'x-navhub-subject': subject },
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

/**
 * Edge 中间件：首页视图模式重写、/admin 守卫、公开详情页存在性闸，其余放行。
 * @param req 请求
 * @returns 重写/守卫响应或放行
 */
export default async function proxy(req: NextRequest): Promise<NextResponse> {
  const homeResponse = resolveHomeViewModeRewrite(req)
  if (homeResponse) return homeResponse
  if (req.nextUrl.pathname.startsWith('/admin')) {
    return guardAdmin(req)
  }
  // A-03 v2 存在性闸：Cache Components 下页面级 notFound() 只能产出
  // 软 404（静态壳先刷 200，2026-12-11 生产栈实测），真状态码必须在
  // 渲染前判定。闸只拦 hub 确认不存在的详情路径，故障 fail-open 放行
  // 给页面降级渲染（判定口径见 lib/detail-gate.ts）。命中时直接回
  // 404 响应体（不 rewrite 到路由：PPR 壳/路由缓存会把状态码冲回
  // 200，build11/build12 冷矩阵实测，见 lib/not-found-html.ts）。
  const verdict = await gateDetailRequest(req.nextUrl.pathname)
  if (verdict === 'notfound') {
    return new NextResponse(notFoundHtml(req.nextUrl.pathname), {
      status: 404,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'private, no-cache, no-store, max-age=0, must-revalidate',
        'x-robots-tag': 'noindex, follow',
      },
    })
  }
  return NextResponse.next()
}

export const config = {
  matcher: [
    '/admin/:path*',
    '/',
    '/site/:path*',
    '/category/:path*',
    '/sites/:path*',
    '/collections/:path*',
    '/marketplace/:path*',
    '/pub/:path*',
    '/scenes/:path*',
    '/tags/:path*',
    '/videos/v/:path*',
  ],
}
