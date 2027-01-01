/**
 * CSP 违规上报的纯逻辑（解析 / 脱敏 / 限流）。
 *
 * 为什么要自建收集端点：CSP 上线后须持续收集真实违规（观察期定策略、
 * enforce 后判回滚），但很多自托管部署没有外部上报服务。收集端点必须「有界」：
 * 请求体有上限、单 IP 有速率限制、全局有速率上限，且日志里不落
 * 带 query 的完整 URL（query 里可能带 token）。
 */

export const MAX_REPORT_BODY_BYTES = 64 * 1024
export const PER_IP_PER_MINUTE = 60
export const GLOBAL_PER_MINUTE = 600
export const RATE_WINDOW_MS = 60_000

interface CspViolationSummary {
  blockedUri: string
  violatedDirective: string
  documentUri: string
  sourceFile: string
  lineNumber: number | null
  disposition: string
}

/** 去掉 query/hash 并截断，避免把 URL 里的 token 写进日志。 */
export function sanitizeUri(value: unknown, max = 200): string {
  if (typeof value !== 'string' || value === '') return ''
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '')
  const withoutQuery = cleaned.split('#')[0]!.split('?')[0]!
  return withoutQuery.length > max ? withoutQuery.slice(0, max) + '…' : withoutQuery
}

// 未知值转日志文本：剥 C0/DEL 控制字符并截断（与 sanitizeUri 同口径）。
// violatedDirective/disposition 是未鉴权上报里攻击者可控的自由文本，
// 不净化可把近 64KB 内容塞进单行日志（日志放大），控制字符还会污染日志解析。
function asLogText(value: unknown, max: number): string {
  if (typeof value !== 'string' || value === '') return ''
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '')
  return cleaned.length > max ? cleaned.slice(0, max) + '…' : cleaned
}

// 未知值转行号：有限数字直返，其余返回 null
function asLineNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 单条上报对象 → 脱敏摘要；非 CSP 违规报告（deprecation 等）返回 null。 */
function summarizeReportObject(root: Record<string, unknown>): CspViolationSummary | null {
  const envelope = root['csp-report']
  const body =
    envelope && typeof envelope === 'object'
      ? (envelope as Record<string, unknown>)
      : root.type === 'csp-violation' && root.body && typeof root.body === 'object'
        ? (root.body as Record<string, unknown>)
        : null
  if (!body) return null

  return {
    blockedUri: sanitizeUri(body['blocked-uri'] ?? body.blockedURL),
    violatedDirective: asLogText(body['violated-directive'] ?? body.effectiveDirective, 200),
    documentUri: sanitizeUri(body['document-uri'] ?? body.documentURL),
    sourceFile: sanitizeUri(body['source-file'] ?? body.sourceFile),
    lineNumber: asLineNumber(body['line-number'] ?? body.lineNumber),
    disposition: asLogText(body.disposition, 50),
  }
}

/**
 * 同时兼容三种上报形态：
 *  - report-uri：`{"csp-report": {...}}`
 *  - report-to 单条：`{"type":"csp-violation","body":{...}}`
 *  - report-to 数组：Reporting API 实际以 JSON 数组批量发送
 *    `[{"type":"csp-violation","body":{...}}, ...]`，数组里混有
 *    deprecation 等其它报告类型时只取 csp-violation。
 * 单次解析上限 20 条（请求体已有 64KB 上限，再加条数闸防日志放大）。
 */
export const MAX_REPORTS_PER_REQUEST = 20

export function parseCspReports(raw: string): CspViolationSummary[] {
  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    return []
  }
  const items = Array.isArray(payload) ? payload : [payload]
  const summaries: CspViolationSummary[] = []
  for (const item of items) {
    if (summaries.length >= MAX_REPORTS_PER_REQUEST) break
    if (typeof item !== 'object' || item === null) continue
    const summary = summarizeReportObject(item as Record<string, unknown>)
    if (summary) summaries.push(summary)
  }
  return summaries
}

/** 单报告兼容入口：返回首条摘要，无有效报告时 null。 */
export function parseCspReport(raw: string): CspViolationSummary | null {
  return parseCspReports(raw)[0] ?? null
}

/** 极简滑动窗口限流：单 IP + 全局双闸，超限返回 false。 */
export class RateLimiter {
  private hits = new Map<string, number[]>()
  private global: number[] = []

  constructor(
    private readonly perKeyLimit: number = PER_IP_PER_MINUTE,
    private readonly globalLimit: number = GLOBAL_PER_MINUTE,
    private readonly windowMs: number = RATE_WINDOW_MS,
  ) {}

  allow(key: string, now: number = Date.now()): boolean {
    const cutoff = now - this.windowMs
    this.global = this.global.filter((t) => t > cutoff)
    if (this.global.length >= this.globalLimit) return false

    const bucket = (this.hits.get(key) ?? []).filter((t) => t > cutoff)
    if (bucket.length >= this.perKeyLimit) {
      this.hits.set(key, bucket)
      return false
    }
    bucket.push(now)
    this.hits.set(key, bucket)

    // 控制内存占用：只保留最近有命中的 key
    if (this.hits.size > 10_000) {
      for (const [k, times] of this.hits) {
        if (times.every((t) => t <= cutoff)) this.hits.delete(k)
      }
    }
    this.global.push(now)
    return true
  }

  // 清空 CSP 违规上报的去重缓存与全局上报记录
  reset(): void {
    this.hits.clear()
    this.global = []
  }
}

/** 读取请求体，超过上限立即截断并标记越界。 */
export async function readCappedBody(
  request: Request,
  maxBytes: number = MAX_REPORT_BODY_BYTES,
): Promise<{ text: string; tooLarge: boolean }> {
  const declared = Number(request.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { text: '', tooLarge: true }
  }
  const body = request.body
  if (!body) {
    const text = await request.text()
    return { text, tooLarge: text.length > maxBytes }
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let tooLarge = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > maxBytes) {
      tooLarge = true
      await reader.cancel().catch(() => {
        // 取消失败不影响结论：正文已超限，直接按 413 处理
      })
      break
    }
    chunks.push(value)
  }
  const merged = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(merged), tooLarge }
}
