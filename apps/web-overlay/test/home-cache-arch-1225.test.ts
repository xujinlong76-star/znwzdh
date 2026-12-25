import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import {
  classifyHomeCacheRequest,
  getHomeCacheStatsForTests,
  HOME_CACHE_FAIL_COOLDOWN_MS,
  HOME_CACHE_FILL_TIMEOUT_MS,
  HOME_CACHE_MAX_BYTES,
  HOME_CACHE_STALE_IF_ERROR_MS,
  resetHomeAnonymousCacheForTests,
  tryServeHomeFromAnonymousCache,
} from '../src/lib/home-anonymous-cache'
import proxy from '../src/proxy'

const BASE = 'http://127.0.0.1:3000'
const TN = 'TEMPLATE_ARCH31_NONCE_1234567890AB'
const sampleHtml = (nonce: string, marker = 'PUBLIC-V1') =>
  `<!DOCTYPE html><html><head><meta name="csp-nonce" content="${nonce}"></head><body><main>${marker}</main><script nonce="${nonce}">self.__next_f.push([1,"ok"])</script></body></html>`

function makeReq(path = '/', init?: { method?: string; headers?: Record<string, string> }) {
  return new NextRequest(new URL(path, BASE), {
    method: init?.method ?? 'GET',
    headers: init?.headers,
  })
}

function nonceFromCsp(csp: string | null): string {
  const m = csp?.match(/'nonce-([^']+)'/)
  if (!m) throw new Error('missing nonce in CSP: ' + String(csp))
  return m[1]
}

beforeEach(() => {
  resetHomeAnonymousCacheForTests()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('单31 首页缓存架构根治：防冷启截杀、STALE-ERROR 抗雪崩、重试冷却、反代零串', () => {
  it('超时窗口 ≥10s（覆盖生产 4–9s 冷渲染），且定义有界 stale-if-error 与失败冷却', () => {
    expect(HOME_CACHE_FILL_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000)
    expect(HOME_CACHE_STALE_IF_ERROR_MS).toBeGreaterThanOrEqual(5 * 60_000)
    expect(HOME_CACHE_FAIL_COOLDOWN_MS).toBeGreaterThanOrEqual(2_000)
  })

  it('过期后回源失败/超时：100 并发匿名请求命中 STALE-ERROR（<5s、唯一 nonce、仅 1 次失败探测防雪崩）', async () => {
    let calls = 0
    const okFill = async () => {
      calls++
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        html: sampleHtml(TN, 'LAST-KNOWN-GOOD'),
        templateNonce: TN,
      }
    }
    const r0 = await tryServeHomeFromAnonymousCache(makeReq('/'), okFill, { now: 1_000 })
    expect(r0?.headers.get('x-home-cache')).toBe('MISS')
    expect(calls).toBe(1)

    // 超过 ttl(60s) + swr(300s) 但处于 staleIfError(30m) 内，模拟回源故障
    let failCalls = 0
    const failFill = async () => {
      failCalls++
      throw new Error('origin timeout')
    }
    const t0 = Date.now()
    const storm = await Promise.all(
      Array.from({ length: 100 }, () =>
        tryServeHomeFromAnonymousCache(makeReq('/'), failFill, { now: 1_000 + 400_000 }),
      ),
    )
    const elapsedMs = Date.now() - t0
    expect(elapsedMs).toBeLessThan(5_000)
    expect(failCalls).toBe(1)
    const nonces = new Set<string>()
    for (const r of storm) {
      expect(r?.headers.get('x-home-cache')).toBe('STALE-ERROR')
      expect(r?.headers.get('cache-control')).toBe('private, no-cache, must-revalidate')
      nonces.add(nonceFromCsp(r!.headers.get('content-security-policy')))
      expect(await r!.text()).toContain('LAST-KNOWN-GOOD')
    }
    expect(nonces.size).toBe(100)
    expect(nonces.has(TN)).toBe(false)
  })

  it('SWR 窗口回源失败后进入冷却：50 次连续请求只触发 1 次回源，冷却结束后恢复刷新', async () => {
    await tryServeHomeFromAnonymousCache(
      makeReq('/'),
      async () => ({
        status: 200,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        html: sampleHtml(TN, 'V1'),
        templateNonce: TN,
      }),
      { now: 1_000 },
    )
    let failCalls = 0
    const failFill = async () => {
      failCalls++
      return null
    }
    // SWR window
    for (let i = 0; i < 50; i++) {
      const r = await tryServeHomeFromAnonymousCache(makeReq('/'), failFill, { now: 1_000 + 70_000 + i * 50 })
      expect(r?.headers.get('x-home-cache')).toBe('STALE')
    }
    await new Promise((r) => setTimeout(r, 20))
    expect(failCalls).toBe(1)

    // 冷却期结束后再次刷新应成功升至 V2
    await tryServeHomeFromAnonymousCache(
      makeReq('/'),
      async () => ({
        status: 200,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        html: sampleHtml('TEMPLATE_ARCH31_V2_1234567890AB', 'V2'),
        templateNonce: 'TEMPLATE_ARCH31_V2_1234567890AB',
      }),
      { now: 1_000 + 70_000 + HOME_CACHE_FAIL_COOLDOWN_MS + 1_000 },
    )
    await new Promise((r) => setTimeout(r, 20))
    const hit = await tryServeHomeFromAnonymousCache(
      makeReq('/'),
      failFill,
      { now: 1_000 + 70_000 + HOME_CACHE_FAIL_COOLDOWN_MS + 2_000 },
    )
    expect(hit?.headers.get('x-home-cache')).toBe('HIT')
    expect(await hit!.text()).toContain('V2')
  })

  it('反代认证与内部头一律 BYPASS，绝不命中匿名缓存且 CSP 无 unsafe-inline', () => {
    const headersList: Array<Record<string, string>> = [
      { 'x-forwarded-user': 'alice' },
      { 'x-auth-request-user': 'bob' },
      { 'x-auth-request-email': 'bob@example.com' },
      { 'cf-access-authenticated-user-email': 'carol@example.com' },
      { 'x-navhub-session': 'sess-123' },
      { 'next-url': '/me' },
      { 'x-middleware-invoke': '1' },
    ]
    for (const h of headersList) {
      expect(classifyHomeCacheRequest(makeReq('/', { headers: h })).eligible, JSON.stringify(h)).toBe(false)
    }
  })

  it('proxy 回环失败兜底 BYPASS-FILL-ERROR 必须下发 private, no-store, max-age=0, must-revalidate', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED') }))
    const res = await proxy(makeReq('/'))
    expect(res.headers.get('x-home-cache')).toBe('BYPASS-FILL-ERROR')
    expect(res.headers.get('cache-control')).toBe('private, no-store, max-age=0, must-revalidate')
    const scriptSrc = res.headers.get('content-security-policy')?.split(';').map((s) => s.trim()).find((d) => d.startsWith('script-src ')) ?? ''
    expect(scriptSrc).not.toContain("'unsafe-inline'")
    expect(scriptSrc).not.toContain("'strict-dynamic'")
  })

  it('100 并发混合洪峰（80 匿名 + 20 登录）：耗时 <5s、0 额外回源、0 串用户、单槽内存有界', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(sampleHtml(TN, 'PUBLIC-FLOOD'), {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'x-navhub-fill-nonce': TN },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    // 预热 1 次
    const warm = await proxy(makeReq('/'))
    expect(warm.headers.get('x-home-cache')).toBe('MISS')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const t0 = Date.now()
    const mix = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        i < 80
          ? proxy(makeReq('/'))
          : proxy(makeReq('/', { headers: { cookie: `better-auth.session_token=user-${i}` } })),
      ),
    )
    const elapsedMs = Date.now() - t0
    expect(elapsedMs).toBeLessThan(5_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mix.slice(0, 80).every((r) => r.headers.get('x-home-cache') === 'HIT')).toBe(true)
    expect(mix.slice(80).every((r) => r.headers.get('x-home-cache') === 'BYPASS')).toBe(true)
    const nonces = new Set(mix.map((r) => nonceFromCsp(r.headers.get('content-security-policy'))))
    expect(nonces.size).toBe(100)

    const stats = getHomeCacheStatsForTests()
    expect(stats.hasEntry).toBe(true)
    expect(stats.byteLength).toBeLessThanOrEqual(HOME_CACHE_MAX_BYTES)
    expect(stats.inflightActive).toBe(false)
  })
})
