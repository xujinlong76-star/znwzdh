/**
 * 登录回跳地址白名单。
 *
 * callbackUrl 来自查询参数；若直接赋值给 location，会把用户带到站外，
 * 甚至执行 javascript: URL。这里只保留与当前 origin 同源的 http(s) 地址，
 * 并统一收敛为 path + search + hash。
 */
export const DEFAULT_CALLBACK_URL = '/admin'

/**
 * 规范化登录后回跳地址：只接受本站同源的 http(s) 路径，其余一律落到默认地址。
 * @param raw 待校验的回跳地址（可为空）
 * @param origin 本站 origin（同源判定基准）
 * @param fallback 校验失败时的默认回跳地址
 * @returns 安全的站内路径（含查询串与锚点），校验失败返回 fallback
 */
export function normalizeCallbackUrl(
  raw: string | null | undefined,
  origin: string,
  fallback = DEFAULT_CALLBACK_URL,
): string {
  if (!raw) return fallback

  try {
    const url = new URL(raw, origin)
    if (url.origin !== origin) return fallback
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return fallback

    const path = `${url.pathname}${url.search}${url.hash}`
    return path || fallback
  } catch {
    return fallback
  }
}
