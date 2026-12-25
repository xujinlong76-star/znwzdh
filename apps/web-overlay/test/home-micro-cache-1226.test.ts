/**
 * CSP hash + 首页 15s 微缓存守卫（2026-12-26，TDD 先红后绿）。
 *
 * 覆盖三大红线与分面机器人隔离：
 *  1. 串用户 / 个性化零串（Cookie / Authorization / 反代身份头 / RSC / 敏感 query / Set-Cookie）；
 *  2. 降级/兜底页绝不入缓存 + 暖态不覆写 + 冷态透传不缓存 + 健康恢复即刻生效 + 失效防在途回写；
 *  3. CSP 不降级（hash 档无 unsafe-inline / strict-dynamic / unsafe-eval，未知内联脚本拒缓存，
 *     伪造 x-csp-mode / x-home-fill-token 必剥离，非 script-src 指令三档逐字一致）；
 *  4. 分面机器人与跟踪 query 合并到单一匿名 `/` 槽位（零内存膨胀、零回源放大）。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import proxy from '../src/proxy'
import { PREPAINT_SCRIPT_HASHES } from '../src/lib/csp-script-hashes'
import { buildThemePrepaintScript } from '../src/lib/theme-bootstrap'

const BASE = 'https://www.58q8.com'
const OVERLAY_ROOT = resolve(process.cwd(), 'apps/web-overlay')

function makeValidHtml(opts?: {
  extraScripts?: string
  bodyPad?: number
  degradedFlag?: boolean
  degradedBanner?: boolean
  siteCount?: number
  ldJson?: string
  truncated?: boolean
  nonceAttr?: boolean
}): string {
  const prepaint = buildThemePrepaintScript('light')
  const padLen = opts?.bodyPad ?? 600_000
  const pad = 'a'.repeat(Math.max(0, padLen))
  const degradedFlag = opts?.degradedFlag ? '\\"degradedCatalog\\":true,' : '\\"degradedCatalog\\":false,'
  const degradedBanner = opts?.degradedBanner ? '<p>导航数据暂时取不到，下面是兜底内容。</p>' : ''
  const countPart = opts?.siteCount !== undefined ? `\\"totalCount\\":${opts.siteCount},` : ''
  const noncePart = opts?.nonceAttr ? ' nonce="leaked123"' : ''
  const ldPart = opts?.ldJson
    ? `<script type="application/ld+json">${opts.ldJson}</script>`
    : '<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"58q8"}</script>'
  const close = opts?.truncated ? '' : '</body></html>'
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><script${noncePart}>${prepaint}</script>${ldPart}</head><body><main id="main-content">${degradedBanner}<div data-pad="${pad}"></div></main><script>(self.__next_f=self.__next_f||[]).push([1,"{${degradedFlag}${countPart}\\"ok\\":true}"])</script><script>$RC("B:0","S:0")</script>${opts?.extraScripts ?? ''}${close}`
}

function makeReq(
  path: string,
  init?: { method?: string; headers?: Record<string, string> },
): NextRequest {
  return new NextRequest(new URL(path, BASE), {
    method: init?.method ?? 'GET',
    headers: init?.headers,
  })
}

beforeEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('CSP hash 档策略与防降级（先红后绿）', () => {
  it('buildCspDirectivesForMode hash 档无 unsafe-inline / strict-dynamic / unsafe-eval 且净化非法哈希', async () => {
    const mod = await import('../src/lib/csp-policy')
    const validExtra = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
    const csp = mod.buildCspDirectivesForMode({
      kind: 'hash',
      hashes: [
        validExtra,
        "'unsafe-inline'",
        'sha256-evil; script-src *',
        'javascript:alert(1)',
        validExtra,
      ],
    })
    const scriptSrc = csp.split(';').map((s: string) => s.trim()).find((s: string) => s.startsWith('script-src ')) ?? ''
    expect(scriptSrc).toContain("'self'")
    expect(scriptSrc).toContain(`'${validExtra}'`)
    for (const h of PREPAINT_SCRIPT_HASHES) {
      expect(scriptSrc).toContain(`'${h}'`)
    }
    expect(scriptSrc).not.toContain("'unsafe-inline'")
    expect(scriptSrc).not.toContain("'strict-dynamic'")
    expect(scriptSrc).not.toContain("'unsafe-eval'")
    expect(scriptSrc).not.toContain('sha256-evil')
    expect(scriptSrc.split(`'${validExtra}'`).length - 1).toBe(1)

    const stripScript = (s: string) =>
      s.split(';').map((d) => d.trim()).filter((d) => !d.startsWith('script-src')).join('; ')
    expect(stripScript(csp)).toBe(stripScript(mod.buildCspDirectives('randnonce')))
    expect(stripScript(csp)).toBe(stripScript(mod.buildCspDirectives()))
  })

  it('伪造 x-csp-mode: hash / x-home-fill-token 外部请求头在 proxy 中无条件剥离（防 nonce 降级）', async () => {
    const res = await proxy(
      makeReq('/sites', {
        headers: {
          'x-csp-mode': 'hash',
          'x-home-fill-token': 'forged-token',
          'x-nonce': 'forged-nonce',
        },
      }),
    )
    const csp = res.headers.get('content-security-policy') ?? ''
    expect(csp).toMatch(/'nonce-[^']+'/)
    expect(res.headers.get('x-middleware-request-x-csp-mode')).toBeNull()
    expect(res.headers.get('x-middleware-request-x-home-fill-token')).toBeNull()
    expect(res.headers.get('x-middleware-request-x-nonce')).not.toBe('forged-nonce')
  })

  it('未知内联脚本 / 伪装 __next_f / 非法 JSON-LD / 残留 nonce 一律拒缓存', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    mc.resetHomeMicroCacheForTest()

    const xss = await mc.inspectHomeHtml(makeValidHtml({ extraScripts: '<script>alert(1)</script>' }))
    expect(xss.cacheable).toBe(false)
    expect(xss.signals).toContain('unknown-inline-script')

    const spoofNext = await mc.inspectHomeHtml(
      makeValidHtml({ extraScripts: '<script>self.__next_f;fetch("https://evil.test")</script>' }),
    )
    expect(spoofNext.cacheable).toBe(false)
    expect(spoofNext.signals).toContain('unknown-inline-script')

    const badLd = await mc.inspectHomeHtml(makeValidHtml({ ldJson: '{not-valid-json' }))
    expect(badLd.cacheable).toBe(false)
    expect(badLd.signals).toContain('unknown-inline-script')

    const leakedNonce = await mc.inspectHomeHtml(makeValidHtml({ nonceAttr: true }))
    expect(leakedNonce.cacheable).toBe(false)
    expect(leakedNonce.signals).toContain('nonce-present')

    const clean = await mc.inspectHomeHtml(makeValidHtml())
    expect(clean.cacheable).toBe(true)
    expect(clean.signals).toEqual([])
  })
})

describe('串用户与个性化零串 + 分面机器人参数隔离（先红后绿）', () => {
  it('Cookie / Authorization / 反代身份头 / RSC / 敏感 query 一律 BYPASS', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    const base = { method: 'GET', pathname: '/', search: '' }
    expect(mc.classifyHomeCacheRequest({ ...base, cookie: 'better-auth.session_token=abc' }, {})).toMatchObject({ eligible: false, reason: 'cookie' })
    expect(mc.classifyHomeCacheRequest({ ...base, cookie: 'nav_view_mode=compact' }, {})).toMatchObject({ eligible: false, reason: 'cookie' })
    expect(mc.classifyHomeCacheRequest({ ...base, authorization: 'Bearer secret' }, {})).toMatchObject({ eligible: false, reason: 'auth' })
    for (const h of [
      'x-forwarded-user',
      'x-auth-request-user',
      'x-auth-request-email',
      'cf-access-authenticated-user-email',
      'x-navhub-session',
      'x-user-id',
      'x-auth-token',
    ]) {
      expect(mc.classifyHomeCacheRequest({ ...base, headers: { [h]: 'alice' } }, {}), h).toMatchObject({
        eligible: false,
        reason: 'proxy-identity',
      })
    }
    for (const h of ['rsc', 'next-router-state-tree', 'next-router-prefetch', 'next-url', 'x-middleware-invoke', 'next-action', 'x-nextjs-data']) {
      expect(mc.classifyHomeCacheRequest({ ...base, headers: { [h]: '1' } }, {}), h).toMatchObject({
        eligible: false,
        reason: 'rsc',
      })
    }
    for (const q of ['?code=123', '?state=xyz', '?token=t', '?callbackUrl=/me', '?preview=1', '?nocache=1', '?error=AccessDenied', '?draft=1']) {
      expect(mc.classifyHomeCacheRequest({ ...base, search: q }, {}), q).toMatchObject({
        eligible: false,
        reason: 'sensitive-query',
      })
    }
    expect(mc.classifyHomeCacheRequest({ ...base, method: 'POST' }, {})).toMatchObject({ eligible: false, reason: 'method' })
    expect(mc.classifyHomeCacheRequest({ ...base, pathname: '/en' }, {})).toMatchObject({ eligible: false, reason: 'path' })
    expect(mc.classifyHomeCacheRequest(base, { NAVHUB_HOME_MICRO_CACHE: '0' })).toMatchObject({ eligible: false, reason: 'disabled' })
  })

  it('分面机器人与跟踪 query（含 en-US / 空 Accept-Language）全部归一到单一匿名 `/` 槽位', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    mc.resetHomeMicroCacheForTest()
    let fillCount = 0
    const fetchMock = vi.fn(async () => {
      fillCount += 1
      return new Response(makeValidHtml(), {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const urls = [
      '/',
      '/?utm_source=bot&fbclid=1',
      '/?pricing=free&platform=web&sort=hot',
      '/?tag=ai&page=99',
      '/?lang=en&license=mit&rand=xyz',
      '/?q=cursor',
    ]
    const responses = await Promise.all(
      urls.map((u, i) =>
        proxy(
          makeReq(u, {
            headers: i % 2 === 0 ? { 'accept-language': 'en-US,en;q=0.9' } : {},
          }),
        ),
      ),
    )
    expect(fillCount).toBe(1)
    for (const r of responses) {
      expect(r.status).toBe(200)
      const csp = r.headers.get('content-security-policy') ?? ''
      const scriptSrc = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src ')) ?? ''
      expect(scriptSrc).not.toContain('nonce-')
      expect(scriptSrc).not.toContain("'unsafe-inline'")
      expect(scriptSrc).not.toContain("'strict-dynamic'")
      expect(scriptSrc).toContain('sha256-')
      expect(r.headers.get('cache-control')).toContain('s-maxage=15')
      expect(r.headers.get('vary')).toContain('Cookie')
      expect(r.headers.get('vary')).toContain('RSC')
    }
    const coalesced = await proxy(makeReq('/?pricing=paid&facet=noise&p=777'))
    expect(coalesced.headers.get('x-home-cache')).toBe('HIT')
    expect(coalesced.headers.get('x-home-cache-query')).toBe('coalesced')
    expect(fillCount).toBe(1)

    // 登录用户并发同一刻访问必须 BYPASS，拿独立 nonce 且 private no-store
    const loggedIn = await proxy(makeReq('/?pricing=free', { headers: { cookie: 'better-auth.session_token=user-a' } }))
    expect(loggedIn.headers.get('x-home-cache')).toBeNull()
    expect(loggedIn.headers.get('cache-control')).toContain('private')
    expect(loggedIn.headers.get('cache-control')).toContain('no-store')
    expect(loggedIn.headers.get('vary')).toContain('Cookie')
    expect(loggedIn.headers.get('content-security-policy')).toMatch(/'nonce-[^']+'/)
    expect(fillCount).toBe(1)
  })

  it('上游回 Set-Cookie 或非 200 时绝不入缓存', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    mc.resetHomeMicroCacheForTest()
    const withCookie = await mc.getOrFillHomeMicroCache(
      async () => ({ status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: true }),
      {},
    )
    expect(withCookie.kind).toBe('unavailable')
    expect(mc.peekHomeMicroCache().hasEntry).toBe(false)

    const badStatus = await mc.getOrFillHomeMicroCache(
      async () => ({ status: 502, html: makeValidHtml(), contentType: 'text/html', setCookie: false }),
      {},
    )
    expect(badStatus.kind).toBe('unavailable')
    expect(mc.peekHomeMicroCache().hasEntry).toBe(false)
  })
})

describe('降级页拒缓存、健康恢复自动失效与 15s TTL（先红后绿）', () => {
  it('HOME_DEGRADED_CATALOG_MESSAGE 与 navigation-content.tsx 逐字一致且不改后者', async () => {
    const degrade = await import('../src/lib/degrade')
    const navSrc = readFileSync(resolve(OVERLAY_ROOT, 'src/components/navigation-content.tsx'), 'utf8')
    expect(navSrc).toContain(degrade.HOME_DEGRADED_CATALOG_MESSAGE)
  })

  it('冷态降级页拒缓存透传 no-store；健康恢复后下一请求立即入缓存；暖态不被降级覆写且 15s 到期不续命', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    mc.resetHomeMicroCacheForTest()
    let clock = 1_000_000

    // 1) 冷态降级（degradedCatalog / banner / low-volume / truncated）全部拒缓存
    for (const bad of [
      makeValidHtml({ degradedFlag: true }),
      makeValidHtml({ degradedBanner: true }),
      makeValidHtml({ bodyPad: 1000 }),
      makeValidHtml({ truncated: true }),
    ]) {
      const out = await mc.getOrFillHomeMicroCache(
        async () => ({ status: 200, html: bad, contentType: 'text/html', setCookie: false }),
        {},
        () => clock,
      )
      expect(out.kind).toBe('rejected')
      expect(mc.peekHomeMicroCache().hasEntry).toBe(false)
    }

    // 2) 健康恢复：下一请求立即 MISS 并入缓存
    const healthy = await mc.getOrFillHomeMicroCache(
      async () => ({ status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }),
      {},
      () => clock,
    )
    expect(healthy.kind).toBe('miss')
    expect(mc.peekHomeMicroCache().hasEntry).toBe(true)

    // 3) 14.999s 内 HIT
    clock += 14_999
    const hit = await mc.getOrFillHomeMicroCache(async () => null, {}, () => clock)
    expect(hit.kind).toBe('hit')

    // 4) 失效触发脏读重填，但若回源降级，未过期好模板继续下发 STALE-GOOD 且不续命
    mc.invalidateHomeMicroCache()
    const stale = await mc.getOrFillHomeMicroCache(
      async () => ({ status: 200, html: makeValidHtml({ degradedFlag: true }), contentType: 'text/html', setCookie: false }),
      {},
      () => clock,
    )
    expect(stale.kind).toBe('stale-good')

    // 5) 到期（+1ms = 15000ms）不再下发过期模板：降级页转为 rejected 透传
    clock += 1
    const expiredBad = await mc.getOrFillHomeMicroCache(
      async () => ({ status: 200, html: makeValidHtml({ degradedBanner: true }), contentType: 'text/html', setCookie: false }),
      {},
      () => clock,
    )
    expect(expiredBad.kind).toBe('rejected')

    // 6) 在途填充期间发生失效 → 不把旧快照回写缓存（dirty 保持 true，下一请求必重填）
    const genBefore = mc.peekHomeMicroCache().generation
    let finishFill!: () => void
    const fillStarted = new Promise<void>((r) => { finishFill = r })
    let release!: (html: string) => void
    const fillPromise = mc.getOrFillHomeMicroCache(
      () =>
        new Promise((res) => {
          finishFill()
          release = (html) => res({ status: 200, html, contentType: 'text/html', setCookie: false })
        }),
      {},
      () => clock,
    )
    await fillStarted
    mc.invalidateHomeMicroCache()
    expect(mc.peekHomeMicroCache().generation).toBe(genBefore + 1)
    release(makeValidHtml())
    await fillPromise
    expect(mc.peekHomeMicroCache().dirty).toBe(true)
    let refilled = 0
    const afterInvalid = await mc.getOrFillHomeMicroCache(
      async () => {
        refilled += 1
        return { status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }
      },
      {},
      () => clock,
    )
    expect(afterInvalid.kind).toBe('miss')
    expect(refilled).toBe(1)
    expect(mc.peekHomeMicroCache().dirty).toBe(false)
  })

  it('失效接线到位：github.ts invalidateContentCache 与 hub proxy 写后调用 invalidateHomeMicroCache', () => {
    const githubSrc = readFileSync(resolve(OVERLAY_ROOT, 'src/lib/github.ts'), 'utf8')
    const hubRouteSrc = readFileSync(resolve(OVERLAY_ROOT, 'src/app/api/hub/[...path]/route.ts'), 'utf8')
    expect(githubSrc).toContain('invalidateHomeMicroCache')
    expect(hubRouteSrc).toContain('invalidateHomeMicroCache')
  })
})
