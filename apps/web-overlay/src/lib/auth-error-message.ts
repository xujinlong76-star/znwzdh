/**
 * auth 页失败文案提取（复扫 2026-12-12）。
 *
 * 中枢错误信封是 `{ error: "RATE_LIMITED", message: "请求太频繁…" }`：
 * error 是机器码、message 才是人话。auth 页此前直接读 data.error，
 * 限流时把裸码 RATE_LIMITED 展示给用户。统一口径：
 * 优先 message；error 只有在是人话（非全大写蛇形码）时才展示；
 * 其余一律用调用方兜底文案。
 */
const MACHINE_CODE = /^[A-Z][A-Z0-9_]*$/

export function authErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    const { message, error } = data as { message?: unknown; error?: unknown }
    if (typeof message === 'string' && message.trim()) return message.trim()
    if (typeof error === 'string' && error.trim() && !MACHINE_CODE.test(error.trim())) {
      return error.trim()
    }
  }
  return fallback
}
