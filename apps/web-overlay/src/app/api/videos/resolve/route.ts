import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { resolveVideoUrl } from '@/lib/video-harvester'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * POST /api/videos/resolve：解析视频链接，返回标题与视频信息。
 * 须管理员身份。
 */
export async function POST(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
    }

    const parsed: unknown = await request.json().catch(() => null)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: '请求体必须是 JSON 对象' }, { status: 400 })
    }
    const body = parsed as { url?: unknown }
    const { url } = body

    if (!url || typeof url !== 'string') {
      return NextResponse.json({ error: '请提供有效的视频链接' }, { status: 400 })
    }

    const resolved = await resolveVideoUrl(url)
    return NextResponse.json({ success: true, data: resolved })
  } catch (error) {
    console.error('Failed to resolve video URL:', error)
    // 上游错误细节（可能含内网地址/URL 形状）只进日志，不回给客户端
    return NextResponse.json(
      {
        error: '解析视频信息失败'
      },
      { status: 500 }
    )
  }
}
