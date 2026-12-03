import { getToken } from 'next-auth/jwt'

/**
 * 认证栈适配层 · 会话侧（ADR-0012 §4 · P1「接口抽离」）。
 *
 * 为什么与 auth-handler.ts 分成两个文件：依赖面必须与 P1 之前一模一样。
 * 会话侧只许依赖 `next-auth/jwt`（HEAD 的 session-governance.ts 就是这一条依赖），
 * 处理器侧才依赖 `next-auth` 主入口。合并成一个文件会让 session-governance 间接
 * 值导入 next-auth 主入口 —— 实测在 vitest 下把整条 `next-auth → next/env → next/server`
 * 解析链拖进来，既有 5 条 cookie 治理测试直接 Module-not-found 崩掉，
 * 而生产上它还多背一份 edge 不该有的模块。
 *
 * 存在的理由：P2 换成 better-auth 时，真正"不可替换"的只有三处——
 *   ① 会话 Cookie 叫什么（Auth.js v5 是 `authjs.session-token`，生产带 `__Secure-` 前缀）；
 *   ② 怎么把 Cookie 验签成 token 对象（v5 是 JWE + HKDF，salt = cookie 名）；
 *   ③ 怎么构造路由处理器（在 auth-handler.ts）。
 * 其余都是业务语义（白名单、sid 治理、fail-closed），不该跟着实现改写。
 *
 * **P1 阶段本文件是纯转发**：每个函数都直接委托给 next-auth，行为零变化。
 *
 * 刻意不做的事：不定义自己的 Session 形状、不包裹权限判定、不缓存。
 * 权限口径的唯一事实源仍是 auth.config.ts 的 isAdminAccessAllowed（ADR-0012 §2.3 红线）。
 */

/**
 * 本阶段实际生效的认证栈。P2 切换时改成 'better-auth'；
 * 在此之前必须恒为 'next-auth'，守卫测试据此断言「P1 没有偷偷切换实现」。
 */
export const AUTH_STACK = 'next-auth' as const

export type AuthStack = typeof AUTH_STACK | 'better-auth'

/**
 * 会话 Cookie 候选名，**顺序有意义**：先 HTTPS 安全前缀版，再普通版。
 * Auth.js v5 的 cookie 名是加盐派生的一部分，改名等于改验签结果，所以这份清单
 * 必须与实现同源；P2 换 better-auth 时整份替换（它的默认名不同）。
 */
export const SESSION_COOKIE_NAMES = ['__Secure-authjs.session-token', 'authjs.session-token'] as const

export interface AuthSessionCookie {
  /** Cookie 名（验签时要当 salt 用，不能只留值） */
  name: string
  /** 是否 HTTPS 安全前缀版（决定 secureCookie 与 salt） */
  secure: boolean
}

/**
 * 从 Cookie 请求头里解析出本栈的会话 Cookie。
 *
 * 返回第一个命中的候选（不是全部）：与既有 readRequestSessionGovernance 的循环语义一致——
 * 命中即用，验签失败直接 fail-closed，不会退到下一个候选名重试。
 *
 * 正则用 `(?:^|;\s*)` 而不是简单 includes：`xauthjs.session-token=` 这类前缀相似的
 * Cookie 不能被误判成会话 Cookie。
 */
export function resolveSessionCookie(cookieHeader: string): AuthSessionCookie | null {
  if (!cookieHeader) return null
  for (const name of SESSION_COOKIE_NAMES) {
    if (!new RegExp(`(?:^|;\\s*)${name}=`).test(cookieHeader)) continue
    return { name, secure: name.startsWith('__Secure-') }
  }
  return null
}

export interface SessionTokenLookup {
  /** 当前请求头（验签要读 Cookie） */
  headers: Headers
  /** resolveSessionCookie 的结果 */
  cookie: AuthSessionCookie
  /** 签名密钥（来自 auth.config 的 authSecret） */
  secret: string
}

/**
 * 把会话 Cookie 验签成 token 对象；验签失败返回 null（不抛）。
 *
 * 返回 `Record<string, unknown>` 而不是 JWT 具体类型：overlay 与镜像并存时 NextAuth 的
 * 模块增强可能解析到两份 JWT 声明，运行时形状则始终是 sid / issuedAt / passwordVersion
 * 那几项（与 sessionGovernanceFromToken 的入参口径一致）。
 */
export async function verifySessionToken(
  lookup: SessionTokenLookup,
): Promise<Record<string, unknown> | null> {
  const { headers, cookie, secret } = lookup
  const token = await getToken({
    req: { headers },
    secret,
    // Auth.js v5 用 cookie 名作 JWE 派生的 salt 分量（ADR-0012 §2.1），三者必须同名
    salt: cookie.name,
    cookieName: cookie.name,
    secureCookie: cookie.secure,
  })
  return (token as Record<string, unknown> | null) ?? null
}
