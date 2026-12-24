/**
 * fetch 超时失败的统一判定与文案（桌面深测 G 线）。
 *
 * `AbortSignal.timeout(ms)` 到期时 fetch 以 `TimeoutError` 的 DOMException
 * 拒绝；普通断网 / 服务不可达则是 TypeError 等其它异常。两者对用户的下一步
 * 不同（超时重试 vs 检查服务），文案必须分开，但判定只留这一份——注册页与
 * 收录反馈页此前各写一份 `err instanceof DOMException && ...`，改一处漏一处。
 */

/** 是否为 AbortSignal.timeout 到期抛出的超时错误 */
export function isTimeoutError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'TimeoutError'
}

/**
 * 按失败类型选用户文案：超时给 timeoutMessage，其余一律 fallbackMessage。
 * @param err catch 到的异常（未知形状）
 * @param timeoutMessage 超时时展示的文案
 * @param fallbackMessage 非超时失败展示的文案
 * @returns 应展示给用户的错误文案
 */
export function timeoutAwareErrorMessage(
  err: unknown,
  timeoutMessage: string,
  fallbackMessage: string,
): string {
  return isTimeoutError(err) ? timeoutMessage : fallbackMessage
}
