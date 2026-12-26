/**
 * 首页微缓存资格闸（自 home-micro-cache.ts 拆分，2026-12-26 行数棘轮返修）：
 * 判定请求是否可走匿名微缓存；home-micro-cache.ts re-export 本模块公开 API，
 * 调用方（proxy / 测试）导入路径不变。零依赖、不 import node:*。
 */

export type HomeCacheBypassReason =
  | 'disabled'
  | 'non-production'
  | 'method'
  | 'path'
  | 'cookie'
  | 'auth'
  | 'proxy-identity'
  | 'rsc'
  | 'sensitive-query'

export type HomeCacheClassification =
  | { eligible: true; queryMode: 'canonical' | 'coalesced' }
  | { eligible: false; reason: HomeCacheBypassReason }

const PROXY_IDENTITY_HEADERS = [
  'x-forwarded-user',
  'x-auth-request-user',
  'x-auth-request-email',
  'cf-access-authenticated-user-email',
  'x-navhub-session',
  'x-user-id',
  'x-auth-token',
] as const

const RSC_INTERNAL_HEADERS = [
  'rsc',
  'next-router-state-tree',
  'next-router-prefetch',
  'next-url',
  'x-middleware-invoke',
  'next-action',
  'x-nextjs-data',
] as const

const SENSITIVE_QUERY_KEYS = new Set([
  'code',
  'state',
  'token',
  'session',
  'sig',
  'signature',
  'callbackurl',
  'redirect',
  'return',
  'error',
  'logout',
  'auth',
  'preview',
  'draft',
  'nocache',
  'no-cache',
  'refresh',
  'debug',
  'verify',
  'invite',
  'reset',
])

function headerLookup(
  headers: Headers | Record<string, string | undefined> | undefined,
  name: string,
): string | null {
  if (!headers) return null
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name)
  }
  const rec = headers as Record<string, string | undefined>
  const direct = rec[name]
  if (direct !== undefined) return direct
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(rec)) {
    if (k.toLowerCase() === lower && v !== undefined) return v
  }
  return null
}

/**
 * 资格闸：严守零 Cookie / 零鉴权 / 零反代身份头 / 零 RSC / 零敏感 query；
 * 其余非敏感 query（跟踪/分面/随机爬虫参数）全部合并到单一规范 `/` 槽位。
 * `/` 固定为中文首页（英文为独立 `/en` 路由），不对 Accept-Language 旁路，
 * 否则 Googlebot 与海外分面爬虫会 100% 击穿缓存。
 */
export function classifyHomeCacheRequest(
  req: {
    method: string
    pathname: string
    search: string
    cookie?: string | null
    authorization?: string | null
    headers?: Headers | Record<string, string | undefined>
  },
  env: Record<string, string | undefined>,
): HomeCacheClassification {
  if (env.NAVHUB_HOME_MICRO_CACHE === '0') return { eligible: false, reason: 'disabled' }
  if (env.NODE_ENV !== 'production') return { eligible: false, reason: 'non-production' }
  const m = req.method.toUpperCase()
  if (m !== 'GET' && m !== 'HEAD') return { eligible: false, reason: 'method' }
  if (req.pathname !== '/') return { eligible: false, reason: 'path' }
  const cookie = req.cookie ?? headerLookup(req.headers, 'cookie')
  if (cookie && cookie.trim().length > 0) return { eligible: false, reason: 'cookie' }
  const auth = req.authorization ?? headerLookup(req.headers, 'authorization')
  if (auth && auth.trim().length > 0) return { eligible: false, reason: 'auth' }
  for (const h of PROXY_IDENTITY_HEADERS) {
    const val = headerLookup(req.headers, h)
    if (val && val.trim().length > 0) return { eligible: false, reason: 'proxy-identity' }
  }
  for (const h of RSC_INTERNAL_HEADERS) {
    const val = headerLookup(req.headers, h)
    if (val !== null && val.trim().length > 0) return { eligible: false, reason: 'rsc' }
  }
  const rawSearch = (req.search ?? '').trim()
  if (rawSearch && rawSearch !== '?') {
    const qs = rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch
    const params = new URLSearchParams(qs)
    for (const key of params.keys()) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        return { eligible: false, reason: 'sensitive-query' }
      }
    }
    return { eligible: true, queryMode: 'coalesced' }
  }
  return { eligible: true, queryMode: 'canonical' }
}
