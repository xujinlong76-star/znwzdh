import { headers } from 'next/headers'
import { hubBaseUrl } from '@/lib/hub-base-url'
import type { AuthSessionShape, SessionGovernance } from './auth.config'

/**
 * 从 api 侧的会话端点读取治理字段（sid / issuedAt / passwordVersion）。
 *
 * **P2 结构变化**：治理字段以前是从本进程内解 JWE cookie 得到的（`getToken`），
 * 现在认证宿主在 `apps/api`，三个字段在那边是 session/user 表的**真列**，
 * 由一个独立端点 `GET /api/auth-nh/session` 读出来（ADR-0012 §4 硬条款）。
 *
 * ## 三道 fail-closed（语义与原实现逐条对齐，一条都不能少）
 * ① 无 cookie / 端点 401 → 返回 {}                    （原：无会话 Cookie）
 * ② 端点不可达 / 解析失败 / 任何异常 → 返回 {}         （原：验签失败/读取异常）
 * ③ 端点返回的 userId 与 auth() 的 session.user.id 不等 → 返回 {}
 *    这是原实现 `token.sub !== session.user.id` 的**等价防串号断言**（ADR §3 层 2），
 *    迁移不许丢掉。api 侧还会用 `x-navhub-subject` 再做一次常量时间比对，
 *    两道都保留是有意的纵深，不是重复。
 *
 * ## 为什么把 subject 作为头传过去
 * 让 api 侧能独立验证「这个 cookie 属于声称的那个人」，而不是只验签。
 * 不传也能拿到会话（api 侧 subject 为空时只验 cookie），但那样就少一道防线，
 * 所以这里始终传。
 */

/** api 基址：与 route.ts / hub-session-check 同一份 env 口径。 */
function apiBase(): string {
  return hubBaseUrl()
}

interface RemoteGovernance {
  userId?: unknown
  sid?: unknown
  issuedAt?: unknown
  passwordVersion?: unknown
}

/**
 * 读当前请求的会话治理信息：向中枢核验会话并发回 sid、签发时间与密码版本。
 * @param session 当前登录会话（无用户 id 时直接返回空对象）
 * @returns 会话治理信息；无 cookie、核验失败或串号时返回空对象（fail-closed）
 */
export async function readRequestSessionGovernance(
  session: AuthSessionShape | null | undefined,
): Promise<SessionGovernance> {
  if (!session?.user || typeof session.user.id !== 'string') return {}

  try {
    const requestHeaders = await headers()
    const cookie = requestHeaders.get('cookie') ?? ''
    // fail-closed ①：没有 cookie 就不必打端点（省一跳，语义不变）
    if (!cookie) return {}

    const res = await fetch(apiBase() + '/api/auth-nh/session', {
      method: 'GET',
      headers: {
        cookie,
        // token.sub 的等价物：api 侧拿它跟会话的 user.id 做常量时间比对
        'x-navhub-subject': session.user.id,
        accept: 'application/json',
      },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })

    // fail-closed ②：401（无会话/验签失败/字段缺失/串号）与任何非 2xx 一律视为无法核验
    if (!res.ok) {
      void res.body?.cancel().catch(() => {
        /* 非 2xx 已按 fail-closed 返回空治理信息，响应体清理失败不改变拒绝结果 */
      })
      return {}
    }

    const data = (await res.json()) as RemoteGovernance

    // fail-closed ③：防串号红线——端点说的用户必须就是 auth() 给的那个人
    if (typeof data.userId !== 'string' || data.userId !== session.user.id) return {}

    const governance: SessionGovernance = {}
    if (typeof data.sid === 'string' && data.sid.length > 0) governance.sid = data.sid
    if (typeof data.issuedAt === 'number') governance.issuedAt = data.issuedAt
    if (typeof data.passwordVersion === 'number') governance.passwordVersion = data.passwordVersion

    // 端点返回了结论但缺 sid：与「字段缺失」同类，按无法核验处理
    if (!governance.sid) return {}
    return governance
  } catch {
    // fail-closed ②：网络异常 / 超时 / JSON 损坏，一律按无法核验处理，由调用方 fail-closed
  }
  return {}
}
