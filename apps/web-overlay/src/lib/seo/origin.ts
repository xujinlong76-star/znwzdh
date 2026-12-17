import { headers } from 'next/headers'

/**
 * 站点对外 origin 的唯一来源。
 *
 * 为什么不用 `NAVHUB_PUBLIC_URL`：那个变量与 `PORT=8787` 相邻、示例值是
 * `http://localhost:8787`，语义上是中枢 API 自己的对外地址，一个变量不能
 * 同时承担「API 地址」与「站点地址」两种语义。canonical / sitemap / OG 全部
 * 依赖这里，写错就是整站指向错误域名。
 *
 * 顺序很重要：先读环境变量，只有缺失时才触碰 `headers()`。
 * 一旦无条件调用 `headers()`，sitemap / robots / 详情页都会被钉死为动态渲染，
 * `revalidate` 写了也不生效。
 */
/**
 * 从请求头里提取 origin。
 *
 * `Host` / `x-forwarded-*` 都可由客户端伪造（Host 头投毒会把 canonical、
 * sitemap、OG 全部指向攻击者域名）。这里做格式收敛：只接受
 * `host[:port]`，拒绝 userinfo、路径、空白与控制字符；协议只认 http/https。
 * 真正部署时仍应优先配置 `NAVHUB_SITE_URL`，请求头推导只是兜底。
 */
export function originFromHeaders(
  hostHeader: string | null | undefined,
  protoHeader: string | null | undefined,
): string | null {
  // 取第一个值（逗号分隔的转发链）。这里刻意**不 trim**：首尾空白本身
  // 就是可疑格式（正常代理不会带），直接拒绝比“帮忙修正”更安全。
  const rawHost = (hostHeader ?? '').split(',')[0] ?? ''
  if (!rawHost || rawHost.length > 253) return null
  if (/[\/\\?#@\s]/.test(rawHost)) return null
  let normalizedHost: string
  try {
    const parsed = new URL(`http://${rawHost}`)
    if (!parsed.hostname || parsed.username || parsed.password || parsed.pathname !== '/') return null
    normalizedHost = parsed.host
  } catch {
    return null
  }
  const rawProto = (protoHeader ?? 'https').split(',')[0]?.trim().toLowerCase() ?? 'https'
  const proto = rawProto === 'http' ? 'http' : 'https'
  return `${proto}://${normalizedHost}`
}

/**
 * 配置值的格式收敛：必须是纯 origin（http/https + host[:port]），
 * 拒绝路径、查询串、userinfo 与非法协议。canonical/sitemap/OG 都靠这个值，
 * 一个尾斜杠或路径都会拼出错误 URL。
 */
export function normalizeConfiguredOrigin(value: string | null | undefined): string | null {
  const raw = value?.trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username || url.password || url.search || url.hash) return null
    if (url.pathname !== '/' && url.pathname !== '') return null
    return url.origin
  } catch {
    return null
  }
}

/**
 * 主机名是否非公网（localhost / 回环 / 私网 / 链路本地 / 未指定地址）。
 *
 * 生产环境把 NAVHUB_SITE_URL 配成这类地址，canonical/sitemap/OG 会整站
 * 指向本机或内网，搜索引擎无法收录且属静默降级——siteOrigin /
 * configuredSiteOrigin 在生产环境对此直接抛错（fail-loud），而不是
 * 照常产出错误 origin。开发环境与 CI/e2e（NAVHUB_E2E_PROD=1 或 CI）
 * 豁免：e2e 生产服务器本就以 http://localhost:<port> 注入该变量。
 */
export function isNonPublicHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '::1' || host === '::') return true
  if (/^(?:fc|fd)[0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return true
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!v4) return false
  const [a, b] = [Number(v4[1]), Number(v4[2])]
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

function assertPublicConfiguredOrigin(origin: string): string {
  if (process.env.NODE_ENV !== 'production') return origin
  if (process.env.NAVHUB_E2E_PROD === '1' || process.env.CI) return origin
  if (!isNonPublicHostname(new URL(origin).hostname)) return origin
  throw new Error(
    `NAVHUB_SITE_URL 指向非公网地址 ${origin}：生产环境的 canonical/sitemap/OG 不能指向 localhost/内网，请改成公网域名`,
  )
}

/**
 * 解析本站公开 origin：优先用 NAVHUB_SITE_URL 配置，非法配置生产环境直接抛错、开发环境降级为请求头推导。
 * @returns 配置或请求头推导出的 origin；请求头不可用时返回 null
 */
export async function siteOrigin(): Promise<string | null> {
  const configured = normalizeConfiguredOrigin(process.env.NAVHUB_SITE_URL)
  if (configured) return assertPublicConfiguredOrigin(configured)
  // 配了但格式非法时不要悄悄回落到请求头：Host 可由客户端伪造，
  // canonical 指向攻击者域名比配置错误更危险。生产环境直接失败，
  // 开发环境降级为请求头推导但留日志。
  if (process.env.NAVHUB_SITE_URL?.trim()) {
    const message = 'NAVHUB_SITE_URL 格式非法（必须是纯 http/https origin，不含路径/查询串）'
    if (process.env.NODE_ENV === 'production') throw new Error(message)
    console.error(message)
  }

  const h = await headers()
  // 反代链路上没有 x-forwarded-proto 时按 https 兜底：自托管的公开站点基本都是 https，
  // 兜底成 http 会让 sitemap 出现 http 地址，比兜底成 https 更容易出问题。
  return originFromHeaders(h.get('x-forwarded-host') ?? h.get('host'), h.get('x-forwarded-proto'))
}

/** 同步版本：给不能 await 的地方（如 route handler 的常量初始化）用。 */
export function configuredSiteOrigin(): string | null {
  const configured = normalizeConfiguredOrigin(process.env.NAVHUB_SITE_URL)
  return configured ? assertPublicConfiguredOrigin(configured) : null
}
