import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { rollbackReplacement } from '@/lib/video-harvester'
import { readReplacementHistory } from '@/lib/video-library-store'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * GET /api/videos/history：返回视频替换历史。
 * 须管理员身份。
 */
export async function GET() {
  try {
    // 替换历史含旧条目全文与回滚入口，属于管理面数据：此前无鉴权即可读。
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
    }

    return NextResponse.json({
      history: await readReplacementHistory()
    })
  } catch (error) {
    console.error('Failed to get replacement history:', error)
    return NextResponse.json(
      {
        error: '获取替换历史失败',
        details: (error as Error).message
      },
      { status: 500 }
    )
  }
}

/**
 * POST /api/videos/history：执行替换历史操作（目前仅 rollback 回滚）。
 * 须管理员身份。
 */
export async function POST(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
    }

    const body = await request.json()
    const { action, recordId } = body

    if (action === 'rollback' && recordId) {
      const res = await rollbackReplacement(recordId, authCheck.githubToken || undefined)
      return NextResponse.json(res)
    }

    return NextResponse.json({ error: '无效的操作指令' }, { status: 400 })
  } catch (error) {
    console.error('Failed to execute history action:', error)
    return NextResponse.json(
      {
        error: '操作执行失败',
        details: (error as Error).message
      },
      { status: 500 }
    )
  }
}
