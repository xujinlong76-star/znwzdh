/**
 * CSP 违规上报收集端点（默认 enforce 后仍持续收集违规，供回滚判定）。
 *
 * 用法：默认即开启（CSP 策略默认带 report-uri /api/csp-report 与
 * report-to 双通道）；自定义端点用 NAVHUB_CSP_REPORT_URI 覆盖。
 * 浏览器会把违规以 POST（application/csp-report 或 application/json）送到这里。
 *
 * 安全约束：
 *  - 只接收 POST，GET 直接 405；
 *  - 请求体上限 64 KB，超限 413；
 *  - 单 IP 60 次/分钟、全局 600 次/分钟，超限 429；
 *  - 日志只落脱敏后的字段（去掉 query/hash），不回显请求内容；
 *  - 不做任何持久化，避免端点变成可写的数据仓库。
 */
import {
  MAX_REPORT_BODY_BYTES,
  RateLimiter,
  parseCspReports,
  readCappedBody,
} from '@/lib/csp-report'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

const limiter = new RateLimiter()

/** 尽力而为的来源识别：仅用于限流分桶，不作为安全边界。 */
function clientKey(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')
  const first = forwarded?.split(',')[0]?.trim()
  return first || request.headers.get('x-real-ip') || 'unknown'
}

/** 仅供测试重置限流状态。 */
export function __resetCspRateLimiter(): void {
  limiter.reset()
}

/**
 * POST /api/csp-report：接收浏览器 CSP 违规上报并记日志。
 * 限流返回 429，超大上报返回 413。
 */
export async function POST(request: Request): Promise<Response> {
  if (!limiter.allow(clientKey(request))) {
    return new Response(null, {
      status: 429,
      headers: { 'retry-after': '60', 'cache-control': 'no-store' },
    })
  }

  const { text, tooLarge } = await readCappedBody(request, MAX_REPORT_BODY_BYTES)
  if (tooLarge) {
    return new Response(null, { status: 413, headers: { 'cache-control': 'no-store' } })
  }

  // report-to 以数组批量发送：逐条落日志（单请求条数已在解析层封顶），
  // 一条有效报告都没有才算非法正文。
  const summaries = parseCspReports(text)
  if (summaries.length === 0) {
    return new Response(null, { status: 400, headers: { 'cache-control': 'no-store' } })
  }

  for (const summary of summaries) {
    console.warn('[csp-report] ' + JSON.stringify(summary))
  }
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
}
