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
 *
 * ## 两步读（方案 B，2026-12-04 399 轮；ADR-0012 §3 层 2 防串号硬条款）
 *
 * 治理端点 `GET /api/auth-nh/session` 要求 `x-navhub-subject` 头与 cookie 的
 * 会话 user.id 做常量时间比对（`readSessionGovernance` 的 `sameIdentity` 断言，
 * 缺头按不匹配 fail-closed）。单步读拿不到 subject——Web 侧在读到会话之前
 * 不可能知道 user.id（先有鸡还是先有蛋），所以原来恒 401、后台 layout 恒 307。
 *
 * 修正不是放宽 API 侧（方案 A：subject 为空只验 cookie——删除该断言的一条
 * 调用路径，触 ADR §3 层 2 与 §6「换实现不放松校验」，未获裁决前不动），
 * 而是 Web 侧补一步，与 `readRequestSessionGovernance` 已有的模式同构：
 *   ① 先调 better-auth 原生 `GET /api/auth/get-session`（同一 cookie、同一 API
 *      宿主、服务端到服务端），拿 user.id 作为 subject 声称值——该 id 是 API
 *      自己对该 cookie 的会话判定，不是浏览器可控输入；
 *   ② 再带 `x-navhub-subject` 调治理端点，API 侧断言照常执行；
 *   ③ Web 侧再交叉核对：治理端点返回的 userId 必须等于第一步的 id，否则
 *      按串号处理返回 null（与 `session-governance.ts` fail-closed ③ 同构）。
 * 两步之间会话被吊销/轮换 → 第二步 401 → null，fail-closed。
 * 第一步的原生会话只提供声称值，不作授权依据；治理字段（sid / issuedAt /
 * passwordVersion）与管理员判定仍以治理端点为准。
 */
export interface ServerSessionUser {
  id: string
  email: string | null
  name: string | null
  /** 头像 URL（better-auth 的 user.image 列，可能为 null） */
  image: string | null
}
export interface ServerSession {
  user: ServerSessionUser
}

function apiBase(): string {
  return (
    process.env.NAVHUB_STORAGE_BASE_URL ??
    process.env.NAVHUB_API_BASE_URL ??
    'http://127.0.0.1:8787'
  ).replace(/\/+$/, '')
}

export async function readServerSession(): Promise<ServerSession | null> {
  try {
    const jar = await cookies()
    const cookieHeader = jar
      .getAll()
      .map((c) => c.name + '=' + c.value)
      .join('; ')
    if (!cookieHeader) return null

    // 第一步：原生会话端点拿 user.id（subject 声称值）。
    const nativeRes = await fetch(apiBase() + '/api/auth/get-session', {
      method: 'GET',
      headers: { cookie: cookieHeader, accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!nativeRes.ok) return null
    const nativeData = (await nativeRes.json()) as { user?: { id?: unknown } } | null
    const subject = nativeData?.user?.id
    if (typeof subject !== 'string' || !subject) return null

    // 第二步：带 subject 调治理端点；API 侧 sameIdentity 断言照常执行。
    const res = await fetch(apiBase() + '/api/auth-nh/session', {
      method: 'GET',
      headers: { cookie: cookieHeader, 'x-navhub-subject': subject, accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null

    const data = (await res.json()) as { userId?: unknown; email?: unknown; name?: unknown }
    if (typeof data.userId !== 'string' || !data.userId) return null
    // Web 侧交叉核对：治理端点说的用户必须就是第一步拿到的那个人。
    if (data.userId !== subject) return null

    return {
      user: {
        id: data.userId,
        email: typeof data.email === 'string' ? data.email : null,
        name: typeof data.name === 'string' ? data.name : null,
        // 会话端点目前不返回 image：保持 null 而不是编造（后台侧栏会回退默认图标）
        image: null,
      },
    }
  } catch {
    return null
  }
}
