/** SSRF 防护核心类型与默认配置（自 ssrf-guard.ts 拆分，行数棘轮治理）。 */
export interface GuardOptions {
  timeoutMs: number
  maxBytes: number
  maxRedirects: number
  allowPrivateNetworks: boolean
  userAgent: string
  allowedHosts?: readonly string[]
  allowedPorts?: readonly number[]
  signal?: AbortSignal
  headerTimeoutOnly?: boolean
  hubKeepAlivePool?: boolean
  hubStreamingPool?: boolean
}

export function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export const DEFAULT_GUARD: GuardOptions = {
  timeoutMs: 8_000,
  maxBytes: 2 * 1024 * 1024,
  maxRedirects: 3,
  allowPrivateNetworks: false,
  userAgent: 'NavHubBot/0.1 (+https://github.com/navhub)',
}

export class SsrfBlockedError extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(`SSRF 防护拦截: ${reason}`)
    this.name = 'SsrfBlockedError'
    this.reason = reason
  }
}
