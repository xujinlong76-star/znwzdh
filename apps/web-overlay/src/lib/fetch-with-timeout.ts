/**
 * 带超时与可取消的 fetch（AI 找站用）。
 *
 * 背景：POST /api/ai/find 的耗时长尾很大——平时约 6 秒，实测曾到 73 秒，
 * 服务端 LLM 预算是 120 秒。调用方如果裸 fetch 且全程禁用按钮，用户会在
 * 转圈里被晾 70 秒以上，看起来就像卡死（P1-⑥）。本函数把「超时」与
 * 「用户取消」区分成两种结果，调用方据此给超时重试、给取消留出口。
 *
 * - 超时（timeoutMs 内没返回）：先 abort 再返回 { kind: 'timeout' }；
 * - 用户取消：调返回的 cancel()，返回 { kind: 'aborted' }；
 * - 网络/其它异常：{ kind: 'error', error }，原样透传；
 * - 正常返回（含 HTTP 4xx/5xx）：{ kind: 'ok', response }，状态码由调用方判。
 *
 * 计时器在请求落定后一定清除；abort 只停本端等待，上游可能还在收尾
 * （与 ai-copilot-drawer 同一立场）。
 */
export type FetchWithTimeoutOutcome =
  | { kind: 'ok'; response: Response }
  | { kind: 'timeout' }
  | { kind: 'aborted' }
  | { kind: 'error'; error: unknown }

export interface FetchWithTimeoutHandle {
  promise: Promise<FetchWithTimeoutOutcome>
  cancel: () => void
}

export function fetchWithTimeout(
  input: Parameters<typeof fetch>[0],
  init: Omit<RequestInit, 'signal'> & { timeoutMs: number },
  fetchFn: typeof fetch = fetch,
): FetchWithTimeoutHandle {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, init.timeoutMs)
  const { timeoutMs: _timeoutMs, ...rest } = init
  const promise = fetchFn(input, { ...rest, signal: controller.signal })
    .then((response): FetchWithTimeoutOutcome => ({ kind: 'ok', response }))
    .catch((error): FetchWithTimeoutOutcome => {
      if (timedOut) return { kind: 'timeout' }
      if (controller.signal.aborted) return { kind: 'aborted' }
      return { kind: 'error', error }
    })
    .finally(() => clearTimeout(timer))
  return {
    promise,
    cancel: () => controller.abort(),
  }
}
