import { apiInternalError } from '@/lib/api-error'
import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { rollbackReplacement } from '@/lib/video-harvester'
import { readReplacementHistory } from '@/lib/video-library-store'
import { paginateHistory, parseHistoryPagination } from '@/lib/video-history-pagination'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * GET /api/videos/history：返回视频替换历史（**服务端分页**）。
 * 须管理员身份。
 *
 * 契约：`{ ok, history, total, page, pageSize, totalPages }`
 *   - `total` 是权威总数（独立历史文件优先），管理端徽标与弹窗共用这一个数字；
 *   - `history` 只含当前页，避免把 5969 条全文一次推给浏览器
 *     （实测 1.1MB / 6145 元素 → 弹窗打开即卡死）。
 * 不传 `page`/`pageSize` 时回第 1 页 20 条，老调用方也不会炸。
 */
export async function GET(request: Request) {
  try {
    // 替换历史含旧条目全文与回滚入口，属于管理面数据：此前无鉴权即可读。
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
    }

    const url = new URL(request.url)
    const pagination = parseHistoryPagination(url.searchParams)
    const page = paginateHistory(await readReplacementHistory(), pagination)

    return NextResponse.json({
      ok: true,
      history: page.items,
      total: page.total,
      page: page.page,
      pageSize: page.pageSize,
      totalPages: page.totalPages,
    })
  } catch (error) {
    console.error('Failed to get replacement history:', error)
    return apiInternalError('videos/history/route.ts', error, '获取替换历史失败')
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

    const parsed: unknown = await request.json().catch(() => null)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: '请求体必须是 JSON 对象' }, { status: 400 })
    }
    const body = parsed as { action?: string; recordId?: string }
    const { action, recordId } = body

    if (action === 'rollback' && recordId) {
      const res = await rollbackReplacement(recordId, authCheck.githubToken || undefined)
      return NextResponse.json(res)
    }

    return NextResponse.json({ error: '无效的操作指令' }, { status: 400 })
  } catch (error) {
    console.error('Failed to execute history action:', error)
    return apiInternalError('videos/history/route.ts', error, '操作执行失败')
  }
}
