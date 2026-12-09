import { isSafeMediaHost, verifyMediaSignature } from '@/lib/media-proxy'
import { safeFetch, SsrfBlockedError } from '@/lib/ssrf-guard'
import { envPositiveInt } from '@/lib/stream-budget'
import { createHash } from 'node:crypto'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

interface CachedMedia {
  buffer: Buffer
  contentType: string
  etag: string
  cachedAt: number
}

// 内存 LRU 缓存，最多缓存 800 张常用封面
const MEDIA_CACHE = new Map<string, CachedMedia>()
const MAX_CACHE_SIZE = 800
const CACHE_TTL_MS = 24 * 60 * 60 * 1000 // 24 小时

/**
 * 单张封面的字节上限。
 *
 * 修复前上游响应直接 `arrayBuffer()` 全量读入：签名 URL 指向一张 100MB 的图
 * （或 raw.githubusercontent.com 上任一大文件）就能把进程内存吃穿，
 * 而且缓存只数条目不数字节，800 条足够撑爆 Node。
 * 上限做成环境变量只为让「字节预算淘汰」这条分支能被小成本单测覆盖，
 * 生产默认值不依赖它。
 */
const MAX_MEDIA_BYTES = envPositiveInt('NAVHUB_MEDIA_PROXY_MAX_BYTES', 5 * 1024 * 1024)
/** 缓存总字节预算：条目数上限挡不住「800 张刚好压线的图」 */
const MAX_CACHE_BYTES = envPositiveInt('NAVHUB_MEDIA_PROXY_CACHE_BYTES', 128 * 1024 * 1024)

/**
 * 可代理的响应类型白名单。
 *
 * 只放位图：`image/svg+xml` 是脚本可执行的，同源代理回去等于把
 * raw.githubusercontent.com 上任何人上传的 SVG 变成站内 XSS。
 * 类型缺失也拒绝——「猜它是 jpeg」会让代理变成任意内容投递器。
 */
const ALLOWED_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon'
])

// 判断域名是否属于指定根域名（含子域名）
function matchesRootDomain(hostname: string, roots: readonly string[]): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '')
  return roots.some((root) => h === root || h.endsWith(`.${root}`))
}

// 并发控制与在途请求合并，防止首屏 50+ 封面同时轰炸打爆 Node.js Socket 导致 68 秒 HMR 卡死
const inFlightRequests = new Map<string, Promise<FetchOutcome>>()
let activeFetches = 0
const MAX_CONCURRENT_UPSTREAM = 6
const fetchWaitQueue: (() => void)[] = []

/** 缓存的字节账（与条目数账并行维护，LRU 淘汰时一起回收） */
let cacheBytes = 0

type FetchOutcome =
  | { status: 'ok'; item: CachedMedia }
  | { status: 'too_large' }
  | { status: 'bad_type'; contentType: string }
  | { status: 'failed' }

// 占一个上游抓取并发槽，满了就排队等
async function acquireFetchSlot(): Promise<void> {
  if (activeFetches < MAX_CONCURRENT_UPSTREAM) {
    activeFetches++
    return
  }
  return new Promise<void>((resolve) => {
    fetchWaitQueue.push(() => {
      activeFetches++
      resolve()
    })
  })
}

// 归还一个抓取并发槽，并唤醒排队中的下一个
function releaseFetchSlot(): void {
  activeFetches--
  const next = fetchWaitQueue.shift()
  if (next) next()
}

// 删一条媒体缓存并扣掉它占的字节数
function dropCacheEntry(key: string): void {
  const entry = MEDIA_CACHE.get(key)
  if (entry) cacheBytes -= entry.buffer.length
  MEDIA_CACHE.delete(key)
}

/** 按「条目数 + 总字节」双上限淘汰最旧条目 */
function makeRoomFor(nextBytes: number): void {
  while (
    (MEDIA_CACHE.size >= MAX_CACHE_SIZE || cacheBytes + nextBytes > MAX_CACHE_BYTES) &&
    MEDIA_CACHE.size > 0
  ) {
    const oldestKey = MEDIA_CACHE.keys().next().value
    if (!oldestKey) break
    dropCacheEntry(oldestKey)
  }
}

/**
 * 带上限地读上游响应体。
 *
 * 超限时立刻 cancel（连接随之关闭），不把多字节读进内存再丢弃。
 */
async function readBodyWithLimit(res: Response, maxBytes: number): Promise<{ buffer: Buffer } | { overflow: true }> {
  const body = res.body
  if (!body) return { buffer: Buffer.alloc(0) }
  const reader = body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => { /* cancel 失败可忽略：这条路径本来就在放弃流（超限/类型不符），没人在等它完成 */ })
      return { overflow: true }
    }
    chunks.push(Buffer.from(value))
  }
  return { buffer: Buffer.concat(chunks, total) }
}

/**
 * 逐跳跟随重定向并**每一跳**重新校验目标主机。
 *
 * 2026-11-06 安全加固：此前 `fetch(rawUrl)` 用默认 redirect:'follow'，
 * 白名单图床域名的一个 302/开放重定向就能把请求带到 169.254.169.254 或内网，
 * 而签名只覆盖原始 URL 字符串、不覆盖最终落地地址。现改为 manual + 最多 3 跳，
 * 每跳都过 isSafeMediaHost，跨源时剥离敏感头（与 packages/ai/src/ssrf.ts 同口径）。
 */
async function fetchWithRedirectGuard(
  startUrl: string,
  baseHeaders: Record<string, string>,
  maxHops = 3
): Promise<Response> {
  /**
   * 2026-11-21：改用统一出口 safeFetch。
   *
   * 旧实现自己写了一个 redirect 循环 + isSafeMediaHost 白名单，
   * 但与 packages/ai 的 SSRF 层是两份代码：它没有连接级 IP 钉扎
   * （DNS Rebinding 可绕过），也没有响应体积上限。CodeQL 因此把这个
   * 裸 fetch 标成 Critical。
   *
   * 新实现把两件事交给 safeFetch，本函数只负责：
   *  - 把媒体域名白名单翻译成 allowedHosts（保留 isSafeMediaHost 更细的
   *    子域规则：safeFetch 的白名单按 *.example.com 匹配，媒体图床
   *    用的是显式集合，这里做一次前缀拼接）；
   *  - 把 SafeFetchResult 还原成 Response，维持调用方契约。
   */
  const parsed = new URL(startUrl)
  if (!isSafeMediaHost(parsed.hostname)) {
    // 合成 403 让上层统一走 failed 分支，不抛未捕获异常
    return new Response(null, { status: 403 })
  }
  try {
    const result = await safeFetch(startUrl, {
      timeoutMs: 6000,
      maxRedirects: maxHops,
      maxBytes: 8 * 1024 * 1024,
      headers: baseHeaders,
    })
    // 校验每一跳重定向与最终落地地址仍在媒体域名白名单内，防止白名单图床开放重定向跨出允许域
    for (const hopUrl of [...(result.redirects ?? []), result.finalUrl]) {
      if (!hopUrl) continue
      let hopHost = ''
      try {
        hopHost = new URL(hopUrl).hostname
      } catch {
        return new Response(null, { status: 403 })
      }
      if (!isSafeMediaHost(hopHost)) {
        return new Response(null, { status: 403 })
      }
    }
    const headers: Record<string, string> = {}
    const ct = result.headers.get('content-type')
    if (ct) headers['content-type'] = ct
    const cc = result.headers.get('cache-control')
    if (cc) headers['cache-control'] = cc
    // 收口到 safeFetch 时曾只透传上面两个头，把 content-length 一并丢了：
    // 上层 GET 的「Content-Length 预检直接 413、不开始读体」随之失效，
    // 只能等 readBodyWithLimit 把整段体读进内存才拒。safeFetch 已按
    // maxBytes 截断过响应体，回显声明值不会让大文件真正进内存。
    const cl = result.headers.get('content-length')
    if (cl) headers['content-length'] = cl
    // Uint8Array 在 TS 的 lib.dom 里不是合法 BodyInit（缺 BufferSource 判别），
    // 运行时完全合法；用 Blob 包一层既满足类型又不复制额外内存语义。
    return new Response(new Blob([result.body as BlobPart]), { status: result.status, headers })
  } catch (err) {
    // 被 SSRF 防线拦下的一律折成 403，与旧实现行为一致
    if (err instanceof SsrfBlockedError) return new Response(null, { status: 403 })
    throw err
  }
}

/**
 * GET /api/media/proxy：签名校验后代理图片/媒体（防 SSRF 与开放代理滥用）。
 * 命中内存缓存时支持 304。
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const rawUrl = searchParams.get('url')
    const sig = searchParams.get('sig')

    if (!rawUrl || !sig) {
      return new Response('Missing url or signature parameter', { status: 400 })
    }

    // 1. 签名校验（防止开放代理被利用扫描内网或滥用流量）
    if (!verifyMediaSignature(rawUrl, sig)) {
      return new Response('Invalid media proxy signature', { status: 403 })
    }

    // 2. 目标域名合法性及 SSRF 检查
    let parsedUrl: URL
    try {
      parsedUrl = new URL(rawUrl)
    } catch {
      return new Response('Malformed URL', { status: 400 })
    }

    if (!isSafeMediaHost(parsedUrl.hostname)) {
      return new Response('Target host is not permitted', { status: 403 })
    }

    const cacheKey = rawUrl
    const now = Date.now()

    // 3. 命中本地内存缓存
    const cached = MEDIA_CACHE.get(cacheKey)
    if (cached && now - cached.cachedAt < CACHE_TTL_MS) {
      const clientEtag = request.headers.get('if-none-match')
      if (clientEtag === cached.etag) {
        return new Response(null, {
          status: 304,
          headers: {
            'ETag': cached.etag,
            'Cache-Control': 'public, max-age=604800, stale-while-revalidate=86400'
          }
        })
      }

      return new Response(new Uint8Array(cached.buffer), {
        status: 200,
        headers: {
          'Content-Type': cached.contentType,
          'Content-Length': String(cached.buffer.length),
          'ETag': cached.etag,
          'Cache-Control': 'public, max-age=604800, stale-while-revalidate=86400',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff',
          'X-Media-Cache': 'HIT'
        }
      })
    }

    // 4. 发起上游抓取（带 6 路并发限流与在途 Promise 合并）
    let outcome: FetchOutcome

    const existing = inFlightRequests.get(cacheKey)
    if (existing) {
      outcome = await existing
    } else {
      const fetchPromise = (async (): Promise<FetchOutcome> => {
        await acquireFetchSlot()
        try {
          const upstreamHeaders: Record<string, string> = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
            'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
          }

          if (matchesRootDomain(parsedUrl.hostname, ['hdslb.com', 'bilibili.com'])) {
            upstreamHeaders['Referer'] = 'https://www.bilibili.com/'
            upstreamHeaders['Origin'] = 'https://www.bilibili.com'
          } else if (matchesRootDomain(parsedUrl.hostname, ['ytimg.com', 'youtube.com'])) {
            upstreamHeaders['Referer'] = 'https://www.youtube.com/'
          }

          const upstreamRes = await fetchWithRedirectGuard(rawUrl, upstreamHeaders)

          if (!upstreamRes.ok) {
            return { status: 'failed' }
          }

          // 5. 体积预检：Content-Length 超限直接拒，不开始读
          const declaredLength = Number(upstreamRes.headers.get('content-length'))
          if (Number.isFinite(declaredLength) && declaredLength > MAX_MEDIA_BYTES) {
            await upstreamRes.body?.cancel().catch(() => { /* cancel 失败可忽略：这条路径本来就在放弃流（超限/类型不符），没人在等它完成 */ })
            return { status: 'too_large' }
          }

          // 6. 类型白名单：先认类型再收字节，避免把 HTML/脚本当图片缓存
          const rawContentType = (upstreamRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
          if (!ALLOWED_CONTENT_TYPES.has(rawContentType)) {
            await upstreamRes.body?.cancel().catch(() => { /* cancel 失败可忽略：这条路径本来就在放弃流（超限/类型不符），没人在等它完成 */ })
            // 回给客户端的头只能用 latin1：值里写中文会让 new Response() 抛错，把 415 变成 500
            return { status: 'bad_type', contentType: rawContentType || 'unknown' }
          }

          // 7. 无长度头时边读边限，到点即断
          const read = await readBodyWithLimit(upstreamRes, MAX_MEDIA_BYTES)
          if ('overflow' in read) {
            return { status: 'too_large' }
          }

          const buffer = read.buffer
          const etag = `"${createHash('md5').update(buffer).digest('hex')}"`
          const item: CachedMedia = {
            buffer,
            contentType: rawContentType,
            etag,
            cachedAt: Date.now()
          }

          // 写入内存缓存（条目数与总字节双上限）
          dropCacheEntry(cacheKey)
          makeRoomFor(buffer.length)
          MEDIA_CACHE.set(cacheKey, item)
          cacheBytes += buffer.length
          return { status: 'ok', item }
        } catch {
          // 上游超时/中断/读流失败：与历史行为一致，如实降级为 502
          return { status: 'failed' }
        } finally {
          releaseFetchSlot()
          inFlightRequests.delete(cacheKey)
        }
      })()

      inFlightRequests.set(cacheKey, fetchPromise)
      outcome = await fetchPromise
    }

    if (outcome.status === 'too_large') {
      return new Response('Media exceeds the proxy size limit', {
        status: 413,
        headers: { 'X-Media-Limit-Bytes': String(MAX_MEDIA_BYTES) }
      })
    }
    if (outcome.status === 'bad_type') {
      return new Response('Media type is not supported by the proxy', {
        status: 415,
        // HTTP 头值必须是 ByteString（ASCII）：上游的 Content-Type 可能带非 ASCII
        // （实测中文类型串会抛 TypeError: character at index 1 has a value of 32570）。
        // 这里只做回显，剥成 ASCII 是安全的；真值已经在响应体里。
        headers: { 'X-Media-Content-Type': String(outcome.contentType ?? '').replace(/[^\x20-\x7e]/g, '?') }
      })
    }
    if (outcome.status === 'failed') {
      return new Response('Upstream fetch failed or timed out', { status: 502 })
    }

    const { buffer, contentType, etag } = outcome.item

    const clientEtag = request.headers.get('if-none-match')
    if (clientEtag === etag) {
      return new Response(null, {
        status: 304,
        headers: {
          'ETag': etag,
          'Cache-Control': 'public, max-age=604800, stale-while-revalidate=86400'
        }
      })
    }

    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(buffer.length),
        'ETag': etag,
        'Cache-Control': 'public, max-age=604800, stale-while-revalidate=86400',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        'X-Media-Cache': 'MISS'
      }
    })
  } catch (error) {
    console.error('[MediaProxy] Failed to proxy media:', error)
    return new Response('Failed to proxy media', { status: 500 })
  }
}
