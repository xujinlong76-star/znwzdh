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
  siteCount?: number | null
  ldJson?: string
  truncated?: boolean
  nonceAttr?: boolean
}): string {
  const prepaint = buildThemePrepaintScript('light')
  const padLen = opts?.bodyPad ?? 660_000
  const pad = 'a'.repeat(Math.max(0, padLen))
  const degradedFlag = opts?.degradedFlag ? '\\"degradedCatalog\\":true,' : '\\"degradedCatalog\\":false,'
  const degradedBanner = opts?.degradedBanner ? '<p>导航数据暂时取不到，下面是兜底内容。</p>' : ''
  const countPart = opts?.siteCount === null
    ? ''
    : `\\"totalCount\\":${opts?.siteCount ?? 1649},`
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

  it('Next 16.5.3 self.__next_s 预绘封装与 React 流式引导脚本放行，且伪造变体一律拒缓存（先红后绿）', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    const { buildThemePrepaintScript } = await import('../src/lib/theme-bootstrap')
    const { HTML_LANG_PREPAINT_SCRIPT } = await import('../src/lib/html-lang-prepaint')
    mc.resetHomeMicroCacheForTest()

    const escapedJson = (obj: unknown) =>
      JSON.stringify(obj).replace(/&/g, '\\u0026').replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
    const wrappedLang = `<script>(self.__next_s=self.__next_s||[]).push([0,${escapedJson({ children: HTML_LANG_PREPAINT_SCRIPT, id: 'html-lang-prepaint' })}])</script>`
    const wrappedTheme = `<script>(self.__next_s=self.__next_s||[]).push([0,${escapedJson({ children: buildThemePrepaintScript('system'), id: 'theme-prepaint' })}])</script>`
    const rtScript = `<script>requestAnimationFrame(function(){$RT=performance.now()});</script>`
    const rbScript = `<script>$RB=[];$RV=function(a){$RT=performance.now();for(var b=0;b<a.length;b+=2){var c=a[b],e=a[b+1];null!==e.parentNode&&e.parentNode.removeChild(e);var f=c.parentNode;if(f){var g=c.previousSibling,h=0;do{if(c&&8===c.nodeType){var d=c.data;if("/$"===d||"/&"===d)if(0===h)break;else h--;else"$"!==d&&"$?"!==d&&"$~"!==d&&"$!"!==d&&"&"!==d||h++}d=c.nextSibling;f.removeChild(c);c=d}while(c);for(;e.firstChild;)f.insertBefore(e.firstChild,c);g.data="$";g._reactRetry&&requestAnimationFrame(g._reactRetry)}}a.length=0};\n$RC=function(a,b){if(b=document.getElementById(b))(a=document.getElementById(a))?(a.previousSibling.data="$~",$RB.push(a,b),2===$RB.length&&("number"!==typeof $RT?requestAnimationFrame($RV.bind(null,$RB)):(a=performance.now(),setTimeout($RV.bind(null,$RB),2300>a&&2E3<a?2300-a:$RT+300-a)))):b.parentNode.removeChild(b)};$RC("B:0","S:0")</script>`

    const ok = await mc.inspectHomeHtml(
      makeValidHtml({ extraScripts: wrappedLang + wrappedTheme + rtScript + rbScript }),
    )
    expect(ok.cacheable).toBe(true)
    expect(ok.signals).toEqual([])
    expect(ok.unknownScriptCount).toBe(0)

    // 伪造 self.__next_s 内容（id 合法但 children 哈希不在 PREPAINT_SCRIPT_HASHES）必须拒缓存
    const spoofedNextS = `<script>(self.__next_s=self.__next_s||[]).push([0,${JSON.stringify({ children: 'alert(1)', id: 'theme-prepaint' })}])</script>`
    const badNextS = await mc.inspectHomeHtml(makeValidHtml({ extraScripts: spoofedNextS }))
    expect(badNextS.cacheable).toBe(false)
    expect(badNextS.signals).toContain('unknown-inline-script')

    // 伪造 self.__next_s 多余键（如 src/onLoad）必须拒缓存
    const badExtraKey = `<script>(self.__next_s=self.__next_s||[]).push([0,${JSON.stringify({ children: HTML_LANG_PREPAINT_SCRIPT, id: 'html-lang-prepaint', src: 'https://evil.test/x.js' })}])</script>`
    expect((await mc.inspectHomeHtml(makeValidHtml({ extraScripts: badExtraKey }))).cacheable).toBe(false)

    // 伪造 $RB=[];$RV= 拼接任意代码必须拒缓存
    const badRb = `<script>$RB=[];$RV=function(){};alert(1)</script>`
    expect((await mc.inspectHomeHtml(makeValidHtml({ extraScripts: badRb }))).cacheable).toBe(false)

    // 伪造 requestAnimationFrame($RT) 后夹带代码必须拒缓存
    const badRt = `<script>requestAnimationFrame(function(){$RT=performance.now()});alert(1)</script>`
    expect((await mc.inspectHomeHtml(makeValidHtml({ extraScripts: badRt }))).cacheable).toBe(false)
  })

  it('Turbopack chunk 元数据 push 与 __next_f 严格 JSON 校验放行合法形态并拒绝全部伪造样本', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    mc.resetHomeMicroCacheForTest()

    const validTurbo = `<script>(globalThis["TURBOPACK"] || (globalThis["TURBOPACK"] = [])).push({"otherChunks":["static/chunks/0nw8kicgoj8mo.js","static/chunks/123-abc.css"],"runtimeModuleIds":[1234,"mod:foo"]})</script>`
    const validFlightBootstrap = `<script>(self.__next_f=self.__next_f||[]).push([0])</script>`
    const validFlightPair = `<script>(self.__next_f=self.__next_f||[]).push([0]);self.__next_f.push([2,null])</script>`
    const validFlightData = `<script>self.__next_f.push([1,"1:\\"$Sreact.fragment\\"\\n5:\\"/_next/static/chunks/330rortof52ls.js\\""])</script>`
    const ok = await mc.inspectHomeHtml(
      makeValidHtml({ extraScripts: validTurbo + validFlightBootstrap + validFlightPair + validFlightData }),
    )
    expect(ok.cacheable).toBe(true)
    expect(ok.unknownScriptCount).toBe(0)

    const forgedSamples = [
      `<script>(globalThis["TURBOPACK"] || (globalThis["TURBOPACK"] = [])).push({"otherChunks":["static/chunks/a.js"]});alert(1)</script>`,
      `<script>(globalThis["TURBOPACK"] || (globalThis["TURBOPACK"] = [])).push({"otherChunks":["https://evil.test/a.js"]})</script>`,
      `<script>(globalThis["TURBOPACK"] || (globalThis["TURBOPACK"] = [])).push({"otherChunks":["static/chunks/../evil.js"]})</script>`,
      `<script>(globalThis["TURBOPACK"] || (globalThis["TURBOPACK"] = [])).push({"otherChunks":["static/chunks/a.js"],"evil":1})</script>`,
      `<script>(globalThis["TURBOPACK"] || (globalThis["TURBOPACK"] = [])).push([1,function(){alert(1)}])</script>`,
      `<script>self.__next_f.push([1,"ok"]);alert(1)</script>`,
      `<script>self.__next_f.push([alert(1)])</script>`,
      `<script>self.__next_f.push([4,"unknown-kind"])</script>`,
      `<script>(self.__next_f=self.__next_f||[]).push([0]);self.__next_f.push([1,"not-form-state"])</script>`,
    ]
    for (const sample of forgedSamples) {
      const res = await mc.inspectHomeHtml(makeValidHtml({ extraScripts: sample }))
      expect(res.cacheable, sample).toBe(false)
      expect(res.signals, sample).toContain('unknown-inline-script')
    }
  })

  it('Phase C 优先级对齐：显式降级信号叠加 unknown-inline-script 时绝不缓存、回落 nonce CSP 且不误开 60s 熔断；硬故障仍熔断', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const mc = await import('../src/lib/home-micro-cache')
    mc.resetHomeMicroCacheForTest()

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(makeValidHtml({ degradedFlag: true, extraScripts: '<script>window.__deg=1</script>' }), {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })),
    )
    const r1 = await proxy(makeReq('/'))
    const r2 = await proxy(makeReq('/'))
    expect(r1.headers.get('x-home-cache')).toBe('BYPASS-degraded-catalog')
    expect(r2.headers.get('x-home-cache')).toBe('BYPASS-degraded-catalog')
    expect(r1.headers.get('x-home-cache-circuit')).toBe('closed')
    expect(r1.headers.get('x-home-cache-csp-fallback')).toBe('nonce')
    expect(r1.headers.get('cache-control')).toBe(mc.HOME_CACHE_PRIVATE_NO_STORE_CC)
    expect(r1.headers.get('vary')).toBe(mc.HOME_CACHE_VARY)
    const csp1 = r1.headers.get('content-security-policy') ?? ''
    const scriptSrc1 = csp1.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src ')) ?? ''
    expect(scriptSrc1).toMatch(/'nonce-[^']+'/)
    expect(scriptSrc1).not.toContain("'unsafe-inline'")
    expect(scriptSrc1).not.toContain("'strict-dynamic'")
    expect(scriptSrc1).not.toContain("'unsafe-eval'")
    expect(mc.peekHomeMicroCache().hasEntry).toBe(false)
    expect(mc.peekHomeMicroCache().circuitOpen).toBe(false)

    // 显式降级 + 硬故障（partial-script-unavailable）仍须打开熔断
    const unclosedDegraded = `${makeValidHtml({ degradedFlag: true }).replace('</body></html>', '')}<script>window.cut=1</body></html>`
    const hardRes = await mc.getOrFillHomeMicroCache(
      async () => ({ status: 200, html: unclosedDegraded, contentType: 'text/html', setCookie: false }),
      { NODE_ENV: 'production' },
    )
    expect(hardRes).toMatchObject({ kind: 'unavailable', reason: 'partial-script-unavailable' })
    expect(mc.peekHomeMicroCache().circuitOpen).toBe(true)
  })

  it('flight 载荷内嵌根布局延迟脚本（dev-sw-cache-cleanup / baidu-auto-push）按命中动态实算 sha256 放行', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    const { DEV_SW_CACHE_CLEANUP_SCRIPT } = await import('../src/lib/dev-sw-cleanup-script')
    const { BAIDU_AUTO_PUSH_SCRIPT } = await import('../src/lib/baidu-auto-push')
    const devSwHash = await mc.sha256ScriptHash(DEV_SW_CACHE_CLEANUP_SCRIPT)
    const baiduHash = await mc.sha256ScriptHash(BAIDU_AUTO_PUSH_SCRIPT)
    const forgedHash = await mc.sha256ScriptHash('alert(1)')

    // 未出现时不额外加入
    const plain = await mc.inspectHomeHtml(makeValidHtml())
    expect(plain.hashes).not.toContain(devSwHash)
    expect(plain.hashes).not.toContain(baiduHash)

    // 真实 Next 16 flight 载荷（JSON 内联形态 + RSC T-chunk 原始文本形态）命中时动态加入，伪造文本不加入
    const flightInline = `self.__next_f.push(${JSON.stringify([1, JSON.stringify({ id: 'dev-sw-cache-cleanup', dangerouslySetInnerHTML: { __html: DEV_SW_CACHE_CLEANUP_SCRIPT } })])})`
    const flightRaw = `self.__next_f.push(${JSON.stringify([1, `2:T34e,${BAIDU_AUTO_PUSH_SCRIPT}`])})`
    const flightForged = `self.__next_f.push(${JSON.stringify([1, JSON.stringify({ id: 'evil', dangerouslySetInnerHTML: { __html: 'alert(1)' } })])})`
    const withDeferred = await mc.inspectHomeHtml(
      makeValidHtml({
        extraScripts: `<script>${flightInline}</script><script>${flightRaw}</script><script>${flightForged}</script>`,
      }),
    )
    expect(withDeferred.cacheable).toBe(true)
    expect(withDeferred.hashes).toContain(devSwHash)
    expect(withDeferred.hashes).toContain(baiduHash)
    expect(withDeferred.hashes).not.toContain(forgedHash)
  })
  it('内联脚本提取容忍 </script > 空白变体闭合标签（CodeQL Bad HTML filtering regexp 回归）', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    const scripts = mc.extractInlineScripts(
      '<script>window.__a=1;</script ><script type="application/ld+json">{"a":1}</script\n><script>window.__b=2;</script\t\n bar>',
    )
    expect(scripts.map((s) => s.body)).toEqual(['window.__a=1;', '{"a":1}', 'window.__b=2;'])
  })

})

describe('串用户与个性化零串 + 分面机器人参数隔离（先红后绿）', () => {
  it('Cookie / Authorization / 反代身份头 / RSC / 敏感 query / 非 production 一律 BYPASS', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    const prodEnv = { NODE_ENV: 'production' }
    const base = { method: 'GET', pathname: '/', search: '' }
    expect(mc.classifyHomeCacheRequest({ ...base, cookie: 'better-auth.session_token=abc' }, prodEnv)).toMatchObject({ eligible: false, reason: 'cookie' })
    expect(mc.classifyHomeCacheRequest({ ...base, cookie: 'nav_view_mode=compact' }, prodEnv)).toMatchObject({ eligible: false, reason: 'cookie' })
    expect(mc.classifyHomeCacheRequest({ ...base, authorization: 'Bearer secret' }, prodEnv)).toMatchObject({ eligible: false, reason: 'auth' })
    for (const h of [
      'x-forwarded-user',
      'x-auth-request-user',
      'x-auth-request-email',
      'cf-access-authenticated-user-email',
      'x-navhub-session',
      'x-user-id',
      'x-auth-token',
    ]) {
      expect(mc.classifyHomeCacheRequest({ ...base, headers: { [h]: 'alice' } }, prodEnv), h).toMatchObject({
        eligible: false,
        reason: 'proxy-identity',
      })
    }
    for (const h of ['rsc', 'next-router-state-tree', 'next-router-prefetch', 'next-url', 'x-middleware-invoke', 'next-action', 'x-nextjs-data']) {
      expect(mc.classifyHomeCacheRequest({ ...base, headers: { [h]: '1' } }, prodEnv), h).toMatchObject({
        eligible: false,
        reason: 'rsc',
      })
    }
    for (const q of ['?code=123', '?state=xyz', '?token=t', '?callbackUrl=/me', '?preview=1', '?nocache=1', '?error=AccessDenied', '?draft=1']) {
      expect(mc.classifyHomeCacheRequest({ ...base, search: q }, prodEnv), q).toMatchObject({
        eligible: false,
        reason: 'sensitive-query',
      })
    }
    expect(mc.classifyHomeCacheRequest({ ...base, method: 'POST' }, prodEnv)).toMatchObject({ eligible: false, reason: 'method' })
    expect(mc.classifyHomeCacheRequest({ ...base, pathname: '/en' }, prodEnv)).toMatchObject({ eligible: false, reason: 'path' })
    expect(mc.classifyHomeCacheRequest(base, { NODE_ENV: 'production', NAVHUB_HOME_MICRO_CACHE: '0' })).toMatchObject({ eligible: false, reason: 'disabled' })
    expect(mc.classifyHomeCacheRequest(base, { NODE_ENV: 'development' })).toMatchObject({ eligible: false, reason: 'non-production' })
    expect(mc.classifyHomeCacheRequest(base, { NODE_ENV: 'test' })).toMatchObject({ eligible: false, reason: 'non-production' })
    expect(mc.classifyHomeCacheRequest(base, {})).toMatchObject({ eligible: false, reason: 'non-production' })
  })

  it('逃生门 NAVHUB_HOME_MICRO_CACHE=0 与非 production 关闭态不改 Cache-Control 与 Vary', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NAVHUB_HOME_MICRO_CACHE', '0')
    const disabledRes = await proxy(makeReq('/'))
    expect(disabledRes.headers.get('x-home-cache')).toBeNull()
    expect(disabledRes.headers.get('cache-control')).toBeNull()
    expect(disabledRes.headers.get('vary')).toBeNull()
    expect(disabledRes.headers.get('content-security-policy')).toMatch(/'nonce-[^']+'/)

    vi.stubEnv('NAVHUB_HOME_MICRO_CACHE', '1')
    vi.stubEnv('NODE_ENV', 'development')
    const devRes = await proxy(makeReq('/'))
    expect(devRes.headers.get('x-home-cache')).toBeNull()
    expect(devRes.headers.get('cache-control')).toBeNull()
    expect(devRes.headers.get('vary')).toBeNull()
  })

  it('分面机器人与跟踪 query（含 en-US / 空 Accept-Language）全部归一到单一匿名 `/` 槽位且响应头必为 private 禁 public s-maxage', async () => {
    vi.stubEnv('NODE_ENV', 'production')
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
      const cc = (r.headers.get('cache-control') ?? '').toLowerCase()
      expect(cc).toContain('private')
      expect(cc).not.toContain('public')
      expect(cc).not.toContain('s-maxage')
      expect(r.headers.get('vary')).toContain('Cookie')
      expect(r.headers.get('vary')).toContain('RSC')
    }
    const coalesced = await proxy(makeReq('/?pricing=paid&facet=noise&p=777'))
    expect(coalesced.headers.get('x-home-cache')).toBe('HIT')
    expect(coalesced.headers.get('x-home-cache-query')).toBe('coalesced')
    const coalescedCc = (coalesced.headers.get('cache-control') ?? '').toLowerCase()
    expect(coalescedCc).toContain('private')
    expect(coalescedCc).not.toContain('public')
    expect(coalescedCc).not.toContain('s-maxage')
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
  it('navigation-content.tsx 直接导入并引用 HOME_DEGRADED_CATALOG_MESSAGE（单一事实源）', async () => {
    const degrade = await import('../src/lib/degrade')
    const navSrc = readFileSync(resolve(OVERLAY_ROOT, 'src/components/navigation-content.tsx'), 'utf8')
    const noticeSrc = readFileSync(resolve(OVERLAY_ROOT, 'src/components/hub-degraded-notice.tsx'), 'utf8')
    const deployAtomicSrc = readFileSync(resolve(process.cwd(), 'scripts/ops/deploy-atomic.sh'), 'utf8')
    expect(degrade.HOME_DEGRADED_CATALOG_MESSAGE).toBe('导航数据暂时取不到，下面是兜底内容。')
    expect(navSrc).toContain("import { HOME_DEGRADED_CATALOG_MESSAGE } from '@/lib/degrade'")
    expect(navSrc).toContain('notice={{ message: HOME_DEGRADED_CATALOG_MESSAGE, retryable: true }}')
    expect(degrade.HOME_DEGRADED_BANNER_MARKERS).toEqual([
      '导航数据暂时取不到，下面是兜底内容。',
      '下方内容可能不完整',
      '未取回最新数据',
      '服务未启动或网络不可达',
    ])
    for (const marker of degrade.HOME_DEGRADED_BANNER_MARKERS.slice(1)) {
      expect(deployAtomicSrc, marker).toContain(marker)
    }
    expect(noticeSrc).toContain('下方内容可能不完整')
  })

  it('全部三条降级提示 + 175/1018 兜底组合拒缓存，健康 180/1294 与无关数字放行；minSiteCount 缺数 fail-closed', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    mc.resetHomeMicroCacheForTest()

    for (const phrase of ['下方内容可能不完整', '未取回最新数据', '服务未启动或网络不可达']) {
      const html = makeValidHtml().replace('<div data-pad=', `<p>${phrase}</p><div data-pad=`)
      const res = await mc.inspectHomeHtml(html)
      expect(res.cacheable, phrase).toBe(false)
      expect(res.signals, phrase).toContain('degraded-banner')
    }

    for (const fallbackPair of ['<span>175/1018</span>', '<span>175 / 1,018</span>', '<span>175</span>/<span>1018</span>']) {
      const html = makeValidHtml().replace('<div data-pad=', `${fallbackPair}<div data-pad=`)
      const res = await mc.inspectHomeHtml(html)
      expect(res.cacheable, fallbackPair).toBe(false)
      expect(res.signals, fallbackPair).toContain('fallback-count-pair')
    }

    for (const okSnippet of ['<span>180/1294</span>', '<span>1750/10180</span>']) {
      const html = makeValidHtml().replace('<div data-pad=', `${okSnippet}<div data-pad=`)
      const res = await mc.inspectHomeHtml(html)
      expect(res.cacheable, okSnippet).toBe(true)
      expect(res.signals, okSnippet).toEqual([])
    }

    const missingCount = await mc.inspectHomeHtml(makeValidHtml({ siteCount: null }), { minSiteCount: 500 })
    expect(missingCount.cacheable).toBe(false)
    expect(missingCount.signals).toContain('low-site-count')

    // Muse 审计项 #3：默认下限须 > 601KB 降级页，默认启用 minSiteCount 拒绝空/低站数页
    const degraded601k = await mc.inspectHomeHtml(makeValidHtml({ bodyPad: 600_500 }))
    expect(degraded601k.bytes).toBeGreaterThan(600_000)
    expect(degraded601k.bytes).toBeLessThan(650_000)
    expect(degraded601k.cacheable).toBe(false)
    expect(degraded601k.signals).toContain('low-volume')

    const defaultMissingCount = await mc.inspectHomeHtml(makeValidHtml({ siteCount: null }))
    expect(defaultMissingCount.cacheable).toBe(false)
    expect(defaultMissingCount.signals).toContain('low-site-count')

    const defaultLowCount = await mc.inspectHomeHtml(makeValidHtml({ siteCount: 500 }))
    expect(defaultLowCount.cacheable).toBe(false)
    expect(defaultLowCount.signals).toContain('low-site-count')

    const envLowCount = await mc.getOrFillHomeMicroCache(
      async () => ({ status: 200, html: makeValidHtml({ siteCount: 500 }), contentType: 'text/html', setCookie: false }),
      { NODE_ENV: 'production' },
    )
    expect(envLowCount.kind).toBe('rejected')
    expect(mc.peekHomeMicroCache().hasEntry).toBe(false)
  })

  it('报告型先行再 enforce：NAVHUB_CSP_REPORT_ONLY=1 只发 Report-Only hash 头无重复，切换 enforce 只发 CSP hash 头', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NAVHUB_CSP_REPORT_ONLY', '1')
    const mc = await import('../src/lib/home-micro-cache')
    mc.resetHomeMicroCacheForTest()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(makeValidHtml(), {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })),
    )

    const roRes = await proxy(makeReq('/'))
    const roHeader = roRes.headers.get('content-security-policy-report-only') ?? ''
    const roScriptSrc = roHeader.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src ')) ?? ''
    expect(roScriptSrc).toContain("'sha256-")
    expect(roScriptSrc).not.toContain("'unsafe-inline'")
    expect(roScriptSrc).not.toContain("'nonce-")
    expect(roRes.headers.get('content-security-policy')).toBeNull()
    expect(roRes.headers.get('x-home-cache')).toBe('MISS')

    mc.resetHomeMicroCacheForTest()
    vi.stubEnv('NAVHUB_CSP_REPORT_ONLY', '')
    const enfRes = await proxy(makeReq('/'))
    const enfHeader = enfRes.headers.get('content-security-policy') ?? ''
    expect(enfHeader).toBe(roHeader)
    expect(enfRes.headers.get('content-security-policy-report-only')).toBeNull()
    expect(enfRes.headers.get('x-home-cache')).toBe('MISS')
  })

  it('未知内联脚本触发 60s 负缓存熔断（冷却期零双渲染）；失效或冷却到期后自动恢复', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    mc.resetHomeMicroCacheForTest()
    let clock = 2_000_000
    let fillCount = 0

    const first = await mc.getOrFillHomeMicroCache(
      async () => {
        fillCount += 1
        return {
          status: 200,
          html: makeValidHtml({ extraScripts: '<script>window.__evil=1</script>' }),
          contentType: 'text/html',
          setCookie: false,
        }
      },
      { NODE_ENV: 'production' },
      () => clock,
    )
    expect(first.kind).toBe('unavailable')
    expect(fillCount).toBe(1)
    expect(mc.peekHomeMicroCache(() => clock).circuitOpen).toBe(true)

    // 冷却期 59.999s 内连续 10 次请求全部短路返回 circuit-open，零额外回源双渲染
    clock += 59_999
    for (let i = 0; i < 10; i++) {
      const r = await mc.getOrFillHomeMicroCache(
        async () => {
          fillCount += 1
          return { status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }
        },
        { NODE_ENV: 'production' },
        () => clock,
      )
      expect(r).toMatchObject({ kind: 'unavailable', reason: 'circuit-open' })
    }
    expect(fillCount).toBe(1)

    // 冷却期满（60s）后自动重新探测并缓存健康页
    clock += 1
    const recovered = await mc.getOrFillHomeMicroCache(
      async () => {
        fillCount += 1
        return { status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }
      },
      { NODE_ENV: 'production' },
      () => clock,
    )
    expect(recovered.kind).toBe('miss')
    expect(fillCount).toBe(2)
    expect(mc.peekHomeMicroCache(() => clock).circuitOpen).toBe(false)

    // 失效也可立即复位熔断以便写后/修复后即刻探测
    clock += 16_000
    await mc.getOrFillHomeMicroCache(
      async () => ({
        status: 200,
        html: makeValidHtml({ extraScripts: '<script>window.__evil2=1</script>' }),
        contentType: 'text/html',
        setCookie: false,
      }),
      { NODE_ENV: 'production' },
      () => clock,
    )
    expect(mc.peekHomeMicroCache(() => clock).circuitOpen).toBe(true)
    mc.invalidateHomeMicroCache()
    expect(mc.peekHomeMicroCache(() => clock).circuitOpen).toBe(false)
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

describe('unavailable 全集熔断、零双渲染、可观测与自动恢复（返修先红后绿）', () => {
  it('manifest-unavailable（清单空/含非法哈希）首请求即熔断：0 次回环填充、清暖缓存、60s 短路后自动恢复', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    mc.resetHomeMicroCacheForTest()
    let clock = 3_000_000
    let fillCount = 0

    // 先预热一条健康缓存，确认 unavailable 到来时绝不继续共享旧条目
    const warm = await mc.getOrFillHomeMicroCache(
      async () => ({ status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }),
      { NODE_ENV: 'production' },
      () => clock,
    )
    expect(warm.kind).toBe('miss')
    expect(mc.peekHomeMicroCache(() => clock).hasEntry).toBe(true)

    mc.invalidateHomeMicroCache()
    for (const badManifest of [[], ['sha256-corrupted']]) {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const out = await mc.getOrFillHomeMicroCache(
        async () => {
          fillCount += 1
          return { status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }
        },
        { NODE_ENV: 'production' },
        () => clock,
        { manifestHashes: badManifest },
      )
      expect(out).toMatchObject({ kind: 'unavailable', reason: 'manifest-unavailable' })
      expect(fillCount).toBe(0)
      expect(mc.peekHomeMicroCache(() => clock).hasEntry).toBe(false)
      expect(mc.peekHomeMicroCache(() => clock).circuitOpen).toBe(true)
      expect(mc.peekHomeMicroCache(() => clock).circuitReason).toBe('manifest-unavailable')
      expect(warnSpy).toHaveBeenCalled()
      warnSpy.mockRestore()

      // 冷却期内 5 次请求全部短路，零回源填充
      clock += 30_000
      for (let i = 0; i < 5; i++) {
        const sc = await mc.getOrFillHomeMicroCache(
          async () => {
            fillCount += 1
            return { status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }
          },
          { NODE_ENV: 'production' },
          () => clock,
          { manifestHashes: badManifest },
        )
        expect(sc).toMatchObject({
          kind: 'unavailable',
          reason: 'circuit-open',
          circuitReason: 'manifest-unavailable',
        })
      }
      expect(fillCount).toBe(0)

      // 冷却到期 + 清单恢复 → 自动解除熔断并重新缓存
      clock += 30_000
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
      const recovered = await mc.getOrFillHomeMicroCache(
        async () => {
          fillCount += 1
          return { status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }
        },
        { NODE_ENV: 'production' },
        () => clock,
      )
      expect(recovered).toMatchObject({ kind: 'miss', recovered: true })
      expect(mc.peekHomeMicroCache(() => clock).circuitOpen).toBe(false)
      expect(mc.peekHomeMicroCache(() => clock).stats.circuitRecoveries).toBeGreaterThanOrEqual(1)
      expect(infoSpy).toHaveBeenCalled()
      infoSpy.mockRestore()
      fillCount = 0
      mc.invalidateHomeMicroCache()
    }
  })

  it('partial-script-unavailable（未闭合 <script / 部分脚本哈希无效）一律熔断不共享不双渲染', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    mc.resetHomeMicroCacheForTest()
    const clock = 4_000_000

    const unclosedHtml = `${makeValidHtml().replace('</body></html>', '')}<script>window.partial=1</body></html>`
    const inspected = await mc.inspectHomeHtml(unclosedHtml)
    expect(inspected.cacheable).toBe(false)
    expect(inspected.signals).toContain('partial-script-unavailable')

    let fillCount = 0
    const first = await mc.getOrFillHomeMicroCache(
      async () => {
        fillCount += 1
        return { status: 200, html: unclosedHtml, contentType: 'text/html', setCookie: false }
      },
      { NODE_ENV: 'production' },
      () => clock,
    )
    expect(first).toMatchObject({ kind: 'unavailable', reason: 'partial-script-unavailable' })
    expect(mc.peekHomeMicroCache(() => clock).circuitOpen).toBe(true)
    expect(mc.peekHomeMicroCache(() => clock).hasEntry).toBe(false)

    // 冷却期内短路不双渲染
    const sc = await mc.getOrFillHomeMicroCache(
      async () => {
        fillCount += 1
        return { status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }
      },
      { NODE_ENV: 'production' },
      () => clock + 10_000,
    )
    expect(sc).toMatchObject({ kind: 'unavailable', reason: 'circuit-open', circuitReason: 'partial-script-unavailable' })
    expect(fillCount).toBe(1)

    // 模拟部分脚本 hash 无效（第一段合法，第二段返回空串）
    mc.resetHomeMicroCacheForTest()
    let callIdx = 0
    const partialHash = await mc.getOrFillHomeMicroCache(
      async () => ({ status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }),
      { NODE_ENV: 'production' },
      () => clock,
      {
        hashFn: async () => {
          callIdx += 1
          return callIdx === 1 ? PREPAINT_SCRIPT_HASHES[0]! : 'bad-hash'
        },
      },
    )
    expect(partialHash).toMatchObject({ kind: 'unavailable', reason: 'partial-script-unavailable' })
    expect(mc.peekHomeMicroCache(() => clock).circuitOpen).toBe(true)
  })

  it('hash-failed（WebCrypto 抛错）不崩溃并立即熔断，恢复后自动解除', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    mc.resetHomeMicroCacheForTest()
    let clock = 5_000_000
    let fillCount = 0

    const out = await mc.getOrFillHomeMicroCache(
      async () => {
        fillCount += 1
        return { status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }
      },
      { NODE_ENV: 'production' },
      () => clock,
      {
        hashFn: async () => {
          throw new Error('subtle digest secret=user-token-xyz')
        },
      },
    )
    expect(out).toMatchObject({ kind: 'unavailable', reason: 'hash-failed' })
    expect(mc.peekHomeMicroCache(() => clock).circuitOpen).toBe(true)
    expect(mc.peekHomeMicroCache(() => clock).circuitReason).toBe('hash-failed')

    // 冷却期短路不双渲染
    const sc = await mc.getOrFillHomeMicroCache(
      async () => {
        fillCount += 1
        return { status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }
      },
      { NODE_ENV: 'production' },
      () => clock + 5_000,
    )
    expect(sc).toMatchObject({ kind: 'unavailable', reason: 'circuit-open', circuitReason: 'hash-failed' })
    expect(fillCount).toBe(1)

    // 冷却到期后恢复
    clock += 60_000
    const recovered = await mc.getOrFillHomeMicroCache(
      async () => {
        fillCount += 1
        return { status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }
      },
      { NODE_ENV: 'production' },
      () => clock,
    )
    expect(recovered).toMatchObject({ kind: 'miss', recovered: true })
    expect(fillCount).toBe(2)
  })

  it('fill-failed / status-502 / set-cookie / non-html / fill-timeout / csp-too-large 逐场景一律熔断清缓存', async () => {
    const mc = await import('../src/lib/home-micro-cache')
    const cases: Array<{
      name: string
      expectedReason: string
      fill: () => Promise<{ status: number; html: string; contentType: string | null; setCookie: boolean } | null>
      extraEnv?: Record<string, string>
    }> = [
      { name: 'fill-null', expectedReason: 'fill-failed', fill: async () => null },
      { name: 'fill-throw', expectedReason: 'fill-failed', fill: async () => { throw new Error('boom secret=abc') } },
      { name: 'fill-timeout-abort', expectedReason: 'fill-timeout', fill: async () => { const err = new Error('timeout'); err.name = 'AbortError'; throw err } },
      { name: 'status-502', expectedReason: 'status-502', fill: async () => ({ status: 502, html: makeValidHtml(), contentType: 'text/html', setCookie: false }) },
      { name: 'set-cookie', expectedReason: 'set-cookie', fill: async () => ({ status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: true }) },
      { name: 'non-html', expectedReason: 'non-html', fill: async () => ({ status: 200, html: '{"ok":true}', contentType: 'application/json', setCookie: false }) },
      {
        name: 'csp-too-large',
        expectedReason: 'csp-too-large',
        fill: async () => ({ status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }),
        extraEnv: { NAVHUB_CSP_REPORT_URI: `https://csp.example/${'r'.repeat(9000)}` },
      },
    ]

    let clock = 6_000_000
    for (const c of cases) {
      mc.resetHomeMicroCacheForTest()
      // 预热健康条目，验证 unavailable 到来时不继续共享旧缓存
      await mc.getOrFillHomeMicroCache(
        async () => ({ status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }),
        { NODE_ENV: 'production' },
        () => clock,
      )
      mc.invalidateHomeMicroCache()
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      let calls = 0
      const out = await mc.getOrFillHomeMicroCache(
        async () => {
          calls += 1
          return c.fill()
        },
        { NODE_ENV: 'production', ...c.extraEnv },
        () => clock,
      )
      expect(out, c.name).toMatchObject({ kind: 'unavailable', reason: c.expectedReason })
      expect(mc.peekHomeMicroCache(() => clock).circuitOpen, c.name).toBe(true)
      expect(mc.peekHomeMicroCache(() => clock).hasEntry, c.name).toBe(false)
      const logLine = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n')
      expect(logLine, c.name).not.toContain('secret=abc')
      warnSpy.mockRestore()

      // 冷却期内不再回源双渲染
      const sc = await mc.getOrFillHomeMicroCache(
        async () => {
          calls += 1
          return { status: 200, html: makeValidHtml(), contentType: 'text/html', setCookie: false }
        },
        { NODE_ENV: 'production' },
        () => clock + 1_000,
      )
      expect(sc, c.name).toMatchObject({
        kind: 'unavailable',
        reason: 'circuit-open',
        circuitReason: c.expectedReason,
      })
      expect(calls, c.name).toBe(1)
      clock += 70_000
    }
  })

  it('proxy 遇到等待超时立即中止填充并打开熔断；响应头可观测且零泄漏用户数据、严守 private/no-store + nonce CSP', async () => {
    vi.useFakeTimers()
    try {
      vi.stubEnv('NODE_ENV', 'production')
      const mc = await import('../src/lib/home-micro-cache')
      mc.resetHomeMicroCacheForTest()

      let fetchCalls = 0
      let abortedCount = 0
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: unknown, init?: RequestInit) => {
          fetchCalls += 1
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              abortedCount += 1
              const err = new Error('aborted')
              err.name = 'AbortError'
              reject(err)
            })
          })
        }),
      )

      const firstPromise = proxy(makeReq('/?utm_source=leak-check-xyz'))
      await vi.advanceTimersByTimeAsync(mc.HOME_MICRO_CACHE_FILL_WAIT_MS + 10)
      const first = await firstPromise

      expect(first.headers.get('x-home-cache')).toBe('BYPASS-fill-timeout')
      expect(first.headers.get('x-home-cache-circuit')).toBe('open')
      expect(first.headers.get('x-home-cache-circuit-reason')).toBe('fill-timeout')
      expect(first.headers.get('cache-control')).toBe(mc.HOME_CACHE_PRIVATE_NO_STORE_CC)
      expect(first.headers.get('vary')).toContain('Cookie')
      const firstCsp = first.headers.get('content-security-policy') ?? ''
      const firstScriptSrc = firstCsp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src ')) ?? ''
      expect(firstScriptSrc).toMatch(/'nonce-[^']+'/)
      expect(firstScriptSrc).not.toContain("'unsafe-inline'")
      expect(firstScriptSrc).not.toContain("'strict-dynamic'")
      expect(firstScriptSrc).not.toContain("'unsafe-eval'")
      expect(abortedCount).toBe(1)
      // 响应诊断头绝不泄漏 query
      expect(first.headers.get('x-home-cache-circuit-reason')).not.toContain('leak-check-xyz')
      expect(first.headers.get('x-home-cache')).not.toContain('leak-check-xyz')

      // 冷却期内下一请求立即短路，不发起第二次 loopback 填充
      const second = await proxy(makeReq('/?tag=noise'))
      expect(second.headers.get('x-home-cache')).toBe('BYPASS-circuit-open')
      expect(second.headers.get('x-home-cache-circuit')).toBe('open')
      expect(second.headers.get('x-home-cache-circuit-reason')).toBe('fill-timeout')
      expect(second.headers.get('cache-control')).toBe(mc.HOME_CACHE_PRIVATE_NO_STORE_CC)
      expect(fetchCalls).toBe(1)

      // 冷却到期且上游恢复 → 自动解除熔断并带 x-home-cache-circuit: recovered
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          fetchCalls += 1
          return new Response(makeValidHtml(), {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          })
        }),
      )
      await vi.advanceTimersByTimeAsync(mc.HOME_MICRO_CACHE_UNKNOWN_SCRIPT_COOLDOWN_MS + 10)
      const recovered = await proxy(makeReq('/'))
      expect(recovered.headers.get('x-home-cache')).toBe('MISS')
      expect(recovered.headers.get('x-home-cache-circuit')).toBe('recovered')
      expect(recovered.headers.get('x-home-cache-circuit-reason')).toBeNull()
      expect(recovered.headers.get('cache-control')).toBe(mc.HOME_CACHE_HIT_CC)
      expect(fetchCalls).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
