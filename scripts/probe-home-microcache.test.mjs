import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * probe-home-microcache 防回归（2026-12-26 真栈探针实测 bug + 四旅程补证升级）：
 * 1) 7 处 scriptSrcOf 调用误传 fetch Response 而非 res.headers，实跑
 *    `headers.get is not a function`，探针恒 FAIL 且掩盖真结果；
 * 2) 四旅程升级：新增 --expect-degraded（降级拒缓存，区别于 HIT/MISS/circuit-open）、
 *    真实 payload 字节（identity/gzip/br + cspHeaderBytes）、内联脚本 sha256 逐段审计
 *    （含未命中脚本前缀采样）、--dump-headers 线协议快照与 --screenshot-dir 参数解析。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = resolve(HERE, 'probe-home-microcache.mjs')

function sha256Token(body) {
  return `sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}`
}

describe('probe-home-microcache scriptSrcOf 传参', () => {
  it('全部调用传 .headers，无裸 Response 标识符调用', () => {
    const src = readFileSync(SCRIPT, 'utf8')
    const callLines = src
      .split('\n')
      .filter((l) => l.includes('scriptSrcOf(') && !l.includes('function scriptSrcOf'))
      .filter((l) => !l.includes('probe-guard-allow'))
    const headerCalls = callLines.filter((l) => /scriptSrcOf\([A-Za-z_$][\w$]*\.headers\)/.test(l))
    // unavailable×2 + degraded×2 + 匿名 + cookie×2 + 旁路循环 + 伪造头 = ≥9 处 CSP 断言
    expect(headerCalls.length).toBeGreaterThanOrEqual(7)
    const bareCalls = callLines.filter((l) =>
      /scriptSrcOf\((r1|r2|rc1|rc2|ra|rs|rq|rf|res)\)/.test(l),
    )
    expect(bareCalls).toEqual([])
    expect(src).toContain("typeof headers.get !== 'function'")
  })

  it('--self-test 无网络自检通过（Headers 提取/report-only/误传 Response 抛错）', () => {
    const out = execFileSync(process.execPath, [SCRIPT, '--self-test'], { encoding: 'utf8' })
    expect(out).toContain('self-test PASS')
  })
})

describe('probe-home-microcache 四旅程/载荷/审计守卫（先红后绿）', () => {
  it('export 纯函数支持导入而不触发 CLI 主流程', async () => {
    const mod = await import('./probe-home-microcache.mjs')
    expect(typeof mod.parseArgs).toBe('function')
    expect(typeof mod.auditInlineScripts).toBe('function')
    expect(typeof mod.measurePayload).toBe('function')
    expect(typeof mod.summarizeMs).toBe('function')
    expect(typeof mod.evaluateDegradedJourney).toBe('function')
    expect(typeof mod.captureHeaderSnapshot).toBe('function')
    expect(typeof mod.evaluateScreenshotResponse).toBe('function')
    expect(typeof mod.hasVaryToken).toBe('function')
  })

  it('parseArgs 支持 --expect-degraded / --expect-circuit-reason / --dump-headers / --screenshot-dir 且仅走 stdout 输出（无 --out / writeFileSync，防 CodeQL js/http-to-file-access）', async () => {
    const { parseArgs, hasVaryToken } = await import('./probe-home-microcache.mjs')
    const parsed = parseArgs([
      '--base-url=http://127.0.0.1:3001/',
      '--expect-degraded',
      '--dump-headers',
      '--payload-hits',
      '7',
      '--screenshot-dir',
      'tmp/shots',
      '--json',
    ])
    expect(parsed.baseUrl).toBe('http://127.0.0.1:3001')
    expect(parsed.expectDegraded).toBe(true)
    expect(parsed.expectUnavailable).toBe(false)
    expect(parsed.dumpHeaders).toBe(true)
    expect(parsed.payloadHits).toBe(7)
    expect(parsed.screenshotDir).toBe('tmp/shots')
    expect('out' in parsed).toBe(false)
    expect(parsed.json).toBe(true)
    const src = readFileSync(SCRIPT, 'utf8')
    expect(src).not.toContain('writeFileSync')
    expect(() => parseArgs(['--expect-degraded', '--expect-unavailable'])).toThrow(/互斥/)
    expect(() => parseArgs(['--expect-circuit-reason', 'csp-too-large'])).toThrow(/仅可与/)
    expect(parseArgs(['--expect-unavailable', '--expect-circuit-reason=csp-too-large']).expectCircuitReason).toBe('csp-too-large')
    expect(hasVaryToken('cookie, rsc, Accept-Encoding', 'Cookie')).toBe(true)
    expect(hasVaryToken('cookie, rsc, Accept-Encoding', 'RSC')).toBe(true)
    expect(hasVaryToken('rsc, Accept-Encoding', 'Cookie')).toBe(false)
  })

  it('auditInlineScripts 核验可执行脚本哈希、ld+json 隔离及未命中前缀采样', async () => {
    const { auditInlineScripts } = await import('./probe-home-microcache.mjs')
    const okScript = 'window.__ok=1;'
    const badScript = '$RS=function(a,b){return a};'
    const ldJson = '{"@context":"https://schema.org","@type":"WebSite"}'
    const html = [
      '<html><head>',
      `<script src="/_next/static/chunk.js"></script>`,
      `<script>${okScript}</script>`,
      `<script>${badScript}</script>`,
      `<script type="application/ld+json">${ldJson}</script>`,
      '</head><body></body></html>',
    ].join('')
    const csp = `script-src 'self' '${sha256Token(okScript)}' '${sha256Token(ldJson)}'`
    const audit = auditInlineScripts(html, csp)
    expect(audit.totalInline).toBe(3)
    expect(audit.execInlineCount).toBe(2)
    expect(audit.ldJsonCount).toBe(1)
    expect(audit.ldJsonInvalid).toBe(0)
    expect(audit.missingHashes).toHaveLength(1)
    expect(audit.missingHashes[0].hash).toBe(sha256Token(badScript))
    expect(audit.missingHashes[0].preview).toContain('$RS=function')
    expect(audit.ldJsonLeakedIntoCsp).toEqual([sha256Token(ldJson)])
  })

  it('measurePayload 与 summarizeMs 给出真实压缩字节（标注本地重压缩口径）与延迟分位', async () => {
    const { measurePayload, summarizeMs } = await import('./probe-home-microcache.mjs')
    const html = '<html><body>' + 'hello world '.repeat(200) + '</body></html>'
    const m = measurePayload(html, "script-src 'self'", 'br')
    expect(m.identityBytes).toBe(Buffer.byteLength(html, 'utf8'))
    expect(m.gzipBytes).toBeGreaterThan(0)
    expect(m.gzipBytes).toBeLessThan(m.identityBytes)
    expect(m.brBytes).toBeGreaterThan(0)
    expect(m.brBytes).toBeLessThan(m.identityBytes)
    expect(m.cspHeaderBytes).toBe(Buffer.byteLength("script-src 'self'", 'utf8'))
    expect(m.wireContentEncoding).toBe('br')
    expect(m.compressionNote).toContain('local-recompressed')
    expect(m.compressionNote).toContain('node:zlib')
    const s = summarizeMs([10, 2, 4, 8, 6])
    expect(s).toEqual({ count: 5, min: 2, p50: 6, p95: 10, max: 10, mean: 6 })
  })

  it('evaluateScreenshotResponse 强制校验 x-home-cache 为 HIT/MISS 且 CSP 为 hash 档与 private/no-store', async () => {
    const { evaluateScreenshotResponse } = await import('./probe-home-microcache.mjs')
    const hashHeaders = (cacheState, overrides = {}) =>
      new Headers({
        'cache-control': 'private, no-store, max-age=0, must-revalidate',
        'content-security-policy': "default-src 'self'; script-src 'self' 'sha256-abc'",
        'x-home-cache': cacheState,
        ...overrides,
      })
    const okHit = evaluateScreenshotResponse(hashHeaders('HIT'), '1920')
    expect(okHit.failures).toEqual([])
    expect(okHit.cspMode).toBe('hash')
    const okMiss = evaluateScreenshotResponse(hashHeaders('MISS'), '390')
    expect(okMiss.failures).toEqual([])
    expect(okMiss.cspMode).toBe('hash')
    expect(evaluateScreenshotResponse(hashHeaders('BYPASS-unknown-inline-script'), '1920').failures.length).toBeGreaterThan(0)
    expect(evaluateScreenshotResponse(hashHeaders('HIT', { 'content-security-policy': "script-src 'self' 'nonce-xyz'" }), '1920').failures.some((f) => f.includes('hash'))).toBe(true)
    expect(evaluateScreenshotResponse(hashHeaders('HIT', { 'cache-control': 'public, s-maxage=15' }), '390').failures.some((f) => f.includes('Cache-Control'))).toBe(true)
  })

  it('evaluateDegradedJourney 接受双 BYPASS-degraded-* 且拒绝 HIT/circuit-open/弱 CSP/public', async () => {
    const { evaluateDegradedJourney } = await import('./probe-home-microcache.mjs')
    const goodHeaders = (state) =>
      new Headers({
        'cache-control': 'private, no-store, max-age=0, must-revalidate',
        vary: 'Cookie, Authorization, RSC, Next-Router-State-Tree, Accept-Language',
        'content-security-policy': "default-src 'self'; script-src 'self' 'sha256-abc'",
        'x-home-cache': state,
      })
    expect(
      evaluateDegradedJourney(
        new Response('ok', { status: 200, headers: goodHeaders('BYPASS-degraded-catalog') }),
        new Response('ok', { status: 200, headers: goodHeaders('BYPASS-low-volume') }),
      ),
    ).toEqual([])
    expect(
      evaluateDegradedJourney(
        new Response('ok', { status: 200, headers: goodHeaders('BYPASS-degraded-catalog') }),
        new Response('ok', { status: 200, headers: goodHeaders('HIT') }),
      ).length,
    ).toBeGreaterThan(0)
    const openHeaders = goodHeaders('BYPASS-circuit-open')
    openHeaders.set('x-home-cache-circuit', 'open')
    expect(
      evaluateDegradedJourney(
        new Response('ok', { status: 200, headers: openHeaders }),
        new Response('ok', { status: 200, headers: openHeaders }),
      ).some((f) => f.includes('circuit')),
    ).toBe(true)
    const publicHeaders = goodHeaders('BYPASS-degraded-catalog')
    publicHeaders.set('cache-control', 'public, s-maxage=15')
    expect(
      evaluateDegradedJourney(
        new Response('ok', { status: 200, headers: publicHeaders }),
        new Response('ok', { status: 200, headers: goodHeaders('BYPASS-degraded-catalog') }),
      ).some((f) => f.includes('Cache-Control')),
    ).toBe(true)
  })
})
