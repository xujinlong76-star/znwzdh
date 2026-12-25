import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import {
  classifyHomeCacheRequest,
  getHomeCacheStatsForTests,
  HOME_CACHE_FAIL_COOLDOWN_MS,
  HOME_CACHE_FILL_TIMEOUT_MS,
  HOME_CACHE_MAX_BYTES,
  resetHomeAnonymousCacheForTests,
  tryServeHomeFromAnonymousCache,
} from '../src/lib/home-anonymous-cache'
import proxy from '../src/proxy'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))
const BASE = 'http://127.0.0.1:3000'
const TN = 'TEMPLATE_SINGLE29_NONCE_1234567890'
const sampleHtml = (nonce: string, marker = 'PUBLIC-ANON') =>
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

describe('单29 匿名缓存零串交错回归 + 单B内存有界不变量', () => {
  it('匿名 → 匿名 → 用户A(__Host- Cookie) → 用户B(Authorization) → 匿名交错请求零串且 nonce 互不相同', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(sampleHtml(TN, 'ANON-ONLY-MARKER'), {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'x-navhub-fill-nonce': TN,
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const a1 = await proxy(makeReq('/'))
    const a2 = await proxy(makeReq('/'))
    const uA = await proxy(makeReq('/', { headers: { Cookie: '__Host-better-auth.session_token=alice' } }))
    const uB = await proxy(makeReq('/', { headers: { AUTHORIZATION: 'Bearer bob-secret' } }))
    const a3 = await proxy(makeReq('/'))

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(a1.headers.get('x-home-cache')).toBe('MISS')
    expect(a2.headers.get('x-home-cache')).toBe('HIT')
    expect(a3.headers.get('x-home-cache')).toBe('HIT')
    expect(uA.headers.get('x-home-cache')).toBe('BYPASS')
    expect(uB.headers.get('x-home-cache')).toBe('BYPASS')
    expect(uA.headers.get('cache-control')).toBe('private, no-store, max-age=0, must-revalidate')
    expect(uB.headers.get('cache-control')).toBe('private, no-store, max-age=0, must-revalidate')
    expect(a2.headers.get('cache-control')).toBe('private, no-cache, must-revalidate')

    const nonces = [a1, a2, uA, uB, a3].map((r) => nonceFromCsp(r.headers.get('content-security-policy')))
    expect(new Set(nonces).size).toBe(5)
    expect(nonces).not.toContain(TN)
  })

  it('HEAD / 命中返回空 body 且仍签发唯一 nonce；NAVHUB_HOME_CACHE=0 逃生门强制禁用', async () => {
    const fill = vi.fn(async () => ({
      status: 200,
      headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
      html: sampleHtml(TN),
      templateNonce: TN,
    }))
    await tryServeHomeFromAnonymousCache(makeReq('/'), fill, { now: 1000 })
    const headRes = await tryServeHomeFromAnonymousCache(makeReq('/', { method: 'HEAD' }), fill, { now: 1500 })
    expect(headRes?.headers.get('x-home-cache')).toBe('HIT')
    expect(await headRes!.text()).toBe('')
    expect(nonceFromCsp(headRes!.headers.get('content-security-policy'))).not.toBe(TN)
    expect(classifyHomeCacheRequest(makeReq('/'), { NAVHUB_HOME_CACHE: '0' })).toEqual({
      eligible: false,
      reason: 'disabled',
    })
  })

  it('单B内存有界：fill 抛错后 inflight 必清空、无悬空保留；单例无无界 Map；回环填充带 timeout 与 manual redirect', async () => {
    const failingFill = vi.fn(async () => {
      throw new Error('upstream boom')
    })
    const res1 = await tryServeHomeFromAnonymousCache(makeReq('/'), failingFill, { now: 1000 })
    expect(res1).toBeNull()
    // 抛错后 inflight 必清空，且进入单31 5s 失败冷却期防止重试风暴
    expect(getHomeCacheStatsForTests().inflightActive).toBe(false)
    const okFill = vi.fn(async () => ({
      status: 200,
      headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
      html: sampleHtml(TN),
      templateNonce: TN,
    }))
    const inCooldown = await tryServeHomeFromAnonymousCache(makeReq('/'), okFill, { now: 2000 })
    expect(inCooldown).toBeNull()
    expect(okFill).toHaveBeenCalledTimes(0)
    // 冷却期（HOME_CACHE_FAIL_COOLDOWN_MS = 5s）过后必须重新发起 fill 返回 MISS
    const res2 = await tryServeHomeFromAnonymousCache(makeReq('/'), okFill, { now: 1000 + HOME_CACHE_FAIL_COOLDOWN_MS })
    expect(res2?.headers.get('x-home-cache')).toBe('MISS')
    expect(okFill).toHaveBeenCalledTimes(1)

    // 静态核查有界单例与超时防孤儿 fetch（单31 冷渲染上限调整为 12s）
    const src = readFileSync(resolve(REPO, 'apps/web-overlay/src/lib/home-anonymous-cache.ts'), 'utf8')
    expect(HOME_CACHE_MAX_BYTES).toBe(2_000_000)
    expect(HOME_CACHE_FILL_TIMEOUT_MS).toBeLessThanOrEqual(12_000)
    expect(src).toContain('AbortSignal.timeout(HOME_CACHE_FILL_TIMEOUT_MS)')
    expect(src).toContain("redirect: 'manual'")
    expect(src).toContain('finally(() => clear(ref))')
    expect(src).not.toMatch(/new\s+Map\s*[<(]/)
  })
})
