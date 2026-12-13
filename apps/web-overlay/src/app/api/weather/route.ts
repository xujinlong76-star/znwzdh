import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { NextResponse } from 'next/server'
import {
  SsrfBlockedError,
  guardedFetch,
  isBlockedIp,
  readTextLimited,
} from '@/lib/ssrf-guard'
import { envPositiveInt } from '@/lib/stream-budget'
import {
  DEFAULT_CITY_KEY,
  WEATHER_CITIES,
  airQualityUrlPath,
  dayLabel,
  forecastUrlPath,
  lookupSearchedCity,
  matchNearestBuiltinCity,
  registerSearchedCity,
  resolveCityKey,
  type AqiPollutants,
  type WeatherCity,
  type WeatherHour,
  type WeatherPayload,
} from '@/lib/modular/weather'

/**
 * 天气代取路由（Open-Meteo）。
 *
 * 为什么必须有这一层：小卡以前渲染的是文件里写死的一张静态表，卡片标题却叫
 * 「实时天气」——用户看到的是 2026 年某个假想的上海 24°C。现在数据真的来自上游。
 *
 * 与 /api/rss 的关键区别：这里不接受任意 URL，只接受 WEATHER_CITIES 里的 key
 * 或 /api/weather/search 注册过的不透明 id，坐标由服务端决定，所以不存在
 * 「拿本服务当免费代理」的开放面；SSRF 防护仍然复用，只为挡住 DNS 把官方域名
 * 指进内网这类异常。前端绝不自传经纬度。
 *
 * 诚实边界：
 *  - 上游没给某个字段 → 该字段留 null，展示层渲染「—」；
 *  - 空气指数是另一个上游（air-quality-api），失败时只把 AQI 置 null 并说明原因，
 *    不拖累气温/预报；
 *  - 本次取数失败但有历史成功结果 → 带 `stale:true` + `staleAt` 返回，卡片明说是旧观测；
 *  - stale 窗口 2 小时：天气是快变量，6 小时前的观测在转折天气时可能误导。
 *
 * 备源和风天气（QWeather）：只读服务端环境变量 QWEATHER_API_HOST / QWEATHER_API_KEY
 * 判断「是否已配置」，key 永不外泄、未配置时不触发任何和风调用；P0 只用 Open-Meteo，
 * 响应里 qweatherConfigured 供 /weather 页明示「未配置」。
 */

// nodejs：SSRF 防护需要 node:dns 做解析后 IP 校验，edge runtime 不具备该能力
// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

const WEATHER_ORIGIN = 'https://api.open-meteo.com'
const AIR_ORIGIN = 'https://air-quality-api.open-meteo.com'
const IP_GEO_PRIMARY_ORIGIN = 'https://ipwho.is'
const IP_GEO_FALLBACK_ORIGIN = 'https://get.geojs.io'
const DEFAULT_FORECAST_DAYS = 7
const MAX_FORECAST_DAYS = 16

const FETCH_TIMEOUT_MS = 8_000
// 空气质量为次要上游（失败仅将 AQI 置 null、不影响温度与 7 日预报），缩短超时避免拖垮主响应 8 秒
const AIR_FETCH_TIMEOUT_MS = 2_500
const IP_GEO_TIMEOUT_MS = 2_000
const IP_GEO_MAX_BYTES = 32 * 1024
const IP_GEO_TTL_MS = 6 * 60 * 60_000
const IP_GEO_FAIL_TTL_MS = 5 * 60_000
const IP_GEO_CACHE_MAX = 500
const MAX_BYTES = 128 * 1024
const TTL_MS = 10 * 60_000
const STALE_MAX_MS = 2 * 60 * 60_000
const MAX_ENTRIES = 200

const RATE_WINDOW_MS = 60_000
const RATE_MAX = 60

interface CacheEntry {
  at: number
  payload: WeatherPayload
}

type IpGeoCacheEntry =
  | { at: number; failed: false; city: WeatherCity; id: string; searched: boolean }
  | { at: number; failed: true }

const cache = new Map<string, CacheEntry>()
const ipGeoCache = new Map<string, IpGeoCacheEntry>()
// 并发请求合并（singleflight）：同城市/同 IP 并发到来只打一次上游，避免冷缓存突发穿透 Open-Meteo
const weatherInflight = new Map<string, Promise<WeatherPayload | { error: { reason: string; message: string; status: number } }>>()
const ipGeoInflight = new Map<string, Promise<{ city: WeatherCity; id: string; searched: boolean } | null>>()
const rateBuckets = new Map<string, { windowStart: number; used: number }>()
const globalRateBucket = { windowStart: 0, used: 0 }

// 写 IP 地理缓存，满了按 FIFO 丢最早的一条
function ipGeoCachePut(key: string, entry: IpGeoCacheEntry): void {
  if (ipGeoCache.size >= IP_GEO_CACHE_MAX) {
    const oldest = ipGeoCache.keys().next().value
    if (oldest !== undefined) ipGeoCache.delete(oldest)
  }
  ipGeoCache.set(key, entry)
}

// 规范化候选 IP（去括号/端口），非法或内网 IP 返回 null
function normalizeCandidateIp(raw: string): string | null {
  let s = raw.trim()
  if (!s) return null
  if (s.startsWith('[')) {
    const end = s.indexOf(']')
    if (end > 1) s = s.slice(1, end)
  } else if (isIP(s) === 0 && /^\d+\.\d+\.\d+\.\d+:\d+$/.test(s)) {
    s = s.replace(/:\d+$/, '')
  }
  if (isIP(s) === 0 || isBlockedIp(s)) return null
  return s
}

// 可信代理开关：仅当显式开启时才读取客户端可伪造的反代/CDN 头（cf-*、x-real-ip、
// x-vercel-* 与 XFF）。自托管直连公网时这些头可被任意伪造——开着 = 接受客户端改
// IP 定位/地理头（绕过限流、篡改定位城市），因此默认关闭、fail closed。
function trustProxyEnabled(): boolean {
  const raw = process.env.NAVHUB_WEATHER_TRUST_PROXY?.trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'yes'
}

/** 提取可路由的公网客户端 IP；回环或内网地址返回 null（触发服务端自主出口定位） */
function extractPublicClientIp(request: Request): string | null {
  // 未开启可信代理：拒绝一切客户端自报头，直接走服务端出口定位（__self__）
  if (!trustProxyEnabled()) return null
  const candidates: string[] = []
  const cfIp = request.headers.get('cf-connecting-ip')
  if (cfIp) candidates.push(cfIp)
  const realIp = request.headers.get('x-real-ip')
  if (realIp) candidates.push(realIp)
  const xff = request.headers.get('x-forwarded-for')
  if (xff) {
    const parts = xff.split(',').map((s) => s.trim()).filter(Boolean)
    for (let i = parts.length - 1; i >= 0; i--) {
      candidates.push(parts[i]!)
    }
  }
  for (const raw of candidates) {
    const valid = normalizeCandidateIp(raw)
    if (valid) return valid
  }
  return null
}

// 安全解码请求头值，解码失败返回原值
function safeDecodeHeader(raw: string | null): string {
  const s = (raw ?? '').trim()
  if (!s) return ''
  try {
    return decodeURIComponent(s).trim()
  } catch {
    return s
  }
}

// 按经纬度解析城市：先匹配最近的内置城市，否则用 IP 定位结果拼一个 geo 城市
function buildGeoResolvedCity(
  latitude: number,
  longitude: number,
  rawName: unknown,
  rawRegion: unknown,
  rawTimezone: unknown,
): { city: WeatherCity; id: string; searched: boolean } | null {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null

  const builtin = matchNearestBuiltinCity(latitude, longitude)
  if (builtin) {
    return { city: builtin, id: builtin.key, searched: false }
  }

  const name = (typeof rawName === 'string' ? rawName.trim() : '') || (typeof rawRegion === 'string' ? rawRegion.trim() : '')
  if (!name) return null
  const region = typeof rawRegion === 'string' && rawRegion.trim() !== name ? rawRegion.trim() : ''
  const timezone = typeof rawTimezone === 'string' && rawTimezone.trim() ? rawTimezone.trim() : 'auto'
  const hash = createHash('sha256').update(`${latitude.toFixed(2)},${longitude.toFixed(2)}`).digest('hex').slice(0, 10)
  const id = `geo-ip-${hash}`
  const city: WeatherCity = {
    key: `geo:${latitude},${longitude}`,
    name,
    region,
    latitude,
    longitude,
    timezone,
  }
  registerSearchedCity(id, city)
  return { city, id, searched: true }
}

/** 反向代理 / CDN 注入的地理头快路径（0ms，不额外出网） */
function resolveCityFromProxyHeaders(request: Request): { city: WeatherCity; id: string; searched: boolean } | null {
  // 地理头（cf-ipcity / x-vercel-ip-city）与 IP 头同源可伪造：仅可信代理开启时采信
  if (!trustProxyEnabled()) return null
  const cfCity = safeDecodeHeader(request.headers.get('cf-ipcity'))
  const cfLat = numOrNull(request.headers.get('cf-iplatitude'))
  const cfLon = numOrNull(request.headers.get('cf-iplongitude'))
  if (cfCity && cfLat !== null && cfLon !== null) {
    const resolved = buildGeoResolvedCity(
      cfLat,
      cfLon,
      cfCity,
      safeDecodeHeader(request.headers.get('cf-region')),
      request.headers.get('cf-timezone'),
    )
    if (resolved) return resolved
  }

  const vercelCity = safeDecodeHeader(request.headers.get('x-vercel-ip-city'))
  const vercelLat = numOrNull(request.headers.get('x-vercel-ip-latitude'))
  const vercelLon = numOrNull(request.headers.get('x-vercel-ip-longitude'))
  if (vercelCity && vercelLat !== null && vercelLon !== null) {
    const resolved = buildGeoResolvedCity(
      vercelLat,
      vercelLon,
      vercelCity,
      safeDecodeHeader(request.headers.get('x-vercel-ip-country-region')),
      request.headers.get('x-vercel-ip-timezone'),
    )
    if (resolved) return resolved
  }
  return null
}

// 经 guardedFetch 取 IP 地理 JSON，失败返回 null
async function fetchIpGeoJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const guarded = await guardedFetch(url, {
      timeoutMs: IP_GEO_TIMEOUT_MS,
      maxBytes: IP_GEO_MAX_BYTES,
      maxRedirects: 2,
      allowPrivateNetworks: false,
    })
    if (!guarded.response.ok) return null
    const { text, truncated } = await readTextLimited(guarded.response, IP_GEO_MAX_BYTES)
    if (truncated) return null
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

// 按客户端 IP 解析城市：先查缓存，再试 ipwho.is、get.geojs.io 两源
async function resolveCityByIp(request: Request): Promise<{ city: WeatherCity; id: string; searched: boolean } | null> {
  const fromHeaders = resolveCityFromProxyHeaders(request)
  if (fromHeaders) return fromHeaders

  const publicIp = extractPublicClientIp(request)
  const cacheKey = publicIp ?? '__self__'
  const now = Date.now()
  const hit = ipGeoCache.get(cacheKey)
  if (hit && now - hit.at < (hit.failed ? IP_GEO_FAIL_TTL_MS : IP_GEO_TTL_MS)) {
    if (hit.failed) return null
    if (hit.searched) registerSearchedCity(hit.id, hit.city)
    return { city: hit.city, id: hit.id, searched: hit.searched }
  }

  const inflightGeo = ipGeoInflight.get(cacheKey)
  if (inflightGeo) return inflightGeo

  const geoPromise = (async () => {
    // 主源：ipwho.is
    const primaryUrl = `${IP_GEO_PRIMARY_ORIGIN}/${publicIp ? encodeURIComponent(publicIp) : ''}`
    const primary = await fetchIpGeoJson(primaryUrl)
    if (primary && primary.success !== false) {
      const lat = numOrNull(primary.latitude)
      const lon = numOrNull(primary.longitude)
      const tzRaw = (primary.timezone && typeof primary.timezone === 'object')
        ? (primary.timezone as Record<string, unknown>).id
        : primary.timezone
      const resolved = lat !== null && lon !== null
        ? buildGeoResolvedCity(lat, lon, primary.city, primary.region || primary.country, tzRaw)
        : null
      if (resolved) {
        ipGeoCachePut(cacheKey, { at: now, failed: false, ...resolved })
        return resolved
      }
    }

    // 备源：get.geojs.io
    const fallbackUrl = `${IP_GEO_FALLBACK_ORIGIN}/v1/ip/geo${publicIp ? `/${encodeURIComponent(publicIp)}` : ''}.json`
    const fallback = await fetchIpGeoJson(fallbackUrl)
    if (fallback) {
      const lat = numOrNull(fallback.latitude)
      const lon = numOrNull(fallback.longitude)
      const resolved = lat !== null && lon !== null
        ? buildGeoResolvedCity(lat, lon, fallback.city, fallback.region || fallback.country, fallback.timezone)
        : null
      if (resolved) {
        ipGeoCachePut(cacheKey, { at: now, failed: false, ...resolved })
        return resolved
      }
    }

    ipGeoCachePut(cacheKey, { at: now, failed: true })
    return null
  })().finally(() => {
    ipGeoInflight.delete(cacheKey)
  })
  ipGeoInflight.set(cacheKey, geoPromise)
  return geoPromise
}

// 写天气缓存，满了按 FIFO 丢最早的一条
function cachePut(key: string, entry: CacheEntry): void {
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, entry)
}

// 取客户端 IP（优先 x-real-ip），用于限流
function clientKey(request: Request): string {
  // 未开启可信代理：不接受客户端自报头，一律走同一个 unknown 桶
  // （伪造 X-Real-IP / XFF 换假桶的窗口被关死，滥用由全局兜底预算拦）。
  if (!trustProxyEnabled()) return 'unknown'
  const realIp = request.headers.get('x-real-ip')?.trim()
  if (realIp) return realIp.slice(0, 64)
  const forwarded = request.headers.get('x-forwarded-for')
  const parts = forwarded?.split(',').map((s) => s.trim()).filter(Boolean)
  const client = parts && parts.length > 0 ? parts[parts.length - 1] : undefined
  return (client || 'unknown').slice(0, 64)
}

// 全局 + 单 IP 双层限流：超量返回 true，桶表满时先清过期桶
function rateLimited(key: string): boolean {
  const now = Date.now()
  if (now - globalRateBucket.windowStart >= RATE_WINDOW_MS) {
    globalRateBucket.windowStart = now
    globalRateBucket.used = 1
  } else {
    globalRateBucket.used++
  }
  const globalMax = envPositiveInt(
    'NAVHUB_WEATHER_GLOBAL_MAX_PER_MIN',
    process.env.NODE_ENV === 'test' ? 10_000 : 300,
  )
  const bucket = rateBuckets.get(key)
  if (!bucket || now - bucket.windowStart >= RATE_WINDOW_MS) {
    if (rateBuckets.size >= 2_000) {
      for (const [k, v] of rateBuckets) {
        if (now - v.windowStart >= RATE_WINDOW_MS) rateBuckets.delete(k)
      }
      if (rateBuckets.size >= 2_000) {
        let toDrop = Math.ceil(rateBuckets.size * 0.2)
        for (const k of rateBuckets.keys()) {
          if (toDrop-- <= 0) break
          rateBuckets.delete(k)
        }
      }
    }
    rateBuckets.set(key, { windowStart: now, used: 1 })
    return globalRateBucket.used > globalMax
  }
  bucket.used++
  return bucket.used > RATE_MAX || globalRateBucket.used > globalMax
}

// 返回统一格式的天气错误 JSON
function fail(reason: string, message: string, status: number) {
  return NextResponse.json({ ok: false, reason, message }, { status, headers: { 'Cache-Control': 'no-store' } })
}

/** 数值字段：脏值（字符串 / NaN / null）统一归 null，绝不当成 0 */
function numOrNull(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw)
    return Number.isFinite(n) ? n : null
  }
  return null
}

// 非数组转空数组，用于容错取数
function arr(raw: unknown): unknown[] {
  return Array.isArray(raw) ? raw : []
}

/** ISO 时刻字符串字段：非空字符串才收，脏值/缺失归 null */
function strOrNull(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() !== '' ? raw : null
}

// 按错误类型区分 SSRF 拦截/超时/网络失败
function reasonFromError(err: unknown): string {
  if (err instanceof SsrfBlockedError) return 'blocked'
  const name = err instanceof Error ? err.name : ''
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout'
  return 'network'
}

// 经 guardedFetch 取气象 JSON，失败返回带中文原因的结果
async function fetchJson(
  url: string,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; reason: string; message: string }> {
  let response: Response
  try {
    const guarded = await guardedFetch(url, {
      timeoutMs,
      maxBytes: MAX_BYTES,
      maxRedirects: 0,
      allowPrivateNetworks: false,
    })
    response = guarded.response
  } catch (err) {
    const reason = reasonFromError(err)
    if (err instanceof SsrfBlockedError) {
      return { ok: false, reason, message: `气象请求被 SSRF 防护拒绝：${err.reason}` }
    }
    return {
      ok: false,
      reason,
      message: reason === 'timeout' ? `气象服务在 ${timeoutMs / 1000} 秒内没有响应` : '无法连接气象服务（DNS 失败、连接被拒或 TLS 异常）',
    }
  }
  if (!response.ok) {
    return { ok: false, reason: 'upstream_status', message: `气象服务返回 HTTP ${response.status}` }
  }
  const { text, truncated } = await readTextLimited(response, MAX_BYTES)
  if (truncated) {
    return { ok: false, reason: 'bad_response', message: '气象响应超出大小上限，已中止解析' }
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'bad_response', message: '气象服务返回的不是预期 JSON 对象' }
    }
    return { ok: true, data: parsed as Record<string, unknown> }
  } catch {
    return { ok: false, reason: 'bad_response', message: '气象响应无法解析（上游返回了非 JSON 内容）' }
  }
}

/** 失败时若有历史成功结果，带出来并明确标注 stale */
function stalePayload(hit?: CacheEntry): (WeatherPayload & { cached: true }) | null {
  if (!hit || Date.now() - hit.at > STALE_MAX_MS) return null
  return { ...hit.payload, stale: true, staleAt: hit.at, cached: true }
}

/**
 * 逐小时取「从观测小时起的未来 24 格」：上游 hourly 从城市本地当日 00:00 排起，
 * 直接取前 24 格会把已经过去的半夜也算进来。按 current.time 的整点做锚点
 * （ISO 本地时间字符串可直接比较），锚点无效时回落到前 24 格；
 * 预报窗口末尾不足 24 格时有几格给几格，不补数。
 */
function sliceNext24Hours(
  hourly: Record<string, unknown>,
  anchorTime: string | null,
): WeatherHour[] {
  const times = arr(hourly.time)
  const temps = arr(hourly.temperature_2m)
  const codes = arr(hourly.weather_code)
  const probs = arr(hourly.precipitation_probability)
  const precips = arr(hourly.precipitation)
  const windSpeeds = arr(hourly.wind_speed_10m)
  const humidities = arr(hourly.relative_humidity_2m)
  let start = 0
  if (anchorTime) {
    // 锚到整点（含当前小时）：20:15 的观测，20:00 那格就是「这一小时」
    const anchorHour = `${anchorTime.slice(0, 13)}:00`
    const idx = times.findIndex((t) => typeof t === 'string' && t >= anchorHour)
    if (idx >= 0) start = idx
  }
  const out: WeatherHour[] = []
  for (let i = start; i < times.length && out.length < 24; i += 1) {
    const t = times[i]
    if (typeof t !== 'string' || t === '') continue
    out.push({
      time: t,
      tempC: numOrNull(temps[i]),
      code: numOrNull(codes[i]),
      precipProb: numOrNull(probs[i]),
      precipMm: numOrNull(precips[i]),
      windSpeedKmh: numOrNull(windSpeeds[i]),
      humidity: numOrNull(humidities[i]),
    })
  }
  return out
}

/** 缓存键必须区分城市与请求字段组合：同一城市 days/hourly 不同是两份数据 */
function cacheKeyFor(city: WeatherCity, searched: boolean, days: number, wantHourly: boolean): string {
  const cityPart = searched ? `geo:${city.latitude},${city.longitude}` : city.key
  return `${cityPart}|d${days}|h${wantHourly ? 1 : 0}`
}

// 判断是否配齐和风天气的 host 与 key
function qweatherConfigured(): boolean {
  return Boolean(process.env.QWEATHER_API_HOST?.trim() && process.env.QWEATHER_API_KEY?.trim())
}

/**
 * GET /api/weather：返回指定城市天气（auto 时按 IP 定位）。
 * 城市只认内置 key 与搜索注册 id，不接受前端自传经纬度。
 */
export async function GET(request: Request) {
  const sp = new URL(request.url).searchParams
  const rawCity = (sp.get('city') ?? '').trim()
  const isAuto = rawCity.toLowerCase() === 'auto'

  const daysParam = sp.get('days')
  // 注意 Number(null) 是 0 不是 NaN：没传 days 时必须回默认 7 天，不能掉成 1 天
  const daysRaw = daysParam === null ? Number.NaN : Number(daysParam)
  const days = Number.isFinite(daysRaw)
    ? Math.min(MAX_FORECAST_DAYS, Math.max(1, Math.floor(daysRaw)))
    : DEFAULT_FORECAST_DAYS
  const wantHourly = sp.get('hourly') !== '0'

  let city: WeatherCity | undefined
  let searched = false
  let resolvedCityKey = ''
  let locationSource: 'ip' | 'manual' | 'default' = 'manual'

  if (isAuto) {
    // auto 模式先过限流再打上游 IP 地理定位，防止恶意绕过限流刷定位源
    if (rateLimited(clientKey(request))) {
      return fail('rate_limited', '天气刷新过于频繁，请稍后再试', 429)
    }
    const ipResolved = await resolveCityByIp(request)
    if (ipResolved) {
      city = ipResolved.city
      searched = ipResolved.searched
      resolvedCityKey = ipResolved.id
      locationSource = 'ip'
    } else {
      city = WEATHER_CITIES[DEFAULT_CITY_KEY]!
      searched = false
      resolvedCityKey = DEFAULT_CITY_KEY
      locationSource = 'default'
    }
  } else {
    // 城市解析：先认内置 8 城 key，再认搜索注册的不透明 id；都不认才报 unknown。
    // 内置走 WEATHER_CITIES[resolved.key]（坐标只来自服务端表），搜索走服务端短期映射；
    // 前端自传的经纬度在这里没有任何入口。
    const resolved = resolveCityKey(sp.get('city'))
    const searchedCity = resolved.unknown && resolved.requested ? lookupSearchedCity(resolved.requested) : undefined
    city = !resolved.unknown ? WEATHER_CITIES[resolved.key]! : searchedCity
    if (!city) {
      return fail(
        'unknown_city',
        `城市标识「${resolved.requested}」不在内置城市表中，也不是本次搜索到的城市（搜索结果 24 小时有效）；可用值：${Object.keys(WEATHER_CITIES).join(' / ')}，或去 /weather 搜索城市。`,
        400,
      )
    }
    if (rateLimited(clientKey(request))) {
      return fail('rate_limited', '天气刷新过于频繁，请稍后再试', 429)
    }
    searched = searchedCity !== undefined
    resolvedCityKey = searched ? resolved.requested : city.key
    locationSource = 'manual'
  }

  const key = cacheKeyFor(city, searched, days, wantHourly)
  const hit = cache.get(key)
  // fresh=1 只跳过「命中即返回」，仍然写缓存：手动刷新要真取一次，但限流照旧拦着。
  const wantFresh = sp.get('fresh') === '1'
  if (hit && !wantFresh && Date.now() - hit.at < TTL_MS) {
    return NextResponse.json(
      { ok: true, ...hit.payload, cityKey: resolvedCityKey, locationSource, cached: true },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const runFetch = async (): Promise<WeatherPayload | { error: { reason: string; message: string; status: number } }> => {
    const [weatherResult, air] = await Promise.all([
      fetchJson(`${WEATHER_ORIGIN}${forecastUrlPath(city, days)}`, FETCH_TIMEOUT_MS),
      fetchJson(`${AIR_ORIGIN}${airQualityUrlPath(city)}`, AIR_FETCH_TIMEOUT_MS),
    ])
    if (!weatherResult.ok) {
      return { error: { reason: weatherResult.reason, message: weatherResult.message, status: 502 } }
    }

    const data = weatherResult.data
    const currentRaw = (data.current && typeof data.current === 'object' ? data.current : {}) as Record<string, unknown>
    const daily = (data.daily && typeof data.daily === 'object' ? data.daily : {}) as Record<string, unknown>
    const hourlyRaw = (data.hourly && typeof data.hourly === 'object' ? data.hourly : {}) as Record<string, unknown>
    const times = arr(daily.time)
    const codes = arr(daily.weather_code)
    const highs = arr(daily.temperature_2m_max)
    const lows = arr(daily.temperature_2m_min)
    const precipProbs = arr(daily.precipitation_probability_max)
    const precipSums = arr(daily.precipitation_sum)
    const sunrises = arr(daily.sunrise)
    const sunsets = arr(daily.sunset)
    const uvMax = arr(daily.uv_index_max)

    const observedAt = typeof currentRaw.time === 'string' ? currentRaw.time : null
    const payload: WeatherPayload = {
      cityKey: resolvedCityKey,
      cityName: city.name,
      cityRegion: city.region,
      current: {
        tempC: numOrNull(currentRaw.temperature_2m),
        feelsLikeC: numOrNull(currentRaw.apparent_temperature),
        humidity: numOrNull(currentRaw.relative_humidity_2m),
        code: numOrNull(currentRaw.weather_code),
        windSpeedKmh: numOrNull(currentRaw.wind_speed_10m),
        windDirectionDeg: numOrNull(currentRaw.wind_direction_10m),
        precipMm: numOrNull(currentRaw.precipitation),
        observedAt,
      },
      days: times.slice(0, days).map((t, i) => ({
        date: typeof t === 'string' ? t : '',
        label: dayLabel(typeof t === 'string' ? t : '', i),
        code: numOrNull(codes[i]),
        highC: numOrNull(highs[i]),
        lowC: numOrNull(lows[i]),
        precipProbMax: numOrNull(precipProbs[i]),
        precipSumMm: numOrNull(precipSums[i]),
        sunrise: strOrNull(sunrises[i]),
        sunset: strOrNull(sunsets[i]),
        uvIndexMax: numOrNull(uvMax[i]),
      })),
      hourly: wantHourly ? sliceNext24Hours(hourlyRaw, observedAt) : [],
      aqi: null,
      aqiNote: null,
      aqiPollutants: null,
      source: 'open-meteo',
      fetchedAt: Date.now(),
      stale: false,
      staleAt: null,
      locationSource,
      qweatherConfigured: qweatherConfigured(),
    }

    // 空气指数与气温并行拉取：它挂了只让 AQI 变未知，不该把整张天气卡判死
    if (air.ok) {
      const airCurrent = (air.data.current && typeof air.data.current === 'object' ? air.data.current : {}) as Record<string, unknown>
      const aqi = numOrNull(airCurrent.us_aqi)
      if (aqi === null) payload.aqiNote = '空气指数上游未返回该字段'
      else payload.aqi = aqi
      const pollutants: AqiPollutants = {
        pm25: numOrNull(airCurrent.pm2_5),
        pm10: numOrNull(airCurrent.pm10),
        o3: numOrNull(airCurrent.ozone),
        no2: numOrNull(airCurrent.nitrogen_dioxide),
        so2: numOrNull(airCurrent.sulphur_dioxide),
        co: numOrNull(airCurrent.carbon_monoxide),
      }
      payload.aqiPollutants = pollutants
    } else {
      payload.aqiNote = `空气指数未取到（${air.message}）`
    }

    if (payload.days.length === 0) {
      return { error: { reason: 'bad_response', message: `气象服务没有返回任何预报（城市：${city.name}）`, status: 502 } }
    }

    // 缓存时刻必须等于 payload.fetchedAt：再调一次 Date.now() 会把「空气指数那一跳」的
    // 耗时算进观测时间，于是 TTL/STALE 按一个比真实观测更晚的钟走，
    // 而卡片上写的 staleAt 也是什么都没取过的时刻。
    cachePut(key, { at: payload.fetchedAt, payload })
    return payload
  }

  let fetchPromise = !wantFresh ? weatherInflight.get(key) : undefined
  if (!fetchPromise) {
    fetchPromise = runFetch().finally(() => {
      if (weatherInflight.get(key) === fetchPromise) weatherInflight.delete(key)
    })
    if (!wantFresh) weatherInflight.set(key, fetchPromise)
  }

  const outcome = await fetchPromise
  if ('error' in outcome) {
    const stale = stalePayload(hit)
    if (stale) {
      return NextResponse.json(
        { ok: true, ...stale, cityKey: resolvedCityKey, locationSource },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    }
    return fail(outcome.error.reason, outcome.error.message, outcome.error.status)
  }

  return NextResponse.json(
    { ok: true, ...outcome, cityKey: resolvedCityKey, locationSource, cached: false },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
