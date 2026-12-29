/**
 * 登录回跳地址白名单。
 *
 * callbackUrl 来自查询参数；若直接赋值给 location，会把用户带到站外，
 * 甚至执行 javascript: URL。这里只保留与当前 origin 同源的 http(s) 路径，
 * 并统一收敛为 path + search + hash。
 *
 * 默认回跳必须是普通用户可访问的页面。/admin 有独立管理员邮箱白名单，
 * GitHub OAuth 成功不等于管理员授权；默认跳 /admin 会让普通用户完成 OAuth
 * 后立即被管理员守卫送回登录页。显式请求 /admin 仍保留原有权限检查。
 */
export const DEFAULT_CALLBACK_URL = '/me'

/**
 * 规范化登录后回跳地址：只接受本站同源的 http(s) 路径，其余一律落到默认地址。
 * @param raw 待校验的回跳地址（可为空）
 * @param origin 本站 origin（同源判定基准）
 * @param fallback 校验失败时的回退地址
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
    // 同源绝对 URL 的 pathname 可以是 //evil.example/phish（或 /\ 变体，
    // 特殊 scheme 下 \ 按 / 解析）：只验 origin 会收敛出协议相对外链，
    // router.replace / location.assign 会把它当站外地址跳走。
    // 与 safe-url / shortlink-target 的 //、/\ 拒绝口径一致。
    if (url.pathname.startsWith('//') || url.pathname.startsWith('/\\')) return fallback

    const path = `${url.pathname}${url.search}${url.hash}`
    return path || fallback
  } catch {
    return fallback
  }
}
