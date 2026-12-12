/**
 * 管理端采集/巡检接口的**响应解析收口**（客户端安全，零 Node 依赖）。
 *
 * 为什么需要（2026-12-12 实测）：
 *   巡检批次接口在运行期抛异常时，网关/运行时回的是 HTML 错误页
 *   （正文以 `<html> <h...` 开头），前端直接 `await res.json()` 抛
 *   `SyntaxError: Unexpected token '<', "<html> <h"... is not valid JSON`。
 *   这条消息只有开发者看得懂：运维看到的是「巡检失败：Unexpected token '<'」，
 *   既不知道是哪一层坏（网关 502/504？运行时 500？），也拿不到后端自己的错误码。
 *
 * 口径：
 *   - 先读 **文本**，再判断像不像 JSON；不像就转成「HTTP 状态 + 正文摘要」；
 *   - 2xx 且是 JSON → ok；
 *   - 非 2xx → 仍尝试解析 JSON，把后端 `error`/`message`/`details` 提出来当可读原因，
 *     解析不出来就用状态码兜底；
 *   - 绝不在这里吞错：调用方拿到 `error` 就必须显示出来。
 */

/** 正文摘要上限：够定位（HTML 错误页开头 / 网关提示），不把整页 HTML 塞进 toast */
export const API_BODY_SNIPPET_LIMIT = 120

/** 只依赖 Response 的三个成员：测试可传任意同形对象，不必构造真 Response */
export interface FetchLikeResponse {
  ok: boolean
  status: number
  text: () => Promise<string>
}

export interface ApiJsonResult<T> {
  /** true = HTTP 2xx 且正文是合法 JSON */
  ok: boolean
  status: number
  /** 解析出的 JSON（解析失败为 null） */
  data: T | null
  /** 可读失败原因；ok 时为 null */
  error: string | null
  /** 原始正文（已截断），便于把 HTML 错误页摘要显示给运维 */
  raw: string
}

// 把正文压成一行摘要：去掉换行与多余空白，超长截断
function snippet(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim()
  return flat.length > API_BODY_SNIPPET_LIMIT
    ? `${flat.slice(0, API_BODY_SNIPPET_LIMIT)}…`
    : flat
}

/**
 * 从结构化错误体里取人话原因：兼容本仓各接口的 `error` / `message` / `details` 三种字段。
 * 取不到返回 null，由调用方用状态码兜底。
 */
export function extractApiError(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const record = data as Record<string, unknown>
  for (const key of ['error', 'message', 'details'] as const) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

/**
 * 读一个接口响应：永远不抛，永远给出可读结论。
 *
 * @param res fetch 返回的 Response（或同形对象）
 * @returns ok / status / data / error / raw
 */
export async function readApiJson<T = unknown>(res: FetchLikeResponse): Promise<ApiJsonResult<T>> {
  let body = ''
  try {
    body = await res.text()
  } catch {
    // 正文都读不出来（连接被掐断）：状态码仍然可信，按状态码报错
    return {
      ok: false,
      status: res.status,
      data: null,
      raw: '',
      error: `读取响应失败（HTTP ${res.status}），连接可能已中断`,
    }
  }

  const trimmed = body.trim()
  const looksLikeJson = trimmed.startsWith('{') || trimmed.startsWith('[')

  if (!looksLikeJson) {
    // HTML 错误页 / 纯文本网关提示：这是本轮实测的根因场景
    const summary = snippet(trimmed)
    return {
      ok: false,
      status: res.status,
      data: null,
      raw: trimmed,
      error: res.ok
        ? `接口返回的不是 JSON（HTTP ${res.status}）：${summary || '空响应'}`
        : `接口异常（HTTP ${res.status}，返回非 JSON）：${summary || '空响应'}`,
    }
  }

  let data: T | null = null
  try {
    data = JSON.parse(trimmed) as T
  } catch {
    return {
      ok: false,
      status: res.status,
      data: null,
      raw: trimmed,
      error: `接口返回的 JSON 无法解析（HTTP ${res.status}）：${snippet(trimmed)}`,
    }
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      data,
      raw: trimmed,
      error: extractApiError(data) ?? `请求失败（HTTP ${res.status}）`,
    }
  }

  return { ok: true, status: res.status, data, raw: trimmed, error: null }
}
