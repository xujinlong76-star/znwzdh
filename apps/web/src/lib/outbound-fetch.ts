import { readResponseLimited } from '@/lib/hub-proxy'

/**
 * 服务端出站 fetch 统一入口（D-06）。
 *
 * 此前多条服务端出站无超时、无界读：上游挂起则请求无限悬挂，
 * 上游回超大响应则无界读入内存。所有服务端出站（中枢直连、
 * GitHub API、auth 转发）统一走这里：默认 10 秒超时，
 * JSON 读取有字节上限。用户可控 URL 的抓取仍走 ssrf-guard
 * 的 guardedFetch（本 helper 不做 SSRF 防护，只做超时/有界）。
 */

export const OUTBOUND_TIMEOUT_MS = 10_000
export const OUTBOUND_JSON_MAX_BYTES = 1_048_576

/**
 * 带超时的 fetch：调用方自带 signal 时与超时信号合并（任一触发即中止）。
 */
export async function fetchWithTimeout(
  input: string | URL,
  init: RequestInit = {},
  timeoutMs: number = OUTBOUND_TIMEOUT_MS,
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal
  return fetch(input, { ...init, signal })
}

/**
 * 有界读 JSON：超限抛错；非法 JSON 回 null（与 res.json().catch(() => null) 同口径）。
 */
export async function readJsonLimited<T = unknown>(
  res: Response,
  maxBytes: number = OUTBOUND_JSON_MAX_BYTES,
): Promise<T | null> {
  const bytes = await readResponseLimited(res, maxBytes)
  if (bytes.length === 0) return null
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T
  } catch {
    return null
  }
}
