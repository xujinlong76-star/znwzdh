import { cookies } from 'next/headers'

/**
 * 服务端组件读会话（ADR-0012 §4 · P2）。
 *
 * 取代原先进程内的 `auth()`：认证宿主在 apps/api，Web 进程不再持有认证实例，
 * 所以这里经 HTTP 拿会话。只应用于**服务端组件 / Route Handler**（能读 cookie、
 * 能 await fetch）。Edge 中间件用 `middleware-session.ts` 的轻量版。
 *
 * fail-closed：任何失败（无 cookie / 非 2xx / 网络异常 / 字段缺失）都返回 null，
 * 调用方据此重定向到登录页——**绝不**在失败时放行。
 */
interface ServerSessionUser {
  id: string
  email: string | null
  name: string | null
  /** 头像 URL（better-auth 的 user.image 列，可能为 null） */
  image: string | null
  /** 身份提供方（better-auth account.provider_id；DS1204-A8：缺失时 canonicalUserId
   *  会误加 github: 前缀，致 /api/me 与 hub 两条路径身份分裂） */
  provider: string | null
}
interface ServerSession {
  user: ServerSessionUser
  /** 会话治理字段（auth-nh/session 返回）：供管理台布局做吊销核对（C2-F8） */
  sid: string | null
  issuedAt: number | null
  passwordVersion: number | null
}

// 取中枢 API 根地址：优先 NAVHUB_STORAGE_BASE_URL，其次 NAVHUB_API_BASE_URL，默认本机 8787，并去掉末尾斜杠
function apiBase(): string {
  return (
    process.env.NAVHUB_STORAGE_BASE_URL ??
    process.env.NAVHUB_API_BASE_URL ??
    'http://127.0.0.1:8787'
  ).replace(/\/+$/, '')
}

/**
 * 服务端读取当前用户会话：把 cookies 转发给中枢 /api/auth-nh/session，5 秒超时；无会话、非 200 或 userId 缺失返回 null。
 * @returns 服务端会话（用户 id/邮箱/姓名），无会话返回 null
 */
export async function readServerSession(): Promise<ServerSession | null> {
  try {
    const jar = await cookies()
    const cookieHeader = jar
      .getAll()
      .map((c) => c.name + '=' + c.value)
      .join('; ')
    if (!cookieHeader) return null

    // auth-nh/session 要求 X-Navhub-Subject 与会话 user.id 一致（防串号）：
    // 先经 better-auth get-session 验 cookie 取 user.id，再带 subject 读治理会话。
    const sessRes = await fetch(apiBase() + '/api/auth/get-session', {
      method: 'GET',
      headers: { cookie: cookieHeader, accept: 'application/json' },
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
      headers: { cookie: cookieHeader, accept: 'application/json', 'x-navhub-subject': subject },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null

    const data = (await res.json()) as {
      userId?: unknown
      email?: unknown
      name?: unknown
      provider?: unknown
      sid?: unknown
      issuedAt?: unknown
      passwordVersion?: unknown
    }
    if (typeof data.userId !== 'string' || !data.userId) return null

    return {
      user: {
        id: data.userId,
        email: typeof data.email === 'string' ? data.email : null,
        name: typeof data.name === 'string' ? data.name : null,
        // 会话端点目前不返回 image：保持 null 而不是编造（后台侧栏会回退默认图标）
        image: null,
        provider: typeof data.provider === 'string' && data.provider ? data.provider : null,
      },
      sid: typeof data.sid === 'string' && data.sid ? data.sid : null,
      issuedAt: typeof data.issuedAt === 'number' && Number.isFinite(data.issuedAt) ? data.issuedAt : null,
      passwordVersion:
        typeof data.passwordVersion === 'number' && Number.isFinite(data.passwordVersion) ? data.passwordVersion : null,
    }
  } catch {
    return null
  }
}
