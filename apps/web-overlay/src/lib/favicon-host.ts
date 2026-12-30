/**
 * favicon 代取端点的 hostname 解析（两个路由共用）。
 *
 * 历史实现把 `?domain=` 原样拼进 Google/favicon.im 的上游 URL：调用方传完整 URL
 * （https://example.com/path）时，`/` `?` `#` `&` 会改变上游请求的路径与查询语义，
 * 构成参数注入 + 无界第三方代取面。这里统一收敛为「先解析出纯主机名再拼接」。
 */

import { StreamBudget } from './stream-budget'

/** 合法主机名：至少一段点分结构，禁止空白/路径/查询字符。 */
const DOMAIN_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/

/**
 * 从原始字符串里提取 favicon 用域名：完整 URL 取 hostname，裸域名直接校验；超长、含非法字符或不合域名格式返回 null。
 * @param raw 原始输入（URL 或裸域名）
 * @returns 合法域名，无效返回 null
 */
export function extractFaviconHostname(raw: string | null): string | null {
  if (!raw) return null
  const value = raw.trim()
  if (!value || value.length > 253) return null
  let host = value
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
    try { host = new URL(value).hostname } catch { /* 非法 URL 格式，拒绝并返回 null */ return null }
  }
  if (/[\/?#@\s]/.test(host)) return null
  host = host.split(':')[0].replace(/\.$/, '')
  return DOMAIN_RE.test(host) ? host : null
}

/**
 * favicon 双端点共用出站预算（fixall 2026-12-30 搭车 #1779）：
 * 两端点匿名可达、无服务端缓存，换 domain 即可绕过 CDN/浏览器缓存，
 * 每请求驱动一次上游抓取（最长 8s、2MB）——同族 weather/rss/similar
 * 均已设闸，唯独这里连 per-IP 都没有。两端点共用同一桶，防切换端点绕过；
 * 首页一屏并发加载数十图标且 NAT 共享 IP，单 IP 额度宽于 rss/weather。
 */
const faviconBudget = new StreamBudget({
  maxConcurrent: 32,
  maxPerWindow: 300,
  windowMs: 60_000,
})

/** 取客户端 IP（优先 x-real-ip，XFF 取末段防伪造），与 weather 路由同口径。 */
function faviconClientKey(headers: Headers): string {
  const realIp = headers.get('x-real-ip')?.trim()
  if (realIp) return realIp.slice(0, 64)
  const parts = headers.get('x-forwarded-for')?.split(',').map((s) => s.trim()).filter(Boolean)
  const client = parts && parts.length > 0 ? parts[parts.length - 1] : undefined
  return (client || 'unknown').slice(0, 64)
}

/**
 * 申请一个 favicon 出站槽位。
 * @returns null 表示已占用（调用方必须在 finally 里 releaseFaviconBudget）；
 *          否则为拒绝原因 rate_limited / saturated
 */
export function acquireFaviconBudget(headers: Headers): 'rate_limited' | 'saturated' | null {
  return faviconBudget.tryAcquire(faviconClientKey(headers))
}

/** 释放一个 favicon 出站并发槽位；窗口计数不回退。 */
export function releaseFaviconBudget(): void {
  faviconBudget.release()
}
