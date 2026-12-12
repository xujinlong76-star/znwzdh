import { NextResponse } from 'next/server'
import { apiErrorResponse } from '@/lib/api-error'
import { loadBriefHistory } from '@/lib/server/brief'

/**
 * GET /api/brief/history：历史简报续拉 BFF（D-13）。
 *
 * 时间线「加载更早」按钮经此续拉：beforeDate 严格早于该日期，
 * limit 由 loadBriefHistory 按契约截断（1–60）。中枢不可达回
 * 502 可读错误，客户端据此显重试入口，不把故障冒充「没有更早」。
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const beforeDate = searchParams.get('beforeDate') ?? undefined
  if (beforeDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(beforeDate)) {
    return apiErrorResponse(400, 'BAD_REQUEST', 'beforeDate 格式无效（应为 YYYY-MM-DD）')
  }
  const rawLimit = Number(searchParams.get('limit'))
  const history = await loadBriefHistory({
    limit: Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined,
    beforeDate,
  })
  if (history === null) {
    return apiErrorResponse(502, 'UPSTREAM_UNAVAILABLE', '历史简报暂时不可用，请稍后重试')
  }
  return NextResponse.json(history)
}
