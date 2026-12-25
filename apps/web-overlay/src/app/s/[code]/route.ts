import { NextResponse, type NextRequest } from 'next/server'
import { hubBaseUrl } from '@/lib/hub-base-url'
import { isInternalShortLinkTarget } from '@/lib/shortlink-target'

/**
 * 站内短链：/s/<code> → /marketplace/<slug>
 *
 * 解析走中枢 GET /api/shortlinks/:code（同时累计点击数）；目标在入库与
 * 解析两处都强制校验为 /marketplace/ 内部路径，这里再校验一次，
 * 防止脏数据造成开放重定向。
 */

const HUB_BASE = hubBaseUrl()

/**
 * 站内短链解析：/s/<code> 302 跳到目标页（仅限 /marketplace/ 内部路径）。
 *
 * 数据来源：中枢 GET /api/shortlinks/:code（同时累计点击数）；
 * 码非法、查不到或目标非内部路径时回 /marketplace?shortlink=invalid。
 */
export async function GET(
  request: NextRequest,
  ctx: { params: Promise<{ code: string }> },
) {
  const { code } = await ctx.params
  const invalid = NextResponse.redirect(new URL('/marketplace?shortlink=invalid', request.url), 302)

  if (!/^[a-zA-Z0-9]{1,32}$/.test(code)) return invalid

  try {
    // 有界超时与 lib/server/hub.ts 的 DEFAULT_READ_TIMEOUT_MS 对齐：中枢
    // TCP 连上但不回包时，无 signal 的 fetch 会一直挂着，下面的 catch
    // 兜底永远触发不了，分享流量只能等底层连接默认超时（分钟级）。
    const res = await fetch(`${HUB_BASE}/api/shortlinks/${encodeURIComponent(code)}`, {
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return invalid
    const data = (await res.json()) as { target?: unknown }
    const target = typeof data.target === 'string' ? data.target : ''
    if (!isInternalShortLinkTarget(target)) return invalid
    return NextResponse.redirect(new URL(target, request.url), 302)
  } catch {
    return invalid
  }
}
