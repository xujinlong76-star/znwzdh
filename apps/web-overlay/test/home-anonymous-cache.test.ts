/**
 * 首页匿名 HTML 缓存 + nonce 片段化重签 + 零串用户隔离守卫（先红后绿）。
 *
 * 契约：
 * 1. 仅纯匿名标准首页 GET/HEAD /（无 Cookie、无 Authorization、无 RSC/Next
 *    内部导航头、无查询串）允许命中匿名模板缓存；
 * 2. 命中/过期重填/首填的每一份响应都必须盖上每请求唯一加密 nonce，
 *    script-src 无 'unsafe-inline'、无 'strict-dynamic'，模板 nonce 绝不外泄；
 * 3. 带任何 Cookie（会话/nav_view_mode/任意定制 cookie）、Authorization、
 *    x-navhub-subject、RSC 头、query 或非 GET/HEAD 一律 BYPASS +
 *    private, no-store, max-age=0, must-revalidate + Vary，绝不命中他人缓存；
 * 4. 伪造内部填充头 x-navhub-home-cache-fill 一律按外部不可信请求处理；
 * 5. 非 200、含 Set-Cookie、非 HTML、截断（非 </html> 结尾）、degradedCatalog:true
 *    或超字节上限响应绝不入缓存；
 * 6. 并发冷启只发起一次源站渲染（single-flight），写侧失效竞态不回写陈旧快照；
 * 7. 响应带 Cache-Control: private, no-cache, must-revalidate，避免共享代理/Nginx
 *    缓存含 nonce 的 HTML（既防 nonce 复用降级，也防反代忽略 Vary 串用户）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import {
  classifyHomeCacheRequest,
  HOME_CACHE_FILL_HEADER,
  HOME_CACHE_MAX_BYTES,
  HOME_CACHE_SWR_MS,
  HOME_CACHE_TTL_MS,
  invalidateHomeAnonymousCache,
  isCacheableHomeResponse,
  resetHomeAnonymousCacheForTests,
  stampHomeHtmlNonce,
  tryServeHomeFromAnonymousCache,
  verifyInternalFillToken,
} from '../src/lib/home-anonymous-cache'
import {
  trimInitialCategoryForFirstScreen,
  isPartialCategory,
} from '../src/lib/modular/category-index'
import proxy from '../src/proxy'

const BASE = 'http://127.0.0.1:3000'

function makeReq(path = '/', init?: { method?: string; headers?: Record<string, string> }): NextRequest {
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

function sampleHtml(nonce: string, marker = 'ANON-HOME'): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta name="csp-nonce" content="${nonce}"></head><body><main>${marker}</main><script nonce="${nonce}">self.__next_f.push([1,"ok"])</script></body></html>`
}

beforeEach(() => {
  resetHomeAnonymousCacheForTests()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('classifyHomeCacheRequest：严格匿名判定（零串用户第一道闸）', () => {
  it('纯匿名 GET / 与 HEAD / 可命中缓存', () => {
    expect(classifyHomeCacheRequest(makeReq('/'))).toEqual({ eligible: true })
    expect(classifyHomeCacheRequest(makeReq('/', { method: 'HEAD' }))).toEqual({ eligible: true })
  })

  it('带任意 Cookie（登录态 / 视图模式 / 未知 cookie）一律 BYPASS', () => {
    for (const cookie of [
      'better-auth.session_token=secret-u1',
      '__Secure-better-auth.session_token=secret-u2',
      'session=abc',
      'nav_view_mode=compact',
      'custom_pref=1',
    ]) {
      const verdict = classifyHomeCacheRequest(makeReq('/', { headers: { cookie } }))
      expect(verdict, cookie).toEqual({ eligible: false, reason: 'cookie' })
    }
  })

  it('带 Authorization / x-navhub-subject / 代理鉴权头一律 BYPASS', () => {
    expect(classifyHomeCacheRequest(makeReq('/', { headers: { authorization: 'Bearer tok' } }))).toEqual({
      eligible: false,
      reason: 'auth',
    })
    expect(classifyHomeCacheRequest(makeReq('/', { headers: { 'proxy-authorization': 'Basic abc' } }))).toEqual({
      eligible: false,
      reason: 'auth',
    })
    expect(classifyHomeCacheRequest(makeReq('/', { headers: { 'x-navhub-subject': 'user-42' } }))).toEqual({
      eligible: false,
      reason: 'auth',
    })
  })

  it('带 RSC / Next 路由预取 / Server Action 头一律 BYPASS', () => {
    const rscHeaders: Array<Record<string, string>> = [
      { rsc: '1' },
      { 'next-router-state-tree': '%5B%5D' },
      { 'next-router-prefetch': '1' },
      { 'next-router-segment-prefetch': '/_tree' },
      { 'next-action': 'abc' },
      { 'x-nextjs-data': '1' },
    ]
    for (const h of rscHeaders) {
      expect(classifyHomeCacheRequest(makeReq('/', { headers: h })).eligible).toBe(false)
    }
  })

  it('非 / 路径、带查询串、非 GET/HEAD 一律 BYPASS', () => {
    expect(classifyHomeCacheRequest(makeReq('/search?q=AI')).eligible).toBe(false)
    expect(classifyHomeCacheRequest(makeReq('/?scene=dev')).eligible).toBe(false)
    expect(classifyHomeCacheRequest(makeReq('/?workspace=ai')).eligible).toBe(false)
    expect(classifyHomeCacheRequest(makeReq('/', { method: 'POST' })).eligible).toBe(false)
  })
})

describe('isCacheableHomeResponse：严禁缓存降级/截断/Set-Cookie', () => {
  const T = 'TEMPLATE_NONCE_AAAABBBBCCCCDDDD1111'
  const okHeaders = new Headers({ 'content-type': 'text/html; charset=utf-8' })

  it('完整 200 HTML 且含 templateNonce 可缓存', () => {
    expect(isCacheableHomeResponse({ status: 200, headers: okHeaders, html: sampleHtml(T), templateNonce: T })).toBe(true)
  })

  it('非 200、Set-Cookie、非 HTML、截断、degradedCatalog、超体积、缺 templateNonce 均拒入缓存', () => {
    expect(isCacheableHomeResponse({ status: 500, headers: okHeaders, html: sampleHtml(T), templateNonce: T })).toBe(false)
    expect(isCacheableHomeResponse({ status: 302, headers: okHeaders, html: sampleHtml(T), templateNonce: T })).toBe(false)
    const setCookie = new Headers({ 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'sid=user1; HttpOnly' })
    expect(isCacheableHomeResponse({ status: 200, headers: setCookie, html: sampleHtml(T), templateNonce: T })).toBe(false)
    const jsonH = new Headers({ 'content-type': 'application/json' })
    expect(isCacheableHomeResponse({ status: 200, headers: jsonH, html: sampleHtml(T), templateNonce: T })).toBe(false)
    expect(isCacheableHomeResponse({ status: 200, headers: okHeaders, html: '<html><body>truncated', templateNonce: T })).toBe(false)
    expect(
      isCacheableHomeResponse({
        status: 200,
        headers: okHeaders,
        html: sampleHtml(T, 'degradedCatalog":true'),
        templateNonce: T,
      }),
    ).toBe(false)
    expect(
      isCacheableHomeResponse({
        status: 200,
        headers: okHeaders,
        html: sampleHtml(T, 'degradedCatalog\\":true'),
        templateNonce: T,
      }),
    ).toBe(false)
    expect(isCacheableHomeResponse({ status: 200, headers: okHeaders, html: sampleHtml('OTHER'), templateNonce: T })).toBe(false)
    expect(
      isCacheableHomeResponse({
        status: 200,
        headers: okHeaders,
        html: 'x'.repeat(HOME_CACHE_MAX_BYTES + 1) + sampleHtml(T),
        templateNonce: T,
      }),
    ).toBe(false)
  })
})

describe('tryServeHomeFromAnonymousCache：nonce 片段化 + 单飞 + SWR + 失效竞态', () => {
  it('首访 MISS -> 二访 HIT；每次 nonce 唯一且不含 templateNonce；CSP 不含 unsafe-inline', async () => {
    const templateNonce = 'TEMPLATE_NONCE_1234567890ABCDEF123456'
    let fills = 0
    const fill = async () => {
      fills++
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        html: sampleHtml(templateNonce),
        templateNonce,
      }
    }

    const r1 = await tryServeHomeFromAnonymousCache(makeReq('/'), fill, { now: 1000 })
    const r2 = await tryServeHomeFromAnonymousCache(makeReq('/'), fill, { now: 2000 })
    expect(fills).toBe(1)
    expect(r1?.headers.get('x-home-cache')).toBe('MISS')
    expect(r2?.headers.get('x-home-cache')).toBe('HIT')

    const b1 = await r1!.text()
    const b2 = await r2!.text()
    const n1 = nonceFromCsp(r1!.headers.get('content-security-policy'))
    const n2 = nonceFromCsp(r2!.headers.get('content-security-policy'))
    expect(n1).not.toBe(templateNonce)
    expect(n2).not.toBe(templateNonce)
    expect(n1).not.toBe(n2)
    expect(b1).toContain(`nonce="${n1}"`)
    expect(b1).toContain(`<meta name="csp-nonce" content="${n1}">`)
    expect(b1).not.toContain(templateNonce)
    expect(b2).toContain(`nonce="${n2}"`)
    expect(b2).not.toContain(n1)
    expect(r2!.headers.get('cache-control')).toBe('private, no-cache, must-revalidate')
    expect(r2!.headers.get('vary')).toContain('Cookie')
    expect(r2!.headers.get('vary')).toContain('Authorization')
    const scriptSrc = r2!.headers.get('content-security-policy')!.split(';').map((s) => s.trim()).find((d) => d.startsWith('script-src '))!
    expect(scriptSrc).not.toContain("'unsafe-inline'")
    expect(scriptSrc).not.toContain("'strict-dynamic'")
  })

  it('并发冷启 10 请求只触发 1 次源站填充（single-flight）且各自 nonce 唯一', async () => {
    const templateNonce = 'TEMPLATE_SINGLEFLIGHT_1234567890ABCD'
    let fills = 0
    const fill = async () => {
      fills++
      await new Promise((r) => setTimeout(r, 20))
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        html: sampleHtml(templateNonce),
        templateNonce,
      }
    }
    const results = await Promise.all(
      Array.from({ length: 10 }, () => tryServeHomeFromAnonymousCache(makeReq('/'), fill, { now: 5000 })),
    )
    expect(fills).toBe(1)
    const nonces = new Set(results.map((r) => nonceFromCsp(r!.headers.get('content-security-policy'))))
    expect(nonces.size).toBe(10)
  })

  it('SWR 窗口返回 STALE 并后台刷新；超 SWR 窗口强制重填；失效竞态不回写旧快照', async () => {
    const t0 = 10_000
    let version = 1
    const makeFill = (v: number, delayMs = 0) => async () => {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
      const tn = `TEMPLATE_V${v}_1234567890ABCDEF123456789`
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        html: sampleHtml(tn, `VERSION-${v}`),
        templateNonce: tn,
      }
    }

    const first = await tryServeHomeFromAnonymousCache(makeReq('/'), () => makeFill(version)(), { now: t0 })
    expect(await first!.text()).toContain('VERSION-1')

    // SWR window: ttlMs < age <= ttlMs + swrMs
    version = 2
    const stale = await tryServeHomeFromAnonymousCache(
      makeReq('/'),
      () => makeFill(version)(),
      { now: t0 + HOME_CACHE_TTL_MS + 1000 },
    )
    expect(stale?.headers.get('x-home-cache')).toBe('STALE')
    expect(await stale!.text()).toContain('VERSION-1')
    await new Promise((r) => setTimeout(r, 15))
    const refreshed = await tryServeHomeFromAnonymousCache(makeReq('/'), () => makeFill(99)(), { now: t0 + HOME_CACHE_TTL_MS + 2000 })
    expect(refreshed?.headers.get('x-home-cache')).toBe('HIT')
    expect(await refreshed!.text()).toContain('VERSION-2')

    // Beyond TTL + SWR -> forced MISS
    version = 3
    const expired = await tryServeHomeFromAnonymousCache(
      makeReq('/'),
      () => makeFill(version)(),
      { now: t0 + HOME_CACHE_TTL_MS + 2000 + HOME_CACHE_TTL_MS + HOME_CACHE_SWR_MS + 1000 },
    )
    expect(expired?.headers.get('x-home-cache')).toBe('MISS')
    expect(await expired!.text()).toContain('VERSION-3')

    // Invalidation race: start slow fill for v4, invalidate mid-flight, ensure v4 is NOT cached!
    invalidateHomeAnonymousCache()
    const slowRace = tryServeHomeFromAnonymousCache(
      makeReq('/'),
      () => makeFill(4, 30)(),
      { now: t0 + 999_999 },
    )
    await new Promise((r) => setTimeout(r, 5))
    invalidateHomeAnonymousCache()
    await slowRace
    const afterRace = await tryServeHomeFromAnonymousCache(
      makeReq('/'),
      () => makeFill(5)(),
      { now: t0 + 1_000_000 },
    )
    expect(afterRace?.headers.get('x-home-cache')).toBe('MISS')
    expect(await afterRace!.text()).toContain('VERSION-5')
  })

  it('stampHomeHtmlNonce 逐字替换且无正则注入风险', () => {
    const out = stampHomeHtmlNonce('a$1b$$c', 'a$1b$$c', 'NEW_NONCE')
    expect(out).toBe('NEW_NONCE')
  })

  it('伪造内部填充头被拒绝', () => {
    expect(verifyInternalFillToken('fake-token')).toBe(false)
    expect(verifyInternalFillToken(null)).toBe(false)
    expect(verifyInternalFillToken('')).toBe(false)
  })
})

describe('proxy 集成：带 Cookie / 登录态绝不命中匿名缓存且保持 CSP', () => {
  it('带 Cookie 访问 / 直接 BYPASS + private, no-store + 唯一 nonce', async () => {
    const fetchMock = vi.fn(async () => new Response('unexpected loopback', { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    const res = await proxy(makeReq('/', { headers: { cookie: 'better-auth.session_token=user-alice' } }))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(res.headers.get('x-home-cache')).toBe('BYPASS')
    expect(res.headers.get('cache-control')).toBe('private, no-store, max-age=0, must-revalidate')
    expect(res.headers.get('vary')).toContain('Cookie')
    expect(res.headers.get('x-navhub-fill-nonce')).toBeNull()
    const csp = res.headers.get('content-security-policy')
    expect(nonceFromCsp(csp)).toBe(res.headers.get('x-middleware-request-x-nonce'))
    const scriptSrc = csp?.split(';').map((s) => s.trim()).find((d) => d.startsWith('script-src ')) ?? ''
    expect(scriptSrc).not.toContain("'unsafe-inline'")
    expect(scriptSrc).not.toContain("'strict-dynamic'")
  })

  it('外部伪造 x-navhub-home-cache-fill 不泄漏填充 nonce，也不绕过隔离', async () => {
    const fetchMock = vi.fn(async () => new Response('fail', { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    const res = await proxy(
      makeReq('/', {
        headers: {
          cookie: 'session=user-bob',
          [HOME_CACHE_FILL_HEADER]: 'attacker-spoofed-token',
        },
      }),
    )
    expect(res.headers.get('x-navhub-fill-nonce')).toBeNull()
    expect(res.headers.get('x-home-cache')).toBe('BYPASS')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('匿名访问 / 在填充成功时缓存，二访 HIT，之后带 Cookie 绝不命中', async () => {
    const templateNonce = 'TEMPLATE_PROXY_1234567890ABCDEF123456'
    const fetchMock = vi.fn(async () =>
      new Response(sampleHtml(templateNonce, 'PUBLIC-ANON-ONLY'), {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'x-navhub-fill-nonce': templateNonce,
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const anon1 = await proxy(makeReq('/'))
    expect(anon1.headers.get('x-home-cache')).toBe('MISS')
    expect(anon1.headers.get('x-navhub-fill-nonce')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const anon2 = await proxy(makeReq('/'))
    expect(anon2.headers.get('x-home-cache')).toBe('HIT')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const html2 = await anon2.text()
    const n2 = nonceFromCsp(anon2.headers.get('content-security-policy'))
    expect(html2).toContain(`nonce="${n2}"`)
    expect(html2).not.toContain(templateNonce)

    // Logged-in user hits / -> MUST BYPASS and NOT receive cached anonymous HIT
    const userRes = await proxy(makeReq('/', { headers: { cookie: 'better-auth.session_token=u1' } }))
    expect(userRes.headers.get('x-home-cache')).toBe('BYPASS')
    expect(userRes.headers.get('cache-control')).toBe('private, no-store, max-age=0, must-revalidate')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('trimInitialCategoryForFirstScreen：按首屏实际渲染精准裁剪', () => {
  const mkItem = (id: string) => ({ id, title: id, href: `https://example.com/${id}` })
  const bigCat = {
    id: 'reg-ai-tools',
    title: 'AI 工具',
    enabled: true,
    items: [],
    subCategories: Array.from({ length: 12 }, (_, si) => ({
      id: `sub-${si}`,
      title: `子类-${si}`,
      enabled: true,
      items: Array.from({ length: 25 }, (_, ii) => mkItem(`s${si}-i${ii}`)),
    })),
  }

  it('超过 8 个子分类时只保留默认展开子类 + spotlight 首位，其余子类变 stub 且保留真实 totalCount', () => {
    const trimmed = trimInitialCategoryForFirstScreen(bigCat as never, 16, { spotlightCount: 4 })
    expect(isPartialCategory(trimmed)).toBe(true)
    expect(trimmed.totalCount).toBe(300)
    // sub-0 keeps 16
    expect(trimmed.subCategories?.[0].items).toHaveLength(16)
    expect(trimmed.subCategories?.[0].totalCount).toBe(25)
    // sub-1..4 keep 1 each for HomeEditorialSpotlight
    for (let i = 1; i <= 4; i++) {
      expect(trimmed.subCategories?.[i].items).toHaveLength(1)
      expect(trimmed.subCategories?.[i].totalCount).toBe(25)
    }
    // sub-5..11 have items: undefined (stub, preserving tab bar count)
    for (let i = 5; i < 12; i++) {
      expect(trimmed.subCategories?.[i].items).toBeUndefined()
      expect(trimmed.subCategories?.[i].totalCount).toBe(25)
    }
  })

  it('非首分类（spotlightCount=0）只留默认展开子类', () => {
    const trimmed = trimInitialCategoryForFirstScreen(bigCat as never, 16, { spotlightCount: 0 })
    expect(trimmed.subCategories?.[0].items).toHaveLength(16)
    for (let i = 1; i < 12; i++) {
      expect(trimmed.subCategories?.[i].items).toBeUndefined()
      expect(trimmed.subCategories?.[i].totalCount).toBe(25)
    }
  })
})
