/**
 * 客户端实时站点连通性与测速探针 (Client-side Real-time Site Reachability & Latency Prober)
 *
 * 解决单通道 fetch(no-cors) 的三大误判根因（2026-12-14 深度升级）：
 *   1. 全站 CSP `connect-src 'self'` 或隐私插件会瞬间拦掉跨源 fetch()；
 *   2. 现代大站（Coze、GitHub、字节、Cloudflare 等）的 `Cross-Origin-Resource-Policy` / Chrome ORB
 *      会在服务端已返回 HTTP 200 的情况下仍让 opaque fetch() 抛 TypeError；
 *   3. 许多 SPA 站点（如 coze.cn）的 `/favicon.ico` 返回 200 text/html 导致 img.onerror，
 *      但浏览器 PerformanceResourceTiming 仍会记录真实的 responseEnd 与 RTT。
 *
 * 策略升级（2026-12-14）：
 *   - 浏览器环境优先走通道 A：`<img>` 探测 `origin/favicon.ico`（走 `img-src https:`，
 *     天然放行且不触发 `connect-src 'self'` 的 CSP 报错与 `/api/csp-report` 噪音）；
 *     onload 直接判可达；onerror 时结合 `PerformanceObserver` + `PerformanceResourceTiming`
 *     识破 SPA 站点（如 coze.com）返回 HTTP 200 text/html 的假失败，同时规避 250 条缓冲区满问题；
 *   - 仅当非浏览器环境（Node 单测）、同源目标或通道 A 非超时失败时，才回退通道 B `fetch(no-cors)`；
 *   - 仅在 `<img>` 通道本身遭浏览器策略/插件瞬时拦截（`<25ms`）时诚实返回 `quality: 'restricted'`
 *     （🛡️ 跨域策略限制测速），绝不把真实 DNS/TCP 错误掩盖掉，也不再误报「网络不可达」。
 */

export interface PingResult {
  reachable: boolean
  latencyMs?: number
  quality: 'fast' | 'normal' | 'slow' | 'restricted' | 'unreachable'
  label: string
  testedAt: number
  error?: string
}

type ChannelOutcome =
  | { ok: true; latencyMs: number }
  | { ok: false; kind: 'timeout' | 'policy-blocked' | 'network-error'; elapsed: number }

function buildReachableResult(latencyMs: number, testedAt: number): PingResult {
  const ms = Math.max(1, Math.round(latencyMs))
  let quality: PingResult['quality'] = 'normal'
  let label = `${ms}ms 正常`

  if (ms < 180) {
    quality = 'fast'
    label = `⚡ ${ms}ms 极速`
  } else if (ms > 600) {
    quality = 'slow'
    label = `⏱️ ${ms}ms 较慢`
  }

  return {
    reachable: true,
    latencyMs: ms,
    quality,
    label,
    testedAt,
  }
}

/** 通道 A：通过 <img> 探测目标源 favicon（走 img-src https:，并结合 PerformanceResourceTiming 识破 SPA 200 HTML 假失败） */
function probeViaImage(targetUrl: string, timeoutMs: number, externalSignal?: AbortSignal): Promise<ChannelOutcome> {
  return new Promise((resolve) => {
    let probeUrl: string
    try {
      const u = new URL(targetUrl)
      probeUrl = `${u.origin}/favicon.ico?_nhp=${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    } catch {
      resolve({ ok: false, kind: 'network-error', elapsed: 0 })
      return
    }

    const startTime = performance.now()
    const img = new Image()
    let settled = false
    let observedTiming: PerformanceResourceTiming | null = null
    let observer: PerformanceObserver | null = null

    // 使用 PerformanceObserver 实时捕获本次探针条目，防止 SPA 导航后 250 条默认缓冲区已满导致 getEntriesByName 为空
    if (typeof PerformanceObserver !== 'undefined') {
      try {
        observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (entry.name === probeUrl) {
              observedTiming = entry as PerformanceResourceTiming
            }
          }
        })
        observer.observe({ type: 'resource', buffered: false })
      } catch {
        observer = null
      }
    }

    const finish = (outcome: ChannelOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        observer?.disconnect()
      } catch {
        // ignore
      }
      observer = null
      img.onload = null
      img.onerror = null
      try {
        img.src = ''
      } catch {
        // ignore
      }
      externalSignal?.removeEventListener('abort', onExternalAbort)
      resolve(outcome)
    }

    const timer = setTimeout(() => {
      finish({ ok: false, kind: 'timeout', elapsed: timeoutMs })
    }, timeoutMs)
    const onExternalAbort = () => {
      finish({ ok: false, kind: 'timeout', elapsed: Math.max(0, Math.round(performance.now() - startTime)) })
    }
    if (externalSignal) {
      if (externalSignal.aborted) onExternalAbort()
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }

    img.onload = () => {
      const elapsed = Math.max(1, Math.round(performance.now() - startTime))
      finish({ ok: true, latencyMs: elapsed })
    }

    img.onerror = () => {
      const elapsed = Math.max(1, Math.round(performance.now() - startTime))
      // 关键：当目标站（如 Coze 等 SPA）返回 HTTP 200 HTML 或 404/403 时，
      // 浏览器已完成 DNS+TCP+TLS+HTTP 往返，ResourceTiming 会记录 responseEnd > 0。
      try {
        let latest = observedTiming
        if (
          !latest &&
          typeof performance !== 'undefined' &&
          typeof performance.getEntriesByName === 'function'
        ) {
          const entries = performance.getEntriesByName(probeUrl) as PerformanceResourceTiming[]
          latest = entries[entries.length - 1] ?? null
        }
        if (latest && latest.responseEnd > 0 && latest.duration >= 6) {
          finish({ ok: true, latencyMs: Math.max(1, Math.round(latest.duration || elapsed)) })
          return
        }
      } catch {
        // ignore performance API restrictions
      }
      if (elapsed < 25) {
        finish({ ok: false, kind: 'policy-blocked', elapsed })
      } else {
        finish({ ok: false, kind: 'network-error', elapsed })
      }
    }

    img.referrerPolicy = 'no-referrer'
    img.src = probeUrl
  })
}

/** 通道 B：通过 fetch(no-cors) 探测（兼容无 CORP/CSP 限制的站点与 Node 测试环境） */
async function probeViaFetch(targetUrl: string, timeoutMs: number, externalSignal?: AbortSignal): Promise<ChannelOutcome> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const startTime = performance.now()
  // 外部取消（组件卸载/切站）与内部超时合并：任一路触发都停探针
  const signal =
    externalSignal && typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([controller.signal, externalSignal])
      : controller.signal

  try {
    await fetch(targetUrl, {
      method: 'GET',
      mode: 'no-cors',
      cache: 'no-store',
      credentials: 'omit',
      signal,
    })
    clearTimeout(timer)
    return { ok: true, latencyMs: Math.max(1, Math.round(performance.now() - startTime)) }
  } catch (err: unknown) {
    clearTimeout(timer)
    const elapsed = Math.max(0, Math.round(performance.now() - startTime))
    const errName = err instanceof Error ? err.name : undefined
    const errMsg = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
    const isTimeout = errName === 'AbortError' || errMsg.includes('aborted')
    if (isTimeout) {
      return { ok: false, kind: 'timeout', elapsed: timeoutMs }
    }
    // 浏览器环境里 <35ms 瞬时抛 TypeError 通常是 CSP connect-src 'self' 或隐私插件拦截，并非真正断网
    if (typeof window !== 'undefined' && elapsed < 35) {
      return { ok: false, kind: 'policy-blocked', elapsed }
    }
    return { ok: false, kind: 'network-error', elapsed }
  }
}

/**
 * 测速与连通性探针
 */
export async function probeSiteLatency(
  targetUrl: string,
  timeoutMs = 4500,
  externalSignal?: AbortSignal,
): Promise<PingResult> {
  const testedAt = Date.now()

  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return {
      reachable: false,
      quality: 'unreachable',
      label: '非法网址',
      testedAt,
      error: 'URL 格式错误',
    }
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      reachable: false,
      quality: 'unreachable',
      label: '⚠️ 本机已离线',
      testedAt,
      error: '当前浏览器处于离线状态，请检查本机网络连接',
    }
  }

  const hasBrowserImage = typeof window !== 'undefined' && typeof Image !== 'undefined'

  const isSameOrigin = (() => {
    try {
      return typeof window !== 'undefined' && Boolean(window.location?.origin) && new URL(targetUrl).origin === window.location.origin
    } catch {
      return false
    }
  })()

  // 非浏览器环境（如 Vitest Node 单测）或同源请求：直接走 fetch 通道，保持确定性行为
  if (!hasBrowserImage || isSameOrigin) {
    const fetchRes = await probeViaFetch(targetUrl, timeoutMs, externalSignal)
    if (fetchRes.ok) return buildReachableResult(fetchRes.latencyMs, testedAt)
    const isTimeout = fetchRes.kind === 'timeout'
    return {
      reachable: false,
      quality: 'unreachable',
      label: isTimeout ? '⚠️ 连接超时' : '⚠️ 网络不可达',
      testedAt,
      error: isTimeout ? `超过 ${timeoutMs}ms 未响应` : 'DNS 无法解析或连接被拒绝',
    }
  }

  // 浏览器跨源环境：优先走 <img> 通道（img-src https: 允许且不触发 connect-src 'self' CSP 报错）
  const imgRes = await probeViaImage(targetUrl, timeoutMs, externalSignal)
  if (imgRes.ok) {
    return buildReachableResult(imgRes.latencyMs, testedAt)
  }

  // <img> 明确超时 → 真实连接超时（如海外受限或目标站无响应），无需再发起 fetch
  if (imgRes.kind === 'timeout') {
    return {
      reachable: false,
      quality: 'unreachable',
      label: '⚠️ 连接超时',
      testedAt,
      error: `超过 ${timeoutMs}ms 未响应，可能需海外网络或目标站暂不可用`,
    }
  }

  // <img> 快速失败时，兜底尝试一次 fetch(no-cors)（兼容未收紧 connect-src 的自托管环境）
  const remainingMs = Math.max(800, timeoutMs - imgRes.elapsed)
  const fetchRes = await probeViaFetch(targetUrl, remainingMs, externalSignal)
  if (fetchRes.ok) {
    return buildReachableResult(fetchRes.latencyMs, testedAt)
  }

  if (fetchRes.kind === 'timeout') {
    return {
      reachable: false,
      quality: 'unreachable',
      label: '⚠️ 连接超时',
      testedAt,
      error: `超过 ${timeoutMs}ms 未响应，可能需海外网络或目标站暂不可用`,
    }
  }

  // 仅当 <img> 通道本身被浏览器策略/隐私插件瞬时拦截（<25ms）时，才归类为策略限制测速；
  // 避免把 img 真实网络失败（DNS/TCP RST）因全站 CSP 拦截 fetch 而误判为 restricted。
  if (imgRes.kind === 'policy-blocked') {
    return {
      reachable: false,
      quality: 'restricted',
      label: '🛡️ 跨域策略限制测速',
      testedAt,
      error: '目标站开启了跨域防探测策略或浏览器拦截了探针，不代表打不开，可直接点击访问',
    }
  }

  return {
    reachable: false,
    quality: 'unreachable',
    label: '⚠️ 网络不可达',
    testedAt,
    error: 'DNS 无法解析或连接被拒绝',
  }
}
