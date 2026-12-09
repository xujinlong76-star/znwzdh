/**
 * 一次性 CSRF token 签发端点（R06，2026-12-05 安全审计 W3）。
 *
 *   POST /api/csrf-token → 200 { csrfToken }（须登录；token 绑定调用方身份，10 分钟有效，一次一用）
 *
 * 调用方：敏感写操作（备份恢复、导航恢复）的前端在发写请求前先调本端点取 token，
 * 再把 token 放进 `x-csrf-token` 请求头。校验在各写路由里做（见 `lib/csrf-token.ts`
 * 的 `requiresCsrfToken` 与 `consumeCsrfToken`）。
 *
 * 安全说明：
 *   - 本端点本身也是写方法，先过同一套 Origin 校验（与 hub 代理同一判据）；
 *   - 只返回调用方自己会话绑定的 token：跨站页面即使能触发本端点，也读不到响应
 *     （同源策略），拿不到 token；token 本身不含任何身份信息，只是一串随机值。
 */
import { NextResponse, type NextRequest } from 'next/server'
import { readServerSession } from '@/lib/auth-server-session'
import { canonicalUserId } from '@/lib/me-identity'
import { checkWriteOrigin, trustedOriginsFromEnv } from '@/lib/hub-proxy'
import { issueCsrfToken } from '@/lib/csrf-token'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

export async function POST(request: NextRequest) {
  const url = new URL(request.url)
  const originCheck = checkWriteOrigin({
    origin: request.headers.get('origin'),
    referer: request.headers.get('referer'),
    secFetchSite: request.headers.get('sec-fetch-site'),
    requestOrigin: url.origin,
    trustedOrigins: trustedOriginsFromEnv(),
  })
  if (!originCheck.allowed) {
    return NextResponse.json(
      { error: '跨站写请求已被拒绝', code: 'CSRF_ORIGIN_REJECTED', detail: originCheck.reason },
      { status: 403, headers: { 'cache-control': 'no-store' } },
    )
  }

  const session = await readServerSession()
  const identity = canonicalUserId(session?.user as { id?: string; provider?: string } | undefined)
  if (!identity) {
    return NextResponse.json(
      { error: '需要登录', code: 'CSRF_TOKEN_UNAUTHENTICATED' },
      { status: 401, headers: { 'cache-control': 'no-store' } },
    )
  }

  const csrfToken = issueCsrfToken(identity)
  if (!csrfToken) {
    return NextResponse.json(
      { error: '签发失败', code: 'CSRF_TOKEN_ISSUE_FAILED' },
      { status: 500, headers: { 'cache-control': 'no-store' } },
    )
  }
  return NextResponse.json({ csrfToken }, { headers: { 'cache-control': 'no-store' } })
}
