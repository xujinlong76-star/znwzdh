/**
 * CSP 微缓存进程内直调守卫（零 127.0.0.1 监听，CI 通用）。
 *
 * 将原本依赖回环端口的隔离补证脚本改造为进程内直调 `proxy(NextRequest)` +
 * `home-micro-cache` / `csp-policy` / `degrade` 模块的 CI 可跑守卫，覆盖三项核心证据：
 *   1. CSP hash 一致性：响应 `script-src` 与 HTML 全部可执行内联脚本实算 sha256 逐一匹配、
 *      `application/ld+json` 合法且不占 `script-src`、无弱化令牌、非 `script-src` 三档同源、
 *      伪造内部头剥离、内部填充通道与 `manifest-unavailable` 前置熔断；
 *   2. 15s 微缓存命中/失效/旁路/熔断/载荷实测：`MISS → HIT`、非敏感 query 合并、`HEAD` 空体、
 *      Cookie/Authorization/反代身份头/RSC/敏感 query 旁路、逃生门零侵入、14.999s/15.000s TTL、
 *      `invalidateHomeMicroCache()` 与在途旧填充防覆盖、`hub` 路由写失效接线、未知内联脚本
 *      60s 熔断零双渲染与自动恢复、identity/gzip/br 字节与进程内命中延迟统计；
 *   3. 降级页不缓存：冷态 `degradedCatalog` / 降级横幅 / `low-volume` / `truncated` 均拒缓存且
 *      重复请求重新回源；暖态降级返回 `STALE-GOOD` 且不续命；健康恢复后立即 `MISS → HIT`。
 *
 * 不依赖任何 TCP 端口，不修改产品代码；源码在 `apps/web-overlay/test/`，须逐字节镜像至 `apps/web/test/`。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import proxy from '../src/proxy'
import { PREPAINT_SCRIPT_HASHES } from '../src/lib/csp-script-hashes'
import { buildThemePrepaintScript } from '../src/lib/theme-bootstrap'
import { DENSITY_PREPAINT_SCRIPT } from '../src/lib/density-bootstrap'
import { FONT_SIZE_PREPAINT_SCRIPT } from '../src/lib/font-size'
import { ELDER_MODE_PREPAINT_SCRIPT } from '../src/lib/elder-mode'
import { HIGH_CONTRAST_PREPAINT_SCRIPT } from '../src/lib/high-contrast'
import { PLUGIN_SHIELD_SCRIPT } from '../src/lib/plugin-shield-script'
import { HTML_LANG_PREPAINT_SCRIPT } from '../src/lib/html-lang-prepaint'
import {
  buildCspDirectives,
  buildCspDirectivesForMode,
} from '../src/lib/csp-policy'
import { HOME_DEGRADED_CATALOG_MESSAGE } from '../src/lib/degrade'
import {
  HOME_CACHE_HIT_CC,
  HOME_CACHE_PRIVATE_NO_STORE_CC,
  HOME_CACHE_VARY,
  HOME_MICRO_CACHE_TTL_MS,
  HOME_MICRO_CACHE_UNKNOWN_SCRIPT_COOLDOWN_MS,
  getOrFillHomeMicroCache,
  homeFillToken,
  invalidateHomeMicroCache,
  peekHomeMicroCache,
  resetHomeMicroCacheForTest,
} from '../src/lib/home-micro-cache'

const BASE = 'https://www.58q8.com'
const OVERLAY_ROOT = resolve(process.cwd(), 'apps/web-overlay')
const NONCE_RE = /'nonce-([^']+)'/

const ALL_PREPAINT_SCRIPTS = [
  HTML_LANG_PREPAINT_SCRIPT,
  buildThemePrepaintScript('light'),
  buildThemePrepaintScript('dark'),
  buildThemePrepaintScript('system'),
  DENSITY_PREPAINT_SCRIPT,
  FONT_SIZE_PREPAINT_SCRIPT,
  ELDER_MODE_PREPAINT_SCRIPT,
  HIGH_CONTRAST_PREPAINT_SCRIPT,
  PLUGIN_SHIELD_SCRIPT,
]

const DEV_SW_CLEANUP_SCRIPT = `(function(){if(typeof window==='undefined')return;if(window.location.hostname!=='localhost'&&window.location.hostname!=='127.0.0.1')return;if('serviceWorker' in navigator){navigator.serviceWorker.getRegistrations().then(function(regs){for(var i=0;i<regs.length;i++)regs[i].unregister();}).catch(function(){});}if('caches' in window){caches.keys().then(function(keys){for(var j=0;j<keys.length;j++)caches.delete(keys[j]);}).catch(function(){});}})();`
const GA_CONFIG_SCRIPT = `window.dataLayer = window.dataLayer || []; function gtag(){dataLayer.push(arguments);} gtag('js', new Date()); gtag('config', 'G-ABCDE12345');`

function makeRealisticHtml(opts?: {
  extraScripts?: string
  bodyPad?: number
  degradedFlag?: boolean
  degradedBanner?: boolean
  truncated?: boolean
  nonceAttr?: boolean
  includeAllPrepaints?: boolean
  ldJson?: string
}): string {
  const prepaints = opts?.includeAllPrepaints
    ? ALL_PREPAINT_SCRIPTS.map((s) => `<script>${s}</script>`).join('')
    : `<script${opts?.nonceAttr ? ' nonce="leaked123"' : ''}>${buildThemePrepaintScript('light')}</script>`
  const ld =
    opts?.ldJson ??
    '{"@context":"https://schema.org","@type":"WebSite","name":"58q8","url":"https://www.58q8.com/"}'
  const pad = 'x'.repeat(Math.max(0, opts?.bodyPad ?? 600_000))
  const degradedFlag = opts?.degradedFlag ? '\\"degradedCatalog\\":true,' : '\\"degradedCatalog\\":false,'
  const degradedBanner = opts?.degradedBanner ? `<p>${HOME_DEGRADED_CATALOG_MESSAGE}</p>` : ''
  const close = opts?.truncated ? '' : '</body></html>'
  return [
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">',
    prepaints,
    `<script type="application/ld+json">${ld}</script>`,
    '</head><body><main id="main-content">',
    degradedBanner,
    `<div data-pad="${pad}"></div></main>`,
    `<script>(self.__next_f=self.__next_f||[]).push([1,"{${degradedFlag}\\"totalCount\\":1649,\\"ok\\":true}"])</script>`,
    '<script>$RC("B:0","S:0")</script>',
    `<script>${GA_CONFIG_SCRIPT}</script>`,
    `<script id="dev-sw-cache-cleanup">${DEV_SW_CLEANUP_SCRIPT}</script>`,
    opts?.extraScripts ?? '',
    close,
  ].join('')
}

function makeReq(
  path: string,
  init?: { method?: string; headers?: Record<string, string> },
): NextRequest {
  return new NextRequest(new URL(path, BASE), {
    method: init?.method ?? 'GET',
    headers: { accept: 'text/html', ...init?.headers },
  })
}

function scriptSrcOf(res: Response): string {
  const csp =
    res.headers.get('content-security-policy') ??
    res.headers.get('content-security-policy-report-only') ??
    ''
  return (
    csp
      .split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith('script-src ')) ?? ''
  )
}

function sha256Base64(body: string): string {
  return `sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}`
}

function auditInlineScripts(html: string, scriptSrc: string) {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script[^>]*>/gi
  let m: RegExpExecArray | null
  let totalInline = 0
  let ldJsonCount = 0
  let ldJsonInvalid = 0
  let execInlineCount = 0
  const missingHashes: string[] = []
  const ldJsonLeakedIntoCsp: string[] = []
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1] ?? ''
    if (/\bsrc\s*=/i.test(attrs)) continue
    totalInline += 1
    const body = m[2] ?? ''
    const typeMatch = /\btype\s*=\s*"([^"]*)"/i.exec(attrs) ?? /\btype\s*=\s*'([^']*)'/i.exec(attrs)
    const lowerType = (typeMatch?.[1] ?? '').trim().toLowerCase()
    const hash = sha256Base64(body)
    if (lowerType === 'application/ld+json') {
      ldJsonCount += 1
      try {
        JSON.parse(body)
      } catch {
        ldJsonInvalid += 1
      }
      if (scriptSrc.includes(`'${hash}'`)) ldJsonLeakedIntoCsp.push(hash)
      continue
    }
    execInlineCount += 1
    if (!scriptSrc.includes(`'${hash}'`)) missingHashes.push(hash)
  }
  return { totalInline, ldJsonCount, ldJsonInvalid, execInlineCount, missingHashes, ldJsonLeakedIntoCsp }
}

function assertPrivateNoStore(res: Response) {
  const cc = (res.headers.get('cache-control') ?? '').toLowerCase()
  expect(cc).toBe(HOME_CACHE_PRIVATE_NO_STORE_CC)
  expect(cc).toContain('private')
  expect(cc).toContain('no-store')
  expect(cc).not.toContain('public')
  expect(cc).not.toContain('s-maxage')
  const vary = res.headers.get('vary') ?? ''
  expect(vary).toBe(HOME_CACHE_VARY)
  expect(vary).toContain('Cookie')
  expect(vary).toContain('RSC')
}

function assertNoWeakScriptTokens(scriptSrc: string) {
  expect(scriptSrc.startsWith('script-src ')).toBe(true)
  expect(scriptSrc).not.toContain("'unsafe-inline'")
  expect(scriptSrc).not.toContain("'strict-dynamic'")
  expect(scriptSrc).not.toContain("'unsafe-eval'")
}

function summarizeMs(samples: number[]) {
  const s = [...samples].sort((a, b) => a - b)
  const pick = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]
  const mean = s.reduce((a, b) => a + b, 0) / s.length
  return {
    count: s.length,
    min: Number(s[0].toFixed(3)),
    p50: Number(pick(0.5).toFixed(3)),
    p95: Number(pick(0.95).toFixed(3)),
    max: Number(s[s.length - 1].toFixed(3)),
    mean: Number(mean.toFixed(3)),
  }
}

beforeEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  resetHomeMicroCacheForTest()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('CSP 微缓存进程内直调守卫（零 127.0.0.1 监听）', () => {
  it('① CSP hash 一致性：全量预绘与运行时内联脚本实算 sha256 100% 命中、ld+json 不占策略、三档非 script-src 逐字一致', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const html = makeRealisticHtml({ includeAllPrepaints: true })
    let fillCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        fillCalls += 1
        const urlStr = String(input)
        expect(urlStr).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
        const h = new Headers(init?.headers)
        expect(h.get('x-csp-mode')).toBe('hash')
        expect(h.get('x-home-fill-token')).toBe(homeFillToken())
        return new Response(html, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      }),
    )

    const res = await proxy(makeReq('/'))
    expect(res.status).toBe(200)
    expect(fillCalls).toBe(1)
    expect(res.headers.get('x-home-cache')).toBe('MISS')
    expect(res.headers.get('x-home-cache-query')).toBe('canonical')
    expect(res.headers.get('x-home-cache-circuit')).toBe('closed')
    assertPrivateNoStore(res)

    const scriptSrc = scriptSrcOf(res)
    assertNoWeakScriptTokens(scriptSrc)
    expect(scriptSrc).not.toContain('nonce-')

    // 编译期 9 个预绘脚本常量均须与 PREPAINT_SCRIPT_HASHES 一致并写入策略
    const computedPrepaints = ALL_PREPAINT_SCRIPTS.map(sha256Base64)
    expect(new Set(computedPrepaints)).toEqual(new Set(PREPAINT_SCRIPT_HASHES))
    for (const ph of PREPAINT_SCRIPT_HASHES) {
      expect(scriptSrc).toContain(`'${ph}'`)
    }

    // 用 node:crypto 逐段复算响应体全部内联脚本
    const body = await res.text()
    const audit = auditInlineScripts(body, scriptSrc)
    expect(audit.execInlineCount).toBe(13) // 9 prepaint + flight + $RC + GA + dev-sw-cleanup
    expect(audit.ldJsonCount).toBe(1)
    expect(audit.ldJsonInvalid).toBe(0)
    expect(audit.missingHashes).toEqual([])
    expect(audit.ldJsonLeakedIntoCsp).toEqual([])

    // 非 script-src 指令在 hash / nonce / transition 三档逐字一致
    const stripScript = (s: string) =>
      s
        .split(';')
        .map((d) => d.trim())
        .filter((d) => !d.startsWith('script-src'))
        .join('; ')
    const hashPolicy = buildCspDirectivesForMode({ kind: 'hash', hashes: [sha256Base64(GA_CONFIG_SCRIPT)] })
    expect(stripScript(hashPolicy)).toBe(stripScript(buildCspDirectives('rand-nonce')))
    expect(stripScript(hashPolicy)).toBe(stripScript(buildCspDirectives()))

    // 伪造内部头在 /sites 与 / 均被无条件剥离
    const forgedSites = await proxy(
      makeReq('/sites', {
        headers: {
          'x-csp-mode': 'hash',
          'x-home-fill-token': 'forged-token',
          'x-nonce': 'forged-nonce',
        },
      }),
    )
    const forgedNonce = NONCE_RE.exec(scriptSrcOf(forgedSites))?.[1] ?? ''
    expect(forgedNonce).toBeTruthy()
    expect(forgedNonce).not.toBe('forged-nonce')
    expect(forgedSites.headers.get('x-middleware-request-x-csp-mode')).toBeNull()
    expect(forgedSites.headers.get('x-middleware-request-x-home-fill-token')).toBeNull()

    // 合法进程内填充令牌通路：保留 x-csp-mode: hash、剥离 cookie/auth/token 并锁中文 lang
    const internalFill = await proxy(
      makeReq('/', {
        headers: {
          cookie: 'better-auth.session_token=must-strip',
          authorization: 'Bearer must-strip',
          'x-csp-mode': 'hash',
          'x-home-fill-token': homeFillToken(),
        },
      }),
    )
    expect(internalFill.headers.get('x-middleware-request-x-csp-mode')).toBe('hash')
    expect(internalFill.headers.get('x-middleware-request-x-home-fill-token')).toBeNull()
    expect(internalFill.headers.get('x-middleware-request-cookie')).toBeNull()
    expect(internalFill.headers.get('x-middleware-request-authorization')).toBeNull()
    expect(internalFill.headers.get('x-middleware-request-x-navhub-html-lang')).toBe('zh-CN')

    // 非法预绘哈希清单 → 首请求前置熔断（零回环填充）
    resetHomeMicroCacheForTest()
    let manifestFillCalls = 0
    const badManifest = await getOrFillHomeMicroCache(
      async () => {
        manifestFillCalls += 1
        return { status: 200, html, contentType: 'text/html; charset=utf-8', setCookie: false }
      },
      { NODE_ENV: 'production' },
      () => 1_000,
      { manifestHashes: [] },
    )
    expect(badManifest).toMatchObject({ kind: 'unavailable', reason: 'manifest-unavailable' })
    expect(manifestFillCalls).toBe(0)

    console.info(
      `[csp-inprocess-metrics] ${JSON.stringify({
        section: 'csp-hash-consistency',
        prepaintHashes: PREPAINT_SCRIPT_HASHES.length,
        totalInline: audit.totalInline,
        execInlineCount: audit.execInlineCount,
        ldJsonCount: audit.ldJsonCount,
        ldJsonInvalid: audit.ldJsonInvalid,
        missingHashes: audit.missingHashes.length,
        ldJsonLeakedIntoCsp: audit.ldJsonLeakedIntoCsp.length,
        manifestPreflightFillCalls: manifestFillCalls,
        cspBytes: Buffer.byteLength(res.headers.get('content-security-policy') ?? '', 'utf8'),
      })}`,
    )
  })

  it('② 15s 微缓存命中/失效/合并/旁路/逃生门/未知脚本 60s 熔断 + 载荷与延迟统计', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const html = makeRealisticHtml({ includeAllPrepaints: true })
    const rawBuf = Buffer.from(html, 'utf8')
    const gzipBuf = gzipSync(rawBuf)
    const brBuf = brotliCompressSync(rawBuf)

    let fillCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        fillCalls += 1
        return new Response(html, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      }),
    )

    // Cold MISS → Warm HIT → Coalesced query → HEAD
    const rCold = await proxy(makeReq('/'))
    const rWarm = await proxy(makeReq('/'))
    const rCoal = await proxy(makeReq('/?utm_source=ci-proof&pricing=free&facet_rand=98765'))
    const rHead = await proxy(makeReq('/', { method: 'HEAD' }))
    const coldBody = await rCold.text()
    const warmBody = await rWarm.text()

    expect(fillCalls).toBe(1)
    expect(rCold.headers.get('x-home-cache')).toBe('MISS')
    expect(rWarm.headers.get('x-home-cache')).toBe('HIT')
    expect(rCoal.headers.get('x-home-cache')).toBe('HIT')
    expect(rCoal.headers.get('x-home-cache-query')).toBe('coalesced')
    expect(rHead.headers.get('x-home-cache')).toBe('HIT')
    expect((await rHead.text()).length).toBe(0)
    expect(rWarm.headers.get('content-security-policy')).toBe(rCold.headers.get('content-security-policy'))
    expect(warmBody).toBe(coldBody)
    for (const r of [rCold, rWarm, rCoal, rHead]) {
      assertPrivateNoStore(r)
    }

    // 10 次连续进程内 HIT 耗时采样
    const hitSamples: number[] = []
    for (let i = 0; i < 10; i += 1) {
      const t0 = performance.now()
      const rh = await proxy(makeReq('/'))
      await rh.text()
      hitSamples.push(performance.now() - t0)
      expect(rh.headers.get('x-home-cache')).toBe('HIT')
    }
    expect(fillCalls).toBe(1)

    // Cookie / Authorization / 反代身份头 / RSC / 敏感 query 全部旁路且独立随机 nonce
    const bypassCases = [
      makeReq('/', { headers: { cookie: 'better-auth.session_token=proof-a' } }),
      makeReq('/', { headers: { cookie: 'better-auth.session_token=proof-b' } }),
      makeReq('/', { headers: { cookie: 'nav_view_mode=compact' } }),
      makeReq('/', { headers: { authorization: 'Bearer proof-token' } }),
      makeReq('/', { headers: { 'x-forwarded-user': 'alice' } }),
      makeReq('/', { headers: { rsc: '1' } }),
      makeReq('/?preview=1'),
    ]
    const nonces: string[] = []
    for (const req of bypassCases) {
      const br = await proxy(req)
      expect(br.headers.get('x-home-cache')).toBeNull()
      assertPrivateNoStore(br)
      const ss = scriptSrcOf(br)
      assertNoWeakScriptTokens(ss)
      const nonce = NONCE_RE.exec(ss)?.[1] ?? ''
      expect(nonce).toBeTruthy()
      nonces.push(nonce)
    }
    expect(nonces[0]).not.toBe(nonces[1])
    expect(fillCalls).toBe(1)

    // 逃生门关闭态与非 production 态零侵入
    vi.stubEnv('NAVHUB_HOME_MICRO_CACHE', '0')
    const rDisabled = await proxy(makeReq('/'))
    expect(rDisabled.headers.get('x-home-cache')).toBeNull()
    expect(rDisabled.headers.get('cache-control')).toBeNull()
    expect(rDisabled.headers.get('vary')).toBeNull()
    vi.stubEnv('NAVHUB_HOME_MICRO_CACHE', '1')
    vi.stubEnv('NODE_ENV', 'development')
    const rDev = await proxy(makeReq('/'))
    expect(rDev.headers.get('x-home-cache')).toBeNull()
    expect(rDev.headers.get('cache-control')).toBeNull()
    expect(rDev.headers.get('vary')).toBeNull()
    vi.stubEnv('NODE_ENV', 'production')

    // 15s TTL 边界 + 显式失效 + 在途旧填充防回写
    resetHomeMicroCacheForTest()
    let clock = 5_000_000
    let ttlFills = 0
    const fillHealthy = async () => {
      ttlFills += 1
      return { status: 200, html, contentType: 'text/html; charset=utf-8', setCookie: false }
    }
    expect((await getOrFillHomeMicroCache(fillHealthy, { NODE_ENV: 'production' }, () => clock)).kind).toBe('miss')
    expect(ttlFills).toBe(1)
    clock += HOME_MICRO_CACHE_TTL_MS - 1
    expect((await getOrFillHomeMicroCache(fillHealthy, { NODE_ENV: 'production' }, () => clock)).kind).toBe('hit')
    expect(ttlFills).toBe(1)
    clock += 1
    expect((await getOrFillHomeMicroCache(fillHealthy, { NODE_ENV: 'production' }, () => clock)).kind).toBe('miss')
    expect(ttlFills).toBe(2)

    // 在途填充期间调用 invalidateHomeMicroCache() → generation 递增、旧结果不得回写
    let resolveSlow!: (v: { status: number; html: string; contentType: string; setCookie: boolean }) => void
    const slowPromise = getOrFillHomeMicroCache(
      () =>
        new Promise((res) => {
          ttlFills += 1
          resolveSlow = res
        }),
      { NODE_ENV: 'production' },
      () => clock + 20_000,
    )
    invalidateHomeMicroCache()
    resolveSlow({ status: 200, html, contentType: 'text/html; charset=utf-8', setCookie: false })
    await slowPromise
    expect(peekHomeMicroCache(() => clock + 20_000).dirty).toBe(true)

    // 未知内联脚本 → 60s 负缓存熔断（零双渲染 + 诊断头零泄漏 + 到期自动恢复）
    vi.useFakeTimers()
    resetHomeMicroCacheForTest()
    let unknownFills = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        unknownFills += 1
        return new Response(makeRealisticHtml({ extraScripts: '<script>window.__unknown_probe=1;</script>' }), {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      }),
    )
    const u1 = await proxy(makeReq('/?utm_source=probe-leak-sentinel'))
    const u2 = await proxy(makeReq('/?tag=probe-short-circuit'))
    expect(u1.headers.get('x-home-cache')).toBe('BYPASS-unknown-inline-script')
    expect(u1.headers.get('x-home-cache-circuit')).toBe('open')
    expect(u1.headers.get('x-home-cache-circuit-reason')).toBe('unknown-inline-script')
    expect(u1.headers.get('x-home-cache-circuit-reason')).not.toContain('probe-leak-sentinel')
    expect(u1.headers.get('x-home-cache')).not.toContain('probe-leak-sentinel')
    expect(u2.headers.get('x-home-cache')).toBe('BYPASS-circuit-open')
    expect(u2.headers.get('x-home-cache-circuit')).toBe('open')
    expect(u2.headers.get('x-home-cache-circuit-reason')).toBe('unknown-inline-script')
    assertPrivateNoStore(u1)
    assertPrivateNoStore(u2)
    expect(NONCE_RE.exec(scriptSrcOf(u1))?.[1]).not.toBe(NONCE_RE.exec(scriptSrcOf(u2))?.[1])
    expect(unknownFills).toBe(1)

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        unknownFills += 1
        return new Response(html, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      }),
    )
    await vi.advanceTimersByTimeAsync(HOME_MICRO_CACHE_UNKNOWN_SCRIPT_COOLDOWN_MS + 10)
    const uRec = await proxy(makeReq('/'))
    expect(uRec.headers.get('x-home-cache')).toBe('MISS')
    expect(uRec.headers.get('x-home-cache-circuit')).toBe('recovered')
    expect(uRec.headers.get('cache-control')).toBe(HOME_CACHE_HIT_CC)
    expect(unknownFills).toBe(2)

    // 写路径失效结构化接线守卫（hub 代理与 github 门面）
    const hubSrc = readFileSync(resolve(OVERLAY_ROOT, 'src/app/api/hub/[...path]/route.ts'), 'utf8')
    const ghSrc = readFileSync(resolve(OVERLAY_ROOT, 'src/lib/github.ts'), 'utf8')
    const importRe = /import\s+\{[^}]*\binvalidateHomeMicroCache\b[^}]*\}\s+from\s+['"]@\/lib\/home-micro-cache['"]/
    const callRe = /\binvalidateHomeMicroCache\s*\(\s*\)/
    expect(hubSrc).toMatch(importRe)
    expect(hubSrc).toMatch(callRe)
    expect(ghSrc).toMatch(importRe)
    expect(ghSrc).toMatch(callRe)

    console.info(
      `[csp-inprocess-metrics] ${JSON.stringify({
        section: 'microcache-15s-and-circuit',
        ttlMs: HOME_MICRO_CACHE_TTL_MS,
        cooldownMs: HOME_MICRO_CACHE_UNKNOWN_SCRIPT_COOLDOWN_MS,
        fillCallsForColdWarmCoalHead10Hits7Bypasses: fillCalls,
        ttlBoundaryFills: ttlFills,
        unknownScriptCircuitFills: unknownFills,
        payloadBytes: {
          identity: rawBuf.length,
          gzip: gzipBuf.length,
          br: brBuf.length,
        },
        inProcessHitMs: summarizeMs(hitSamples),
      })}`,
    )
  })

  it('③ 降级页不缓存：冷态四类降级逐次拒缓存、暖态 STALE-GOOD 不续命、健康恢复立即入缓存', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const healthyHtml = makeRealisticHtml({ includeAllPrepaints: true })
    const scenarios: Array<{ label: string; expectedState: string; html: string }> = [
      { label: 'degraded-catalog', expectedState: 'BYPASS-degraded-catalog', html: makeRealisticHtml({ degradedFlag: true }) },
      { label: 'degraded-banner', expectedState: 'BYPASS-degraded-banner', html: makeRealisticHtml({ degradedBanner: true }) },
      { label: 'low-volume', expectedState: 'BYPASS-low-volume', html: makeRealisticHtml({ bodyPad: 1000 }) },
      { label: 'truncated', expectedState: 'BYPASS-truncated', html: makeRealisticHtml({ truncated: true }) },
    ]

    const observed: Array<{ label: string; firstState: string | null; secondState: string | null; fills: number }> = []
    for (const s of scenarios) {
      resetHomeMicroCacheForTest()
      let fills = 0
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          fills += 1
          return new Response(s.html, {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          })
        }),
      )
      const r1 = await proxy(makeReq('/'))
      const r2 = await proxy(makeReq('/'))
      expect(r1.headers.get('x-home-cache'), s.label).toBe(s.expectedState)
      expect(r2.headers.get('x-home-cache'), s.label).toBe(s.expectedState)
      assertPrivateNoStore(r1)
      assertPrivateNoStore(r2)
      assertNoWeakScriptTokens(scriptSrcOf(r1))
      expect(fills, s.label).toBe(2) // 连续两次都回源 = 降级页绝未入缓存
      expect(peekHomeMicroCache().hasEntry, s.label).toBe(false)
      observed.push({
        label: s.label,
        firstState: r1.headers.get('x-home-cache'),
        secondState: r2.headers.get('x-home-cache'),
        fills,
      })
    }

    // 健康恢复 → 立即入缓存（MISS → HIT），且暖态遭遇降级回 STALE-GOOD、到期不续命
    resetHomeMicroCacheForTest()
    const clock = 8_000_000
    let recoveryFills = 0
    const healthy = await getOrFillHomeMicroCache(
      async () => {
        recoveryFills += 1
        return { status: 200, html: healthyHtml, contentType: 'text/html; charset=utf-8', setCookie: false }
      },
      { NODE_ENV: 'production' },
      () => clock,
    )
    expect(healthy.kind).toBe('miss')
    expect((await getOrFillHomeMicroCache(async () => null, { NODE_ENV: 'production' }, () => clock + 1_000)).kind).toBe('hit')
    invalidateHomeMicroCache()
    const stale = await getOrFillHomeMicroCache(
      async () => {
        recoveryFills += 1
        return { status: 200, html: makeRealisticHtml({ degradedFlag: true }), contentType: 'text/html; charset=utf-8', setCookie: false }
      },
      { NODE_ENV: 'production' },
      () => clock + 14_999,
    )
    expect(stale.kind).toBe('stale-good')
    const expiredBad = await getOrFillHomeMicroCache(
      async () => {
        recoveryFills += 1
        return { status: 200, html: makeRealisticHtml({ degradedBanner: true }), contentType: 'text/html; charset=utf-8', setCookie: false }
      },
      { NODE_ENV: 'production' },
      () => clock + HOME_MICRO_CACHE_TTL_MS,
    )
    expect(expiredBad.kind).toBe('rejected')

    console.info(
      `[csp-inprocess-metrics] ${JSON.stringify({
        section: 'degraded-non-caching',
        scenarios: observed,
        warmStaleGoodThenExpiredRejectFills: recoveryFills,
      })}`,
    )
  })
})
