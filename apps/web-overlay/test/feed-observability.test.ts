/**
 * feed 可观测性守卫（2026-12-26 F1，方案 self30-1226-1157/feed-fix-spec.md）。
 *
 * 病灶：/feed.xml 503 时空 catch 无日志，hubGet 把超时/限流/5xx/404/网络错
 * 全折叠成 null，线上不可分辨；videos feed 无 last-good 且 origin 抛错漏成 500。
 * 本守卫锁：hubGetDetailed 失败原因分类（真行为）+ hubGet 行为等价 +
 * 两 feed 路由降级日志/last-good 接线（源码断言，沿 feed-last-good 先例）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

async function loadHub() {
  vi.resetModules()
  return import('@/lib/server/hub')
}

function jsonResponse(status: number, body: string): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: null,
    arrayBuffer: async () => new TextEncoder().encode(body).buffer,
  } as unknown as Response
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('hubGetDetailed 失败原因分类', () => {
  it.each([
    [429, 'rate_limited'],
    [503, 'upstream_5xx'],
    [404, 'not_found'],
    [302, 'http_other'],
    [403, 'http_other'],
  ])('HTTP %i → %s 且保留 status，hubGet 仍为 null', async (status, reason) => {
    vi.stubGlobal('fetch', async () => jsonResponse(status, '{}'))
    const { hubGet, hubGetDetailed } = await loadHub()
    await expect(hubGetDetailed('/api/rank/new?limit=50')).resolves.toMatchObject({
      ok: false,
      reason,
      status,
    })
    await expect(hubGet('/api/rank/new?limit=50')).resolves.toBeNull()
  })

  it('fetch 抛 TimeoutError → timeout', async () => {
    vi.stubGlobal('fetch', async () => {
      const err = new Error('timed out')
      err.name = 'TimeoutError'
      throw err
    })
    const { hubGetDetailed } = await loadHub()
    await expect(hubGetDetailed('/api/rank/new')).resolves.toMatchObject({
      ok: false,
      reason: 'timeout',
    })
  })

  it('fetch 抛 TypeError(cause ECONNRESET) → network，detail 不带 URL', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } })
    })
    const { hubGetDetailed } = await loadHub()
    const result = await hubGetDetailed('/api/rank/new')
    expect(result).toMatchObject({ ok: false, reason: 'network' })
    if (!result.ok) {
      expect(result.detail).toContain('ECONNRESET')
      expect(result.detail).not.toContain('/api/rank/new')
    }
  })

  it('200 + 非法 JSON → invalid_json', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse(200, 'not-json{'))
    const { hubGetDetailed } = await loadHub()
    await expect(hubGetDetailed('/api/rank/new')).resolves.toMatchObject({
      ok: false,
      reason: 'invalid_json',
    })
  })

  it('200 + 超限 body → body_too_large', async () => {
    vi.stubGlobal('fetch', async () => {
      const err = new Error('too large')
      err.name = 'UpstreamBodyTooLargeError'
      return {
        ok: true,
        status: 200,
        body: null,
        headers: new Headers({ 'content-length': String(64 * 1024 * 1024) }),
        arrayBuffer: async () => {
          throw err
        },
      } as unknown as Response
    })
    const { hubGetDetailed } = await loadHub()
    await expect(hubGetDetailed('/api/rank/new')).resolves.toMatchObject({
      ok: false,
      reason: 'body_too_large',
    })
  })

  it('200 正常 → ok+data，hubGet 返回同值', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse(200, JSON.stringify({ hits: [1] })))
    const { hubGet, hubGetDetailed } = await loadHub()
    await expect(hubGetDetailed('/api/rank/new')).resolves.toEqual({ ok: true, data: { hits: [1] } })
    await expect(hubGet('/api/rank/new')).resolves.toEqual({ hits: [1] })
  })

  it('缓存读 race 超时 → timeout（与底层失败可分辨）', async () => {
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    const { hubGetDetailed } = await loadHub()
    await expect(hubGetDetailed('/api/categories', 3600, 30)).resolves.toMatchObject({
      ok: false,
      reason: 'timeout',
    })
  })

  it('并发同键 hubGet+hubGetDetailed 单飞只发一次 fetch', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      await new Promise((r) => setTimeout(r, 20))
      return jsonResponse(200, JSON.stringify({ ok: 1 }))
    })
    const { hubGet, hubGetDetailed } = await loadHub()
    const [a, b] = await Promise.all([
      hubGet('/api/rank/new?limit=50'),
      hubGetDetailed('/api/rank/new?limit=50'),
    ])
    expect(calls).toBe(1)
    expect(a).toEqual({ ok: 1 })
    expect(b).toEqual({ ok: true, data: { ok: 1 } })
  })
})

describe('feed 路由降级日志接线', () => {
  const feed = overlayFile('src/app/feed.xml/route.ts')
  const videos = overlayFile('src/app/videos/feed.xml/route.ts')

  it('顶层 feed 用 hubGetDetailed 且降级打 [feed] 结构化日志', () => {
    expect(feed).toContain('hubGetDetailed')
    expect(feed).toContain('logFeedDegraded')
    expect(feed).toContain("'empty_result'")
    expect(feed).toContain("'origin_unavailable'")
    expect(feed).toContain("'origin_invalid'")
    expect(feed).toContain('snapshot_age_ms')
    // 响应形态不变
    expect(feed).toContain('feed origin unavailable')
    expect(feed).toContain('feed temporarily unavailable')
  })

  it('videos feed 有 last-good、origin 在 try 内、降级打日志', () => {
    expect(videos).toContain('videoFeedLastGood.set(siteUrl, feed)')
    expect(videos).toContain('videoFeedLastGood.get(siteUrl)')
    expect(videos).toContain('logFeedDegraded')
    expect(videos).toContain("'empty_catalog'")
    const tryAt = videos.indexOf('try {')
    const originAt = videos.indexOf('configuredSiteOrigin()')
    expect(tryAt).toBeGreaterThanOrEqual(0)
    expect(originAt).toBeGreaterThan(tryAt)
    expect(videos).toContain('video catalog temporarily unavailable')
    expect(videos).toContain('feed origin unavailable')
  })

  it('日志助手输出单行 JSON 且不带 token/headers', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { logFeedDegraded } = await import('../src/lib/seo/feed-log')
    logFeedDegraded({
      route: '/feed.xml',
      reason: 'rate_limited',
      status: 429,
      served: 'last_good',
      snapshot_age_ms: 1234,
      origin: 'https://www.58q8.com',
    })
    expect(spy).toHaveBeenCalledTimes(1)
    const line = String(spy.mock.calls[0]?.[0])
    expect(line.startsWith('[feed] ')).toBe(true)
    const parsed = JSON.parse(line.slice('[feed] '.length))
    expect(parsed).toMatchObject({
      event: 'feed_degraded',
      route: '/feed.xml',
      reason: 'rate_limited',
      status: 429,
      served: 'last_good',
      snapshot_age_ms: 1234,
    })
    expect(line).not.toMatch(/token|authorization|cookie/i)
  })

  it('请求头兜底 origin 的 feed 不进共享缓存，配置 origin 保持原长缓存', async () => {
    const { feedCacheControl } = await import('../src/lib/seo/feed-log')
    // Host 可伪造：兜底成功与 last-good 两响应都不得 public/s-maxage
    expect(feedCacheControl(true)).toBe('private, no-store')
    expect(feedCacheControl(true, true)).toBe('private, no-store')
    // 配置 origin 行为不变
    expect(feedCacheControl(false)).toBe('public, s-maxage=3600, stale-while-revalidate=86400')
    expect(feedCacheControl(false, true)).toBe(
      'public, s-maxage=300, stale-while-revalidate=86400',
    )
    // route 两处响应都走分档助手，不再裸写 public 长缓存
    expect(feed).toContain('feedCacheControl(originFromHeader, true)')
    expect(feed).toContain('feedCacheControl(originFromHeader)')
    expect(feed).not.toContain("'cache-control': 'public, s-maxage=")
  })
})
