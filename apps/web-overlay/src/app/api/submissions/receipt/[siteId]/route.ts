import { fetchWithTimeout, readJsonLimited } from '@/lib/outbound-fetch'
import { hubBaseUrl } from '@/lib/hub-base-url'
import { NextRequest, NextResponse } from 'next/server'

/**
 * 凭回执查投稿状态（www 查询入口）：透传中枢 GET /api/submissions/receipt/:siteId。
 * 凭据是提交时返回的 siteId；未知/非投稿中枢统一 404，本层原样透传不外泄。
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ siteId: string }> }) {
    const { siteId } = await params
    const id = (siteId || '').trim()
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
        return NextResponse.json({ success: false, message: '回执不存在' }, { status: 404, headers: { 'cache-control': 'no-store' } })
    }
    const res = await fetchWithTimeout(hubBaseUrl() + '/api/submissions/receipt/' + encodeURIComponent(id), {
        headers: { accept: 'application/json' },
    }).catch(() => null)
    if (!res) {
        return NextResponse.json({ success: false, message: '查询失败，请稍后重试' }, { status: 502, headers: { 'cache-control': 'no-store' } })
    }
    const body = ((await readJsonLimited(res).catch(() => null)) ?? {}) as Record<string, unknown>
    return NextResponse.json(body, { status: res.status, headers: { 'cache-control': 'no-store' } })
}
