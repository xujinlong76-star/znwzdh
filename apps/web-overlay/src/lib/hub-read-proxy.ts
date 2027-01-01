/**
 * 公开只读代理：把 Web 层的裸 `/api/sites`、`/api/categories`、`/api/hotlist`
 * 转发到中枢的同名路由。
 *
 * 为什么需要：这些路由只在 Fastify 中枢（apps/api）注册，Web 层没有处理器、
 * 也没有 rewrite；单层 web 部署（NavSphere tier web）下裸地址无人 serve，
 * 直接返回 Next.js 404（2026-12-10 58q8.com 实测：/api/sites、/api/categories、
 * /api/hotlist 全是 404，/hot 页因此空态）。内部页面不受影响（服务端经 hubGet
 * 直连中枢），受影响的是直接打该地址的外部调用方（浏览器、采集 cron、SEO 审计）。
 *
 * 为什么不用 next.config.js rewrite：目标地址构建期固化，改中枢地址必须重构建
 * （与 /api/hub/[...path]/route.ts 同一理由）；本代理在运行时读
 * NAVHUB_STORAGE_BASE_URL，中枢换地址只需重启前端进程。
 *
 * 为什么不复用 /api/hub/* 的 forward：那条隧道按枢纽 scope 判决，read/write/admin
 * 一律要求管理员会话——匿名打 /api/hub/sites 会 401（按设计）。这里是公开读
 * 入口：只代理 GET，不转发 Authorization，不注入任何管理凭据；权限仍由中枢按
 * 各路由自己的 scope 裁决（开放模式下匿名可读；鉴权模式下 read-scope 路由匿名
 * 401，与直连中枢一致，不扩大权限面）。
 *
 * 超时 / 缓存头 / 空体判定复用 @/lib/hub-proxy（与 /api/hub 代理同一套）；
 * SSRF 钉死 host + 重定向复验复用 @/lib/ssrf-guard。
 *
 * 缓存与有界等待（2026-12-23 sites 链路超时优化）：线上实测中枢降级时
 * /api/sites?limit=5 约 3.1s、limit=1000 约 7.8s、health 约 7.4s，此前每请求
 * 无缓存直打中枢（fetch no-store），等满默认 30s 才 504 hub_upstream_timeout，
 * 且重复请求持续放大中枢负载。现 200 文本响应进进程内缓存（公开读、无凭据
 * 转发，缓存不跨权限面）：新鲜期直接命中；过期后只等有界窗口，超时先供
 * stale、底层请求继续后台填充（与 #1316 精选区/storage 缓存读同口径，race
 * 只界定等多久不取消底层）；上游超时/不可用/5xx 时 stale-if-error 兜底。
 * 冷缓存无 stale 可供时保持原口径等满上游超时、如实 504/502，不造假数据；
 * 4xx（404/429 等）永不以 stale 掩盖，404 还逐出缓存防已删站点复活。
 */
import { NextResponse } from 'next/server'
import { hubBaseUrl } from '@/lib/hub-base-url'
import {
  createDeadline,
  decodeBody,
  forwardCorrelationHeaders,
  isNullBodyStatus,
  isTextContentType,
  MAX_UPSTREAM_RESPONSE_BYTES,
  pickResponseHeaders,
  readBodyLimited,
  sanitizeForwardedFor,
  UpstreamBodyTooLargeError,
  upstreamTimeoutMs,
} from '@/lib/hub-proxy'
import {
  buildPinnedHubUrl,
  guardedFetch,
  hubGuardOptions,
  SsrfBlockedError,
} from '@/lib/ssrf-guard'

/** 运行时读中枢地址（每次调用都读，测试可改 env；与 /api/hub 代理同一口径）。 */
function hubBase(): string {
  return hubBaseUrl()
}

/** 新鲜期：中枢 /api/sites 自带 max-age=60，取其一半留刷新余量。env 可调（测试/运维）。 */
function freshMs(): number {
  const n = Number(process.env.NAVHUB_HUB_READ_FRESH_MS)
  return Number.isFinite(n) && n > 0 ? n : 30_000
}
/** stale 最长可供时长：超过即视为不可信，回到如实 504/502。 */
const STALE_MAX_MS = 600_000
/** 有 stale 时前台只等这么久（#1316 精选区 2s 同档）：等不到先供 stale。 */
function staleWaitMs(): number {
  const n = Number(process.env.NAVHUB_HUB_READ_STALE_WAIT_MS)
  return Number.isFinite(n) && n > 0 ? n : 2_500
}
/** 条目上限、单条字符上限与总估算字节上限：V8 UTF-16 字符串按 2 字节/字符估算，
 *  避免 64 × 2M 字符膨胀至 ~256MiB 堆内存（768MiB 容器占比 1/3）。 */
const CACHE_MAX_ENTRIES = 64
const CACHE_MAX_BODY_BYTES = 2 * 1024 * 1024
const CACHE_MAX_TOTAL_BYTES = 32 * 1024 * 1024

type CachedRead = { status: number; headers: Record<string, string>; text: string; storedAt: number }
type UpstreamResult =
  | { kind: 'response'; response: Response }
  | { kind: 'text'; status: number; headers: Record<string, string>; text: string }

const readCache = new Map<string, CachedRead>()
let readCacheBytes = 0
const inflightStaleRefreshes = new Map<string, Promise<UpstreamResult>>()

function estimateEntryBytes(entry: CachedRead): number {
  return entry.text.length * 2
}

function cacheDelete(key: string): void {
  const existing = readCache.get(key)
  if (!existing) return
  readCacheBytes -= estimateEntryBytes(existing)
  readCache.delete(key)
}

export function __resetHubReadCacheForTests(): void {
  readCache.clear()
  readCacheBytes = 0
  inflightStaleRefreshes.clear()
}

export function __getHubReadCacheStatsForTests(): {
  entries: number
  estimatedBytes: number
  maxEntries: number
  maxTotalBytes: number
} {
  return {
    entries: readCache.size,
    estimatedBytes: readCacheBytes,
    maxEntries: CACHE_MAX_ENTRIES,
    maxTotalBytes: CACHE_MAX_TOTAL_BYTES,
  }
}

function cacheStore(key: string, entry: CachedRead): void {
  const entryBytes = estimateEntryBytes(entry)
  if (entry.text.length > CACHE_MAX_BODY_BYTES || entryBytes > CACHE_MAX_TOTAL_BYTES) return
  cacheDelete(key)
  readCache.set(key, entry)
  readCacheBytes += entryBytes
  while (readCache.size > CACHE_MAX_ENTRIES || readCacheBytes > CACHE_MAX_TOTAL_BYTES) {
    const oldest = readCache.keys().next().value
    if (oldest === undefined) break
    cacheDelete(oldest)
  }
}

function cachedResponse(entry: CachedRead, mark: 'hit' | 'stale' | 'stale-if-error'): Response {
  const headers: Record<string, string> = { ...entry.headers, 'x-hub-cache': mark }
  // stale 不许下游再缓存放大陈旧度；新鲜命中保留中枢 cache-control。
  if (mark !== 'hit') headers['cache-control'] = 'no-store'
  return new NextResponse(entry.text || '{}', { status: entry.status, headers })
}

/**
 * GET 代理到中枢同名公开读路由。
 * @param request 传入请求（取查询串、XFF、取消信号）
 * @param segments 中枢路径段，如 ['sites']、['sites', id, 'similar']
 */
export async function proxyHubRead(
  request: Request,
  segments: string[],
): Promise<Response> {
  const base = hubBase()
  const normalizedBase = base.endsWith('/api') ? base.slice(0, -4) : base
  const url = new URL(request.url)
  const timeoutMs = upstreamTimeoutMs(undefined, segments, 'GET')
  // 缓存键必须无歧义编码段边界：旧键 segments.join('/') + url.search 会让
  // ['sites','x'] + '?y=1' 与 ['sites','x?y=1']（无查询串）撞键，后者本应被
  // 段校验拒绝（403）却能命中前者缓存载荷；'x/similar' 与 'x'+'similar' 同理。
  // JSON 编码保留段边界与段内字符，查询串以换行分隔，二者不可能串扰。
  const cacheKey = JSON.stringify(segments) + '\n' + url.search
  const cached = readCache.get(cacheKey)
  const ageMs = cached ? Date.now() - cached.storedAt : Number.POSITIVE_INFINITY
  const ifNoneMatch = request.headers.get('if-none-match')
  // 新鲜命中直接供出、不打中枢；带条件请求的按 etag 就地判 304，
  // etag 不符则必须回源（客户端手里是别的版本）。
  if (cached && ageMs < freshMs()) {
    if (!ifNoneMatch) return cachedResponse(cached, 'hit')
    if (cached.headers.etag && cached.headers.etag === ifNoneMatch) {
      return new NextResponse(null, {
        status: 304,
        headers: { ...cached.headers, 'x-hub-cache': 'hit' },
      })
    }
  }
  const stale = cached && ageMs <= STALE_MAX_MS ? cached : undefined
  // stale 非条件请求单飞复用在途后台回源，防止慢上游窗口内并发重复建连与多份 2MB~32MB 缓冲。
  const canCoalesceStale = Boolean(stale && !ifNoneMatch)
  const existingPending = canCoalesceStale ? inflightStaleRefreshes.get(cacheKey) : undefined
  const deadline = existingPending ? null : createDeadline(timeoutMs)
  /**
   * 客户端断开也要能掐断上游——但有 stale 时例外：前台有界等待超时后供
   * stale，底层请求要继续后台填充缓存（#1316 同口径），客户端随后断开
   * 不该把填充也掐掉；它仍受 deadline/guardedFetch 总超时封顶。
   */
  const upstreamSignal = deadline
    ? (stale ? deadline.signal : AbortSignal.any([deadline.signal, request.signal]))
    : null

  const pending: Promise<UpstreamResult> = existingPending ?? (async () => {
    const target = buildPinnedHubUrl(normalizedBase, segments, url.search).toString()
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (ifNoneMatch) headers['if-none-match'] = ifNoneMatch
    const xff = sanitizeForwardedFor(request.headers.get('x-forwarded-for'))
    if (xff) headers['x-forwarded-for'] = xff
    forwardCorrelationHeaders(request.headers, headers)
    const { response: upstream } = await guardedFetch(
      target,
      {
        ...hubGuardOptions(normalizedBase),
        timeoutMs,
        maxBytes: MAX_UPSTREAM_RESPONSE_BYTES,
        signal: upstreamSignal ?? undefined,
      },
      { method: 'GET', headers, cache: 'no-store' },
    )
    const responseHeaders = pickResponseHeaders(upstream.headers)
    if (isNullBodyStatus(upstream.status)) {
      return {
        kind: 'response',
        response: new NextResponse(null, { status: upstream.status, headers: responseHeaders }),
      }
    }
    const contentType = upstream.headers.get('content-type') ?? 'application/json'
    if (!isTextContentType(contentType)) {
      const bytes = await readBodyLimited(upstream.body, MAX_UPSTREAM_RESPONSE_BYTES, upstream.headers)
      return {
        kind: 'response',
        response: new Response(bytes as BodyInit, { status: upstream.status, headers: responseHeaders }),
      }
    }
    const bytes = await readBodyLimited(upstream.body, MAX_UPSTREAM_RESPONSE_BYTES, upstream.headers)
    return { kind: 'text', status: upstream.status, headers: responseHeaders, text: decodeBody(bytes) }
  })()

  if (!existingPending) {
    if (canCoalesceStale) {
      inflightStaleRefreshes.set(cacheKey, pending)
    }
    // 后台填充：无论前台等不等得到，200 落缓存、404 逐出；失败只记日志不抛
    // （前台路径另行处理同一 pending 的结果，这里防 unhandled rejection）；
    // 底层结算即清 deadline 定时器与单飞登记（不在前台提前清，保留后台总超时封顶）。
    void pending.then(
      (result) => {
        if (result.kind !== 'text') return
        if (result.status === 200) {
          cacheStore(cacheKey, { status: 200, headers: result.headers, text: result.text, storedAt: Date.now() })
        } else if (result.status === 404) {
          cacheDelete(cacheKey)
        }
      },
      () => {},
    ).finally(() => {
      deadline?.clear()
      if (canCoalesceStale && inflightStaleRefreshes.get(cacheKey) === pending) {
        inflightStaleRefreshes.delete(cacheKey)
      }
    })
  }

  try {
    let result: UpstreamResult
    if (stale) {
      let waitTimer: ReturnType<typeof setTimeout> | undefined
      const raced = await Promise.race([
        pending,
        new Promise<null>((resolve) => {
          waitTimer = setTimeout(() => resolve(null), staleWaitMs())
        }),
      ]).finally(() => {
        if (waitTimer !== undefined) clearTimeout(waitTimer)
      })
      if (raced === null) return cachedResponse(stale, 'stale')
      result = raced
    } else {
      result = await pending
    }
    if (result.kind === 'response') return result.response
    // 上游 5xx 且有 stale：供旧数据并明示，不把中枢故障透传成页面故障；
    // 4xx 如实透传（404/429 是语义答案，stale 掩盖会说谎）。
    if (result.status >= 500 && stale) return cachedResponse(stale, 'stale-if-error')
    return new NextResponse(result.text || '{}', { status: result.status, headers: result.headers })
  } catch (error) {
    if (error instanceof SsrfBlockedError) {
      return NextResponse.json(
        { error: '上游重定向目标不在允许范围内', code: 'hub_upstream_redirect_blocked' },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      )
    }
    if (error instanceof UpstreamBodyTooLargeError) {
      return NextResponse.json(
        { error: '中枢响应体超过代理上限', code: 'hub_upstream_too_large', retryable: false },
        { status: 502, headers: { 'cache-control': 'no-store' } },
      )
    }
    const clientGone = request.signal.aborted
    if (clientGone && !stale) {
      console.info('[hub-read-proxy] client closed before upstream answered:', segments.join('/'))
      return new NextResponse(null, { status: 499, headers: { 'cache-control': 'no-store' } })
    }
    const timedOut = Boolean(deadline?.signal.aborted)
    console.error('[hub-read-proxy] upstream ' + (timedOut ? 'timeout' : 'unavailable') + ':', error)
    if (stale) return cachedResponse(stale, 'stale-if-error')
    return NextResponse.json(
      {
        error: timedOut
          ? `58q8中枢响应超时（代理等待 ${Math.round(timeoutMs / 1000)} 秒后中断，不是中枢坏了）`
          : '58q8中枢不可用',
        code: timedOut ? 'hub_upstream_timeout' : 'hub_upstream_unavailable',
        retryable: true,
        timeoutMs,
      },
      { status: timedOut ? 504 : 502, headers: { 'cache-control': 'no-store' } },
    )
  } finally {
    // 有 stale 时 pending 可能还在后台填充：由 pending.finally() 在结算时统一清理 deadline。
    if (!stale) deadline?.clear()
  }
}
