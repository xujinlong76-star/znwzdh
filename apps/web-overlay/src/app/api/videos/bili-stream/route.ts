import { NextRequest, NextResponse } from 'next/server'
import { apiErrorResponse } from '@/lib/api-error'
import { ensureHttpsUrl, isAllowedBilivideoStreamHost } from '@/lib/video-bilibili-hd-parser'
import {
  clampRangeHeader,
  envPositiveInt,
  GLOBAL_BUDGET_KEY,
  readWithIdleTimeout,
  resolveRateLimitKey,
  StreamBudget,
} from '@/lib/stream-budget'
import { guardedFetch, SsrfBlockedError, type GuardedFetchResult, type GuardOptions } from '@/lib/ssrf-guard'

// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

const UPSTREAM_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Referer': 'https://www.bilibili.com/',
  'Origin': 'https://www.bilibili.com',
}

/**
 * 资源上限（P0-5）。
 *
 * 修复前这个代理没有任何闸门：`fetch` 不带 signal（上游挂着就一直占 socket）、
 * 响应体原样透传（无长度上限）、公开无鉴权也无限流。
 * 默认值面向公网；慢链路/压测可以用环境变量收紧或放宽。
 */
const HEADER_TIMEOUT_MS = envPositiveInt('NAVHUB_BILI_STREAM_HEADER_TIMEOUT_MS', 8_000)
const IDLE_TIMEOUT_MS = envPositiveInt('NAVHUB_BILI_STREAM_IDLE_TIMEOUT_MS', 30_000)
const MAX_RANGE_BYTES = envPositiveInt('NAVHUB_BILI_STREAM_MAX_RANGE_BYTES', 8 * 1024 * 1024)
const STREAM_BUDGET = new StreamBudget({
  maxConcurrent: envPositiveInt('NAVHUB_BILI_STREAM_MAX_CONCURRENT', 32),
  // 测试进程放宽，避免同一套件内的用例互相吃掉额度（仍可用环境变量显式收紧来测拒绝分支）
  maxPerWindow: envPositiveInt(
    'NAVHUB_BILI_STREAM_MAX_PER_MIN',
    process.env.NODE_ENV === 'test' ? 10_000 : 60
  ),
  windowMs: 60_000,
})
/**
 * 全局兜底预算（升级方案 P1-7）：x-forwarded-for 可伪造，直连部署时换头
 * 就能绕过按调用方的窗口额度，这份进程级总闸门伪造不掉。按调用方的分桶
 * 保留为体验层（正常用户互不牵连），滥用防护以全局预算为准。
 */
const GLOBAL_STREAM_BUDGET = new StreamBudget({
  maxConcurrent: envPositiveInt('NAVHUB_BILI_STREAM_GLOBAL_MAX_CONCURRENT', 64),
  maxPerWindow: envPositiveInt(
    'NAVHUB_BILI_STREAM_GLOBAL_MAX_PER_MIN',
    process.env.NODE_ENV === 'test' ? 10_000 : 600
  ),
  windowMs: 60_000,
})

// 返回视频流代理被限流（429）或并发已满（503）的响应
function budgetDenied(denial: 'rate_limited' | 'saturated'): NextResponse {
  return NextResponse.json(
    {
      error:
        denial === 'rate_limited'
          ? '请求过于频繁，请稍后重试或改用直链'
          : '视频流代理并发已满，请稍后重试或改用直链',
    },
    { status: denial === 'rate_limited' ? 429 : 503, headers: { 'Retry-After': '5' } }
  )
}

/**
 * 只给「响应头阶段」套超时。
 *
 * 不能用一个 `AbortSignal.timeout(8000)` 贯穿全程：定时器在 8 秒后会照样掐断正在
 * 播放的响应体。头到位就 clearTimeout，之后由空闲超时逐块把关。
 *
 * 2026-12-05 R68：内层改走 guardedFetch（headerTimeoutOnly：守卫自己的计时器
 * 同样只覆盖响应头阶段），这里是路由层的第二道头超时闸；两道都是头超时，
 * 响应头一到就停表，流式播放不再受总超时掐断。
 */
async function guardedFetchWithHeaderTimeout(
  url: string,
  options: Partial<GuardOptions>,
  init: RequestInit,
  timeoutMs: number
): Promise<GuardedFetchResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await guardedFetch(url, { ...options, signal: controller.signal }, init)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 路由内联的显式域名白名单（SSRF 2026-11-25 补齐）。
 *
 * lib 的 isAllowedBilivideoStreamHost 已做同口径后缀校验 + 每跳 DNS/IP 校验，
 * 真实 SSRF 已缓解；但那份校验在另一个模块里，CodeQL 不把它当成 sanitizer。
 * 这里在路由内联再做一次 `new URL()` + 显式成员检查（与 lib 同口径的后缀表，
 * 另加端口只许 80/443、禁 URL 内嵌凭据），入口与每个重定向跳都过一遍。
 * 校验不通过即 403。
 *
 * 2026-12-05 R68：出站改走 guardedFetch 的流式钉扎出口（见下
 * guardedFetchWithHeaderTimeout）：每跳先 DNS 解析 + IP 校验、再把校验过
 * 的 IP 钉到 socket，关闭此前“校验后 fetch”两次独立解析之间的 DNS 重绑定
 * 窗口。safeFetch 会 arrayBuffer() 全量缓冲，吃掉 Range 流式播放，故不用它；
 * guardedFetch 本就是流式返回（bufferBody: false），可直接透传。
 */
const BILI_STREAM_ALLOWED_SUFFIXES = [
  '.bilivideo.com',
  '.bilivideo.cn',
  '.hdslb.com',
  '.akamaized.net',
  '.biliapi.net',
]

/** guardedFetch 的 allowedHosts 写法（*. 后缀通配，与上表同口径） */
const BILI_STREAM_ALLOWED_HOSTS = BILI_STREAM_ALLOWED_SUFFIXES.map((suffix) => '*' + suffix)

// 判断 URL 是否为允许的 B 站流媒体域名（仅 80/443 端口、无账密）
function isAllowedBiliStreamHostInline(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
  if (parsed.username || parsed.password) return false
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
  if (port !== 80 && port !== 443) return false
  const host = parsed.hostname.toLowerCase()
  return BILI_STREAM_ALLOWED_SUFFIXES.some((suffix) => host.endsWith(suffix))
}

/** 尽力而为的标记：播放器看到它就知道失败时该回退直链，而不是死等代理 */
const STREAM_MODE_HEADER = 'X-NavHub-Stream-Mode'

// 代理 B 站视频流：验域名与并发预算，按 Range 转发
async function handleStreamProxy(request: NextRequest, method: 'GET' | 'HEAD') {
  const { searchParams } = new URL(request.url)
  const rawUrl = searchParams.get('url')?.trim()

  if (!rawUrl) {
    return NextResponse.json(
      { error: '缺少视频流地址参数 url' },
      { status: 400 }
    )
  }

  const targetUrl = ensureHttpsUrl(rawUrl) || rawUrl
  if (!isAllowedBilivideoStreamHost(targetUrl) || !isAllowedBiliStreamHostInline(targetUrl)) {
    return NextResponse.json(
      { error: '非法的视频流域名，仅允许 B 站官方 CDN 节点 (*.bilivideo.com / *.hdslb.com)' },
      { status: 403 }
    )
  }

  // 预算：先按调用方限流，再看进程并发；全局兜底预算最后把关。
  // GET 的槽位交给流自身在结束/断开时归还，其余出口统一在 finally 里归还
  // （漏还等于把并发额度永久吃掉）。
  const callerBudgetKey = resolveRateLimitKey(request.headers)
  // 两步获取，不能在 global 拒绝时泄漏 caller 槽（与 bili-parse 的 acquireParseBudget 同口径）：
  // 旧写法 `caller ?? global` 在 caller 成功占槽、global 饱和时提前 return，而该 return 位于
  // 下方 try/finally 之前，finally 的 release 不执行 —— 每遇一次全局饱和就永久吃掉一个 caller
  // 并发槽，累积到 maxConcurrent 后该调用方所有流请求恒被拒，只能重启进程恢复。
  const callerDenial = STREAM_BUDGET.tryAcquire(callerBudgetKey)
  if (callerDenial) return budgetDenied(callerDenial)
  const globalDenial = GLOBAL_STREAM_BUDGET.tryAcquire(GLOBAL_BUDGET_KEY)
  if (globalDenial) {
    // global 拒绝：归还刚占到的 caller 槽再返回，绝不带着泄漏退出。
    STREAM_BUDGET.release()
    return budgetDenied(globalDenial)
  }

  let handedOff = false
  try {
    const fetchHeaders = new Headers(UPSTREAM_HEADERS)
    // 单次 Range 转发封顶：`bytes=0-` 这种「整条流」的请求会被夹到 MAX_RANGE_BYTES
    const clampedRange = clampRangeHeader(request.headers.get('range'), MAX_RANGE_BYTES)
    if (clampedRange) {
      fetchHeaders.set('Range', clampedRange)
    }

    let upstreamRes: Response | null = null

    // 2026-12-05 R68：单次 guardedFetch 代替此前的“每跳先 resolveAndCheck、
    // 再裸 fetch、建连后再复核”三段式——校验的 IP 与实际建连的 IP 是两次
    // 独立解析，中间存在 DNS 重绑定窗口；guardedFetch 在同一跳内完成
    // “解析 → 校验 → 钉扎建连”，重定向（仅 301/302/303/307/308）逐跳复验，
    // 跳出白名单/解析到受保护地址即抛 SsrfBlockedError，按 403 处理。
    try {
      const guarded = await guardedFetchWithHeaderTimeout(targetUrl, {
        timeoutMs: HEADER_TIMEOUT_MS,
        maxBytes: MAX_RANGE_BYTES,
        maxRedirects: 3,
        allowPrivateNetworks: false,
        allowedHosts: BILI_STREAM_ALLOWED_HOSTS,
        allowedPorts: [80, 443],
        headerTimeoutOnly: true,
      }, {
        method,
        headers: fetchHeaders,
      }, HEADER_TIMEOUT_MS)
      upstreamRes = guarded.response
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        return NextResponse.json(
          { error: `目标域名解析到受限网络地址，已拦截（${err.reason}）` },
          { status: 403 }
        )
      }
      throw err
    }

    if (!upstreamRes || (!upstreamRes.ok && upstreamRes.status !== 206)) {
      void upstreamRes?.body?.cancel().catch(() => {
        /* 上游非成功响应将直接转成错误响应，取消响应体失败不影响该降级返回 */
      })
      return NextResponse.json(
        { error: `上游视频流节点返回 HTTP ${upstreamRes?.status || 502}` },
        { status: upstreamRes?.status || 502 }
      )
    }

    const responseHeaders = new Headers()
    const contentType = upstreamRes.headers.get('content-type') || 'video/mp4'
    responseHeaders.set('Content-Type', contentType)
    responseHeaders.set('Accept-Ranges', upstreamRes.headers.get('accept-ranges') || 'bytes')
    // CDN 直链带签名与 deadline，长缓存会把过期地址发给后续播放器
    responseHeaders.set('Cache-Control', 'private, max-age=300')
    responseHeaders.set(STREAM_MODE_HEADER, 'best-effort')

    const contentLength = upstreamRes.headers.get('content-length')
    if (contentLength) {
      responseHeaders.set('Content-Length', contentLength)
    }

    const contentRange = upstreamRes.headers.get('content-range')
    if (contentRange) {
      responseHeaders.set('Content-Range', contentRange)
    }

    if (method === 'HEAD' || !upstreamRes.body) {
      return new NextResponse(null, { status: upstreamRes.status, headers: responseHeaders })
    }

    // 首块在响应头发出之前等待：这一步超时还能如实回 504
    const reader = upstreamRes.body.getReader()
    let first: ReadableStreamReadResult<Uint8Array>
    try {
      first = await readWithIdleTimeout(() => reader.read(), IDLE_TIMEOUT_MS)
    } catch {
      await reader.cancel().catch(() => { /* cancel 失败可忽略：这条路径本来就在放弃流（超限/类型不符），没人在等它完成 */ })
      return NextResponse.json(
        { error: '上游视频流空闲超时，未产生任何数据，请回退直链' },
        { status: 504 }
      )
    }

    handedOff = true
    let released = false
    // 归还流代理的并发槽并停掉看门狗（幂等）
    const release = () => {
      if (released) return
      released = true
      STREAM_BUDGET.release()
      GLOBAL_STREAM_BUDGET.release()
      clearInterval(watchdog)
    }

    /**
     * 空闲看门狗（升级方案 P1-2）。
     *
     * pull 驱动的流只有客户端在读才会触发 readWithIdleTimeout——客户端暂停
     * 播放且不 cancel 时，读定时器永远不挂，上游 socket 与两个并发槽位被一直
     * 占用，直到 32 格并发被慢慢耗尽。看门狗只认「最近一次活动时间」，
     * 超过空闲上限就掐断上游并归还槽位。
     */
    let lastActivity = Date.now()
    const watchdog = setInterval(() => {
      if (Date.now() - lastActivity > IDLE_TIMEOUT_MS) {
        reader.cancel().catch(() => { /* 上游已断时忽略 */ })
        release()
      }
    }, Math.max(1_000, Math.floor(IDLE_TIMEOUT_MS / 3)))

    let pending: ReadableStreamReadResult<Uint8Array> | null = first
    // pull 驱动：客户端读得慢就自然背压，不会把整条流缓存在内存里
    const stream = new ReadableStream<Uint8Array>({
      // 流式拉取上游视频块推给客户端，读超时或失败时释放槽位
      async pull(controller) {
        try {
          const chunk = pending ?? (await readWithIdleTimeout(() => reader.read(), IDLE_TIMEOUT_MS))
          pending = null
          lastActivity = Date.now()
          if (chunk.done) {
            controller.close()
            release()
            return
          }
          if (chunk.value) controller.enqueue(chunk.value)
        } catch (err) {
          await reader.cancel().catch(() => { /* cancel 失败可忽略：这条路径本来就在放弃流（超限/类型不符），没人在等它完成 */ })
          release()
          controller.error(err instanceof Error ? err : new Error('视频流转发失败'))
        }
      },
      // 客户端断开时取消上游读取并释放槽位
      cancel() {
        reader.cancel().catch(() => { /* cancel 失败可忽略：这条路径本来就在放弃流（超限/类型不符），没人在等它完成 */ })
        release()
      },
    })

    return new NextResponse(stream, { status: upstreamRes.status, headers: responseHeaders })
  } catch (err) {
    // D-08/R30：上游异常消息只进日志，客户端拿固定文案 + requestId
    console.error('视频流代理连接失败:', err)
    return apiErrorResponse(502, 'UPSTREAM_UNAVAILABLE', '视频流代理连接失败')
  } finally {
    if (!handedOff) STREAM_BUDGET.release()
    if (!handedOff) GLOBAL_STREAM_BUDGET.release()
  }
}

/**
 * GET /api/videos/bili-stream：代理 B 站视频流（见 handleStreamProxy）。
 */
export async function GET(request: NextRequest) {
  return handleStreamProxy(request, 'GET')
}

/**
 * HEAD /api/videos/bili-stream：代理 B 站视频流（见 handleStreamProxy）。
 */
export async function HEAD(request: NextRequest) {
  return handleStreamProxy(request, 'HEAD')
}
