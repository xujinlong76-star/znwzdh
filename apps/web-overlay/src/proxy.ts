import { isAdminAccessAllowed, type AdminUserLike } from '@/lib/auth.config'
import { NextResponse, type NextRequest } from 'next/server'
import { NAV_VIEW_MODE_COOKIE, parseViewModeCookie } from '@/lib/modular/view-mode-cookie'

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
 *
 * ## 为什么这里不用 `cookies()` / `readServerSession()`
 * 中间件没有 `next/headers` 的服务端上下文，且必须在请求进入前返回。
 * 直接从 `req` 取 cookie 头转发即可，逻辑与 readServerSession 同构但更轻。
 * 注意「同构」包含两步读：先调原生 get-session 拿 user.id，再带
 * `x-navhub-subject` 调治理端点（方案 B，见 fetchAdminUser 注释）——只改
 * 一处会漏掉另一处，/admin 仍 307（2026-12-04 实测教训）。
 */

function apiBase(): string {
  return (
    process.env.NAVHUB_STORAGE_BASE_URL ??
    process.env.NAVHUB_API_BASE_URL ??
    'http://127.0.0.1:8787'
  ).replace(/\/+$/, '')
}

/** 问 api 要会话；失败/无会话一律返回 null（fail-closed）。
 *
 * 两步读（方案 B，2026-12-04 399 轮；ADR-0012 §3 层 2 防串号硬条款）：
 * 治理端点要求 `x-navhub-subject` 头与 cookie 的会话 user.id 做常量时间比对，
 * 缺头按不匹配 fail-closed——单步读在无签名网关的部署上恒 401，/admin 全站 307。
 * 2026-12-04 E2E trace 实锤：登录 POST 200 后 `/admin/tokens?_rsc` 仍 307，
 * Location 带 callbackUrl，证明该 307 来自本中间件而非 layout 的 readServerSession
 * （后者同时已按同模式修）。与 `readServerSession` 同构：① 先调 better-auth
 * 原生 get-session 拿 user.id（API 自己对该 cookie 的会话判定，非客户端输入）；
 * ② 再带 subject 调治理端点，API 侧断言照常执行；③ 交叉核对治理端点 userId
 * 必须等于第一步的 id。API 侧不动（方案 A 未裁决前不动）。 */
async function fetchAdminUser(req: NextRequest): Promise<AdminUserLike | null> {
  const cookie = req.headers.get('cookie') ?? ''
  if (!cookie) return null
  try {
    const nativeRes = await fetch(apiBase() + '/api/auth/get-session', {
      method: 'GET',
      headers: { cookie, accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!nativeRes.ok) return null
    const nativeData = (await nativeRes.json()) as { user?: { id?: unknown } } | null
    const subject = nativeData?.user?.id
    if (typeof subject !== 'string' || !subject) return null

    const res = await fetch(apiBase() + '/api/auth-nh/session', {
      method: 'GET',
      headers: { cookie, 'x-navhub-subject': subject, accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { userId?: unknown; email?: unknown; name?: unknown }
    if (typeof data.userId !== 'string' || !data.userId) return null
    if (data.userId !== subject) return null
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

export default async function proxy(req: NextRequest): Promise<NextResponse> {
  const homeResponse = resolveHomeViewModeRewrite(req)
  if (homeResponse) return homeResponse
  if (req.nextUrl.pathname.startsWith('/admin')) {
    return guardAdmin(req)
  }
  return NextResponse.next()
}

export const config = {
  matcher: ['/admin/:path*', '/'],
}
