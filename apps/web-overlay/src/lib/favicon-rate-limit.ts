/**
 * favicon 代取端点限流（/api/favicon 与 /api/favicon-im 共用）。
 *
 * 背景：两端点公开无鉴权、无服务端缓存，每次请求都真打 Google/favicon.im
 * 上游（最长 8 秒、最大 2MB）。调用方递增子域名即可绕过浏览器缓存，
 * 单 IP 无限放大出站连接与带宽；站点动态面饱和期这是现成放大器，
 * 且出口 IP 被上游限流/封禁后全站图标代取一起失效。同类公开代理
 * weather/rss/similar 均已设防，唯 favicon 双端点此前裸奔。
 *
 * 口径与 weather 一致：优先 x-real-ip，x-forwarded-for 取末段防伪造；
 * 单 IP + 全局双层固定窗口，桶表有上限防伪造 IP 撑内存。
 * 阈值宽于正常页面图标量（首页一屏图标数十枚、浏览器缓存 1 天），
 * env 可调，脏值回落默认不放大。
 */

const RATE_WINDOW_MS = 60_000
const MAX_BUCKETS = 2_000
const DEFAULT_PER_IP_MAX = 180
const DEFAULT_GLOBAL_MAX = 600

/** env 正整数解析：脏值/非有限/非正回落默认，绝不因配置写错放大或误杀。 */
function envPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/** 取客户端标识（优先 x-real-ip），用于限流分桶。 */
export function faviconClientKey(headers: Headers): string {
  const realIp = headers.get('x-real-ip')?.trim()
  if (realIp) return realIp.slice(0, 64)
  const forwarded = headers.get('x-forwarded-for')
  const parts = forwarded?.split(',').map((s) => s.trim()).filter(Boolean)
  const client = parts && parts.length > 0 ? parts[parts.length - 1] : undefined
  return (client || 'unknown').slice(0, 64)
}

export interface FaviconRateLimiter {
  /** 记录一次请求，超限返回 true（调用方回 429 且不打上游）。 */
  check(key: string, now?: number): boolean
}

/** 固定窗口双层限流器；now 可注入便于测试。 */
export function createFaviconRateLimiter(options?: {
  perIpMax?: number
  globalMax?: number
  windowMs?: number
  maxBuckets?: number
}): FaviconRateLimiter {
  const perIpMax = options?.perIpMax ?? DEFAULT_PER_IP_MAX
  const globalMax = options?.globalMax ?? DEFAULT_GLOBAL_MAX
  const windowMs = options?.windowMs ?? RATE_WINDOW_MS
  const maxBuckets = options?.maxBuckets ?? MAX_BUCKETS
  const buckets = new Map<string, { windowStart: number; used: number }>()
  const globalBucket = { windowStart: 0, used: 0 }

  return {
    check(key: string, now: number = Date.now()): boolean {
      if (now - globalBucket.windowStart >= windowMs) {
        globalBucket.windowStart = now
        globalBucket.used = 1
      } else {
        globalBucket.used++
      }
      const bucket = buckets.get(key)
      if (!bucket || now - bucket.windowStart >= windowMs) {
        if (buckets.size >= maxBuckets) {
          for (const [k, v] of buckets) {
            if (now - v.windowStart >= windowMs) buckets.delete(k)
          }
          if (buckets.size >= maxBuckets) {
            let toDrop = Math.ceil(buckets.size * 0.2)
            for (const k of buckets.keys()) {
              if (toDrop-- <= 0) break
              buckets.delete(k)
            }
          }
        }
        buckets.set(key, { windowStart: now, used: 1 })
        return globalBucket.used > globalMax
      }
      bucket.used++
      return bucket.used > perIpMax || globalBucket.used > globalMax
    },
  }
}

const sharedLimiter = createFaviconRateLimiter({
  perIpMax: envPositiveInt('NAVHUB_FAVICON_PER_IP_MAX_PER_MIN', DEFAULT_PER_IP_MAX),
  globalMax: envPositiveInt(
    'NAVHUB_FAVICON_GLOBAL_MAX_PER_MIN',
    process.env.NODE_ENV === 'test' ? 10_000 : DEFAULT_GLOBAL_MAX,
  ),
})

/** 路由入口：按请求头分桶检查，超限返回 true。 */
export function faviconRateLimited(headers: Headers): boolean {
  return sharedLimiter.check(faviconClientKey(headers))
}
