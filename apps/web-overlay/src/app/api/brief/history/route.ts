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
// 真实日历日期校验（与中枢 isRealDateKey / 详情页同口径）：
// 2026-02-30 这类不存在的日期若只查格式会穿透到中枢被拒、
// 再被 hubGet 折叠为 null 误报 502，客户端参数错误不应报上游故障。
function isRealDateKey(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return false
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return (
    dt.getUTCFullYear() === Number(m[1]) &&
    dt.getUTCMonth() === Number(m[2]) - 1 &&
    dt.getUTCDate() === Number(m[3])
  )
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const beforeDate = searchParams.get('beforeDate') ?? undefined
  if (beforeDate !== undefined && !isRealDateKey(beforeDate)) {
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
