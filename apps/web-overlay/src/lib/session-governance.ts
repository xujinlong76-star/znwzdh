import { headers } from 'next/headers'
import type { Session } from 'next-auth'
import { authSecret, sessionGovernanceFromToken, type SessionGovernance } from './auth.config'
import { resolveSessionCookie, verifySessionToken } from './auth-adapter'

/**
 * auth() 会经过 JSON 响应边界，不能把 sid 藏在 session 对象的 Symbol 属性里。
 * 这里从当前请求的已验签会话 Cookie 取治理字段，并要求 sub 与 auth() 的用户一致。
 *
 * Cookie 名解析与验签都走 lib/auth-adapter（ADR-0012 §4 · P1）：本文件只留业务判定
 * （sub 必须一致、任何失败一律返回空对象由调用方 fail-closed），迁移时不用改这里。
 */
export async function readRequestSessionGovernance(
  session: Session | null | undefined,
): Promise<SessionGovernance> {
  if (!session?.user || typeof session.user.id !== 'string') return {}

  try {
    const requestHeaders = await headers()
    const cookie = resolveSessionCookie(requestHeaders.get('cookie') ?? '')
    // 没有会话 Cookie 就是无会话：与「解析到但验签失败」同样按无法核验处理
    if (!cookie) return {}
    const token = await verifySessionToken({ headers: requestHeaders, cookie, secret: authSecret })
    if (!token || token.sub !== session.user.id) return {}
    return sessionGovernanceFromToken(token)
  } catch {
    // 读取或验签失败一律按无法核验处理，由调用方 fail-closed。
  }
  return {}
}
