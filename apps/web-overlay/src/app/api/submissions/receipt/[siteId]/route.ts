import { fetchWithTimeout, readJsonLimited } from '@/lib/outbound-fetch'
import { hubBaseUrl } from '@/lib/hub-base-url'
import { sanitizeForwardedFor } from '@/lib/hub-proxy'
import { NextRequest, NextResponse } from 'next/server'

/**
 * 凭回执查投稿状态（www 查询入口）：透传中枢 GET /api/submissions/receipt/:siteId。
 * 凭据是提交时返回的 siteId；未知/非投稿中枢统一 404，本层原样透传不外泄。
 * 转发净化后的 X-Forwarded-For：中枢 receipt 限流 60/min 按 IP 分桶，
 * 不转发则全站共用 BFF 出口 IP 一桶，一人刷满锁死所有人查询。
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ siteId: string }> }) {
    const { siteId } = await params
    const id = (siteId || '').trim()
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
        return NextResponse.json({ success: false, message: '回执不存在' }, { status: 404, headers: { 'cache-control': 'no-store' } })
    }
    const headers: Record<string, string> = { accept: 'application/json' }
    const xff = sanitizeForwardedFor(request.headers.get('x-forwarded-for'))
    if (xff) {
        headers['x-forwarded-for'] = xff
    }
    const res = await fetchWithTimeout(hubBaseUrl() + '/api/submissions/receipt/' + encodeURIComponent(id), {
        headers,
    }).catch(() => { /* 中枢不可达统一走下方 502，不外泄内部错误 */ return null })
    if (!res) {
        return NextResponse.json({ success: false, message: '查询失败，请稍后重试' }, { status: 502, headers: { 'cache-control': 'no-store' } })
    }
    const body = ((await readJsonLimited(res).catch(() => { /* 非 JSON 响应按空对象透传状态码 */ return null })) ?? {}) as Record<string, unknown>
    return NextResponse.json(body, { status: res.status, headers: { 'cache-control': 'no-store' } })
}
