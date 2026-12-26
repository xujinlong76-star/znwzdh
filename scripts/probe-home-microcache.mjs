#!/usr/bin/env node
/**
 * 真实栈 CSP 微缓存探针（供 CI Linux runner 实跑；默认零外部依赖，仅 --screenshot-dir 动态加载 Playwright）。
 *
 * 覆盖四旅程 + 真实载荷 + 1920/390 截图契约：
 *   1. 匿名 GET /（默认模式）：MISS → HIT（或已预热 HIT → HIT），hash CSP 无 unsafe-inline/strict-dynamic/unsafe-eval，
 *      Cache-Control 严格 private + no-store（禁 public/s-maxage），Vary 含 Cookie 与 RSC；
 *      同步审计 HTML 内全部可执行内联脚本 sha256（含未命中前缀采样）并测真实 identity/gzip/br 载荷字节与 HIT 延迟分位；
 *      另验非敏感 query 合并（coalesced）与 HEAD 空体响应。
 *   2. Cookie / Authorization / 敏感 query 旁路零串（默认模式）：独立随机 nonce、无 x-home-cache、private no-store；
 *      另验 /sites 外部伪造内部头剥离。
 *   3. --expect-degraded：验证降级页绝不入缓存（连续两次匿名 GET / 均返回 200 且 BYPASS-degraded-* /
 *      BYPASS-low-volume / BYPASS-truncated 等非 HIT/非 MISS/非 STALE-GOOD/非 circuit-open，严格 private no-store）。
 *   4. --expect-unavailable：验证 unavailable 熔断不入缓存、x-home-cache-circuit=open、
 *      诊断头无用户数据、连续请求短路 BYPASS-circuit-open（零双渲染）。
 *
 * 回环 TCP 或网络不可达（ETIMEDOUT/ECONNREFUSED 等）输出 INCONCLUSIVE 并 exit 2，绝不冒充 PASS。
 *
 * 用法：
 *   node scripts/probe-home-microcache.mjs --base-url http://127.0.0.1:3000 --dump-headers --screenshot-dir tmp/shots --json
 *   node scripts/probe-home-microcache.mjs --base-url http://127.0.0.1:3000 --expect-degraded --dump-headers --json
 *   node scripts/probe-home-microcache.mjs --base-url http://127.0.0.1:3000 --expect-unavailable --dump-headers --json
 */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, gzipSync } from 'node:zlib'

const CIRCUIT_REASON_RE = /^[a-z0-9-]{1,40}$/
const NONCE_TOKEN_RE = /'nonce-([^']+)'/
const INLINE_SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script[^>]*>/gi
const UNREACHABLE_CODES = new Set(['ETIMEDOUT', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN'])
const DEGRADED_BYPASS_STATES = new Set([
  'BYPASS-degraded-catalog',
  'BYPASS-degraded-banner',
  'BYPASS-low-volume',
  'BYPASS-low-site-count',
  'BYPASS-oversize',
  'BYPASS-truncated',
  'BYPASS-rejected',
])

export function parseArgs(argv) {
  let baseUrl = 'http://127.0.0.1:3000'
  let expectUnavailable = false
  let expectCircuitReason = ''
  let expectDegraded = false
  let dumpHeaders = false
  let payloadHits = 5
  let screenshotDir = ''
  let out = ''
  let json = false
  let timeoutMs = 15_000
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--base-url' && argv[i + 1]) baseUrl = argv[++i]
    else if (a.startsWith('--base-url=')) baseUrl = a.slice('--base-url='.length)
    else if (a === '--expect-unavailable') expectUnavailable = true
    else if (a === '--expect-circuit-reason' && argv[i + 1]) expectCircuitReason = argv[++i]
    else if (a.startsWith('--expect-circuit-reason=')) expectCircuitReason = a.slice('--expect-circuit-reason='.length)
    else if (a === '--expect-degraded') expectDegraded = true
    else if (a === '--dump-headers') dumpHeaders = true
    else if (a === '--payload-hits' && argv[i + 1]) payloadHits = Math.max(1, Number(argv[++i]) || 5)
    else if (a.startsWith('--payload-hits=')) payloadHits = Math.max(1, Number(a.slice('--payload-hits='.length)) || 5)
    else if (a === '--screenshot-dir' && argv[i + 1]) screenshotDir = argv[++i]
    else if (a.startsWith('--screenshot-dir=')) screenshotDir = a.slice('--screenshot-dir='.length)
    else if (a === '--out' && argv[i + 1]) out = argv[++i]
    else if (a.startsWith('--out=')) out = a.slice('--out='.length)
    else if (a === '--json') json = true
    else if (a === '--timeout-ms' && argv[i + 1]) timeoutMs = Number(argv[++i]) || timeoutMs
    else if (a.startsWith('--timeout-ms=')) timeoutMs = Number(a.slice('--timeout-ms='.length)) || timeoutMs
  }
  if (expectUnavailable && expectDegraded) {
    throw new Error('--expect-unavailable 与 --expect-degraded 互斥，请分别执行')
  }
  if (expectCircuitReason && !expectUnavailable) {
    throw new Error('--expect-circuit-reason 仅可与 --expect-unavailable 同用')
  }
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    expectUnavailable,
    expectCircuitReason,
    expectDegraded,
    dumpHeaders,
    payloadHits,
    screenshotDir,
    out,
    json,
    timeoutMs,
  }
}

/** RFC 9110 大小写无关的 Vary token 判定。 */
export function hasVaryToken(varyHeader, token) {
  if (!varyHeader) return false
  const target = token.trim().toLowerCase()
  return varyHeader.split(',').some((part) => part.trim().toLowerCase() === target)
}

export function scriptSrcOf(headers) {
  // 防回归（2026-12-26 探针 bug）：调用方须传 res.headers，误传 Response 时
  // 立即抛可定位的 TypeError，而不是 headers.get is not a function 掩盖真结果。
  if (!headers || typeof headers.get !== 'function') {
    throw new TypeError('scriptSrcOf expects Headers (pass res.headers, not the Response)')
  }
  const csp = headers.get('content-security-policy') ?? headers.get('content-security-policy-report-only') ?? ''
  return csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('script-src ')) ?? ''
}

function sha256Token(body) {
  return `sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}`
}

/** 逐段审计 HTML 内联脚本与 CSP script-src 的 sha256 对齐情况（含未命中脚本前缀采样）。 */
export function auditInlineScripts(html, scriptSrc) {
  INLINE_SCRIPT_RE.lastIndex = 0
  let totalInline = 0
  let execInlineCount = 0
  let ldJsonCount = 0
  let ldJsonInvalid = 0
  const missingHashes = []
  const ldJsonLeakedIntoCsp = []
  let m
  while ((m = INLINE_SCRIPT_RE.exec(html)) !== null) {
    const attrs = m[1] ?? ''
    if (/\bsrc\s*=/i.test(attrs)) continue
    totalInline += 1
    const body = m[2] ?? ''
    const typeMatch = /\btype\s*=\s*"([^"]*)"/i.exec(attrs) ?? /\btype\s*=\s*'([^']*)'/i.exec(attrs)
    const lowerType = (typeMatch?.[1] ?? '').trim().toLowerCase()
    const hash = sha256Token(body)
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
    if (!scriptSrc.includes(`'${hash}'`)) {
      missingHashes.push({
        hash,
        hasNonceAttr: /\bnonce\s*=/i.test(attrs),
        preview: body.trim().slice(0, 120),
      })
    }
  }
  return { totalInline, execInlineCount, ldJsonCount, ldJsonInvalid, missingHashes, ldJsonLeakedIntoCsp }
}

/**
 * 计算真实 HTML 响应体字节数与 CSP 头字节数。
 * 注意：gzipBytes / brBytes 均为本地重压缩口径（node:zlib 对解码后响应文本重压缩，
 * 非 HTTP 线协议 Content-Encoding 实收字节）；原始 wire Content-Encoding 头一并记录。
 */
export function measurePayload(html, cspHeaderValue, contentEncoding = null) {
  const rawBuf = Buffer.from(html, 'utf8')
  const gzipBuf = gzipSync(rawBuf)
  const brBuf = brotliCompressSync(rawBuf)
  return {
    identityBytes: rawBuf.length,
    gzipBytes: gzipBuf.length,
    brBytes: brBuf.length,
    cspHeaderBytes: Buffer.byteLength(cspHeaderValue ?? '', 'utf8'),
    wireContentEncoding: contentEncoding ?? null,
    compressionNote: 'local-recompressed (node:zlib gzip/brotli on decoded response text; not wire Content-Encoding bytes)',
  }
}

export function summarizeMs(samples) {
  if (!samples.length) return { count: 0, min: 0, p50: 0, p95: 0, max: 0, mean: 0 }
  const s = [...samples].sort((a, b) => a - b)
  const pick = (p) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]
  const mean = s.reduce((acc, v) => acc + v, 0) / s.length
  const round = (n) => Number(n.toFixed(3))
  return {
    count: s.length,
    min: round(s[0]),
    p50: round(pick(0.5)),
    p95: round(pick(0.95)),
    max: round(s[s.length - 1]),
    mean: round(mean),
  }
}

/** 采集脱敏后的响应头线协议快照（绝不回显请求 Cookie/Authorization）。 */
export function captureHeaderSnapshot(res, label, elapsedMs) {
  const h = res.headers
  return {
    label,
    status: res.status,
    elapsedMs: Number(elapsedMs.toFixed(3)),
    contentType: h.get('content-type'),
    contentEncoding: h.get('content-encoding'),
    cacheControl: h.get('cache-control'),
    vary: h.get('vary'),
    xHomeCache: h.get('x-home-cache'),
    xHomeCacheQuery: h.get('x-home-cache-query'),
    xHomeCacheCircuit: h.get('x-home-cache-circuit'),
    xHomeCacheCircuitReason: h.get('x-home-cache-circuit-reason'),
    contentSecurityPolicy: h.get('content-security-policy') ?? h.get('content-security-policy-report-only'),
    reportingEndpoints: h.get('reporting-endpoints'),
  }
}

function assertPrivateNoStore(res, label, failures) {
  const cc = (res.headers.get('cache-control') ?? '').toLowerCase()
  if (!cc.includes('private') || !cc.includes('no-store')) {
    failures.push(`${label}: Cache-Control 须含 private 与 no-store，实得 "${cc}"`)
  }
  if (cc.includes('public') || cc.includes('s-maxage')) {
    failures.push(`${label}: Cache-Control 严禁含 public/s-maxage，实得 "${cc}"`)
  }
}

function assertNoWeakScriptSrc(scriptSrc, label, failures) {
  if (!scriptSrc) {
    failures.push(`${label}: 缺少 script-src 指令`)
    return
  }
  for (const forbidden of ["'unsafe-inline'", "'strict-dynamic'", "'unsafe-eval'"]) {
    if (scriptSrc.includes(forbidden)) {
      failures.push(`${label}: script-src 含禁用词 ${forbidden}`)
    }
  }
}

/** 校验旅程 3（降级页不入缓存）：连续两次匿名 GET / 必须均拒缓存且不得误判为 HIT/MISS/circuit-open。 */
export function evaluateDegradedJourney(r1, r2) {
  const failures = []
  if (r1.status !== 200 || r2.status !== 200) {
    failures.push(`degraded-home: 期望 HTTP 200，实得 ${r1.status} / ${r2.status}`)
  }
  const c1 = r1.headers.get('x-home-cache') ?? ''
  const c2 = r2.headers.get('x-home-cache') ?? ''
  const circuit1 = r1.headers.get('x-home-cache-circuit') ?? ''
  const circuit2 = r2.headers.get('x-home-cache-circuit') ?? ''
  if (circuit1 === 'open' || circuit2 === 'open' || c1 === 'BYPASS-circuit-open' || c2 === 'BYPASS-circuit-open') {
    failures.push(`degraded-home: 期望降级拒缓存，实得 circuit-open（${c1} / ${c2}）`)
  }
  if (!DEGRADED_BYPASS_STATES.has(c1)) {
    failures.push(`degraded-home-1: 期望 BYPASS-<降级信号>，实得 "${c1}"`)
  }
  if (!DEGRADED_BYPASS_STATES.has(c2)) {
    failures.push(`degraded-home-2: 期望 BYPASS-<降级信号>（绝不入缓存），实得 "${c2}"`)
  }
  assertPrivateNoStore(r1, 'degraded-home-1', failures)
  assertPrivateNoStore(r2, 'degraded-home-2', failures)
  assertNoWeakScriptSrc(scriptSrcOf(r1.headers), 'degraded-home-1', failures)
  assertNoWeakScriptSrc(scriptSrcOf(r2.headers), 'degraded-home-2', failures)
  return failures
}

/** 校验截图响应头的微缓存命中状态与 CSP hash 档（防止错截降级页/nonce 页）。 */
export function evaluateScreenshotResponse(headers, vpName) {
  const failures = []
  const xHomeCache = headers.get('x-home-cache') ?? ''
  const cacheControl = headers.get('cache-control') ?? ''
  const scriptSrc = scriptSrcOf(headers)
  if (xHomeCache !== 'HIT' && xHomeCache !== 'MISS') {
    failures.push(`screenshot-${vpName}: 期望 x-home-cache 为 HIT/MISS，实得 "${xHomeCache}"`)
  }
  assertPrivateNoStore({ headers }, `screenshot-${vpName}`, failures)
  assertNoWeakScriptSrc(scriptSrc, `screenshot-${vpName}`, failures)
  const isHashMode = Boolean(scriptSrc && scriptSrc.includes('sha256-') && !scriptSrc.includes('nonce-'))
  if (!isHashMode) {
    failures.push(`screenshot-${vpName}: 期望 hash 档 CSP（含 sha256- 且无 nonce-），实得 "${scriptSrc}"`)
  }
  return {
    xHomeCache: xHomeCache || null,
    cacheControl: cacheControl || null,
    cspMode: isHashMode ? 'hash' : 'other',
    scriptSrc: scriptSrc || null,
    failures,
  }
}

/** 无网络自检：node scripts/probe-home-microcache.mjs --self-test */
function selfTest() {
  const failures = []
  const h = new Headers({ 'content-security-policy': "default-src 'self'; script-src 'self' 'sha256-abc'" })
  if (scriptSrcOf(h) !== "script-src 'self' 'sha256-abc'") failures.push('script-src extraction mismatch')
  const ro = new Headers({ 'content-security-policy-report-only': "script-src 'nonce-xyz'" })
  if (scriptSrcOf(ro) !== "script-src 'nonce-xyz'") failures.push('report-only fallback mismatch')
  if (scriptSrcOf(new Headers()) !== '') failures.push('missing CSP must yield empty script-src')
  let threw = false
  try {
    scriptSrcOf(new Response(null)) // probe-guard-allow: intentional misuse must throw
  } catch (err) {
    threw = err instanceof TypeError && /res\.headers/.test(err.message)
  }
  if (!threw) failures.push('passing a Response must throw TypeError naming res.headers')

  // parseArgs 互斥检查
  let mutexThrew = false
  try {
    parseArgs(['--expect-degraded', '--expect-unavailable'])
  } catch (err) {
    mutexThrew = /互斥/.test(err instanceof Error ? err.message : '')
  }
  if (!mutexThrew) failures.push('mutually exclusive flags must throw')

  // auditInlineScripts 检查
  const sample = '<script>window.__ok=1;</script><script>window.__miss=1;</script><script type="application/ld+json">{"a":1}</script>'
  const okHash = sha256Token('window.__ok=1;')
  const audit = auditInlineScripts(sample, `script-src 'self' '${okHash}'`)
  if (audit.execInlineCount !== 2 || audit.ldJsonCount !== 1 || audit.missingHashes.length !== 1) {
    failures.push(`auditInlineScripts mismatch: ${JSON.stringify(audit)}`)
  }

  // measurePayload / summarizeMs 检查
  const pm = measurePayload('<html>ok</html>', "script-src 'self'", 'gzip')
  if (pm.identityBytes <= 0 || pm.gzipBytes <= 0 || pm.brBytes <= 0 || pm.wireContentEncoding !== 'gzip' || !pm.compressionNote.includes('local-recompressed')) {
    failures.push(`measurePayload mismatch: ${JSON.stringify(pm)}`)
  }
  const sm = summarizeMs([10, 2, 4])
  if (sm.min !== 2 || sm.p50 !== 4 || sm.max !== 10) {
    failures.push(`summarizeMs mismatch: ${JSON.stringify(sm)}`)
  }

  // evaluateScreenshotResponse 检查
  const sh = (state, csp = "default-src 'self'; script-src 'self' 'sha256-abc'") =>
    new Headers({
      'cache-control': 'private, no-store, max-age=0, must-revalidate',
      'content-security-policy': csp,
      'x-home-cache': state,
    })
  if (evaluateScreenshotResponse(sh('HIT'), '1920').failures.length !== 0) {
    failures.push('evaluateScreenshotResponse rejected valid HIT+hash response')
  }
  if (evaluateScreenshotResponse(sh('BYPASS-degraded-catalog'), '1920').failures.length === 0) {
    failures.push('evaluateScreenshotResponse failed to reject BYPASS state')
  }
  if (evaluateScreenshotResponse(sh('HIT', "script-src 'self' 'nonce-abc'"), '390').failures.length === 0) {
    failures.push('evaluateScreenshotResponse failed to reject nonce CSP')
  }

  // evaluateDegradedJourney 检查
  const dh = (state) =>
    new Headers({
      'cache-control': 'private, no-store, max-age=0, must-revalidate',
      'content-security-policy': "default-src 'self'; script-src 'self' 'sha256-abc'",
      'x-home-cache': state,
    })
  if (evaluateDegradedJourney(new Response('x', { status: 200, headers: dh('BYPASS-degraded-catalog') }), new Response('x', { status: 200, headers: dh('BYPASS-degraded-catalog') })).length !== 0) {
    failures.push('evaluateDegradedJourney rejected valid degraded pair')
  }
  if (evaluateDegradedJourney(new Response('x', { status: 200, headers: dh('BYPASS-degraded-catalog') }), new Response('x', { status: 200, headers: dh('HIT') })).length === 0) {
    failures.push('evaluateDegradedJourney failed to reject HIT')
  }

  if (failures.length > 0) {
    for (const f of failures) console.error(`✗ self-test: ${f}`)
    process.exit(1)
  }
  console.log('[probe-home-microcache] self-test PASS')
}

async function timedReq(url, opts, timeoutMs) {
  const t0 = performance.now()
  const res = await fetch(url, {
    ...opts,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  })
  return { res, elapsedMs: performance.now() - t0 }
}

function isUnreachableError(err) {
  const code = err?.cause?.code ?? err?.code
  return typeof code === 'string' && UNREACHABLE_CODES.has(code)
}

async function captureLiveScreenshots(baseUrl, screenshotDir, failures) {
  const absDir = resolve(process.cwd(), screenshotDir)
  mkdirSync(absDir, { recursive: true })
  const require = createRequire(resolve(process.cwd(), 'package.json'))
  const { chromium } = require('@playwright/test')
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const viewports = [
    { name: '1920', width: 1920, height: 1080, file: 'home-1920.png' },
    { name: '390', width: 390, height: 844, file: 'home-390.png' },
  ]
  const shotReport = {}
  try {
    for (const vp of viewports) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
      const page = await context.newPage()
      const consoleErrors = []
      const cspViolations = []
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          const text = msg.text()
          consoleErrors.push(text)
          if (/Content Security Policy|Refused to execute|Refused to load/i.test(text)) {
            cspViolations.push(text)
          }
        }
      })
      const resp = await page.goto(`${baseUrl}/`, { waitUntil: 'load', timeout: 30_000 })
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {})
      const layout = await page.evaluate(() => ({
        title: document.title,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      }))
      const outPath = resolve(absDir, vp.file)
      await page.screenshot({ path: outPath, fullPage: true })
      const shotCheck = evaluateScreenshotResponse(new Headers(resp ? resp.headers() : {}), vp.name)
      failures.push(...shotCheck.failures)
      shotReport[vp.name] = {
        file: outPath,
        status: resp?.status() ?? null,
        xHomeCache: shotCheck.xHomeCache,
        cacheControl: shotCheck.cacheControl,
        cspMode: shotCheck.cspMode,
        scriptSrc: shotCheck.scriptSrc,
        ...layout,
        consoleErrorCount: consoleErrors.length,
        cspViolationCount: cspViolations.length,
        consoleErrors: consoleErrors.slice(0, 10),
        cspViolations: cspViolations.slice(0, 10),
      }
      if (resp?.status() !== 200) failures.push(`screenshot-${vp.name}: 期望 HTTP 200，实得 ${resp?.status()}`)
      if (layout.overflow) failures.push(`screenshot-${vp.name}: 检测到横向溢出 ${layout.scrollWidth} > ${layout.innerWidth}`)
      if (cspViolations.length > 0) failures.push(`screenshot-${vp.name}: 检测到 ${cspViolations.length} 条 CSP 拦截报错`)
      await context.close()
    }
  } finally {
    await browser.close()
  }
  return shotReport
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const results = []
  const failures = []
  const wireLog = []
  let payloadMetrics = null
  let inlineAudit = null
  let hitLatencyMs = null
  let screenshots = null
  const record = (name, ok, detail) => results.push({ name, ok, detail })
  const recordWire = (res, label, elapsedMs) => {
    if (args.dumpHeaders || args.out) wireLog.push(captureHeaderSnapshot(res, label, elapsedMs))
  }

  try {
    if (args.expectUnavailable) {
      const { res: r1, elapsedMs: t1 } = await timedReq(`${args.baseUrl}/?utm_source=probe-leak-sentinel`, { headers: { accept: 'text/html' } }, args.timeoutMs)
      recordWire(r1, 'unavailable-1', t1)
      const { res: r2, elapsedMs: t2 } = await timedReq(`${args.baseUrl}/?tag=probe-short-circuit`, { headers: { accept: 'text/html' } }, args.timeoutMs)
      recordWire(r2, 'unavailable-2', t2)
      const c1 = r1.headers.get('x-home-cache') ?? ''
      const c2 = r2.headers.get('x-home-cache') ?? ''
      const circuit1 = r1.headers.get('x-home-cache-circuit') ?? ''
      const circuit2 = r2.headers.get('x-home-cache-circuit') ?? ''
      const reason1 = r1.headers.get('x-home-cache-circuit-reason') ?? ''
      const reason2 = r2.headers.get('x-home-cache-circuit-reason') ?? ''
      assertPrivateNoStore(r1, 'unavailable-1', failures)
      assertPrivateNoStore(r2, 'unavailable-2', failures)
      assertNoWeakScriptSrc(scriptSrcOf(r1.headers), 'unavailable-1', failures)
      assertNoWeakScriptSrc(scriptSrcOf(r2.headers), 'unavailable-2', failures)
      if (!c1.startsWith('BYPASS-')) failures.push(`unavailable-1: 期望 BYPASS-*，实得 "${c1}"`)
      if (c2 !== 'BYPASS-circuit-open') failures.push(`unavailable-2: 期望 BYPASS-circuit-open，实得 "${c2}"`)
      if (circuit1 !== 'open' || circuit2 !== 'open') failures.push(`unavailable: 期望 x-home-cache-circuit=open，实得 "${circuit1}" / "${circuit2}"`)
      if (!CIRCUIT_REASON_RE.test(reason1) || !CIRCUIT_REASON_RE.test(reason2)) {
        failures.push(`unavailable: 诊断原因非受控枚举或含异常字符 "${reason1}" / "${reason2}"`)
      }
      if (args.expectCircuitReason && (reason1 !== args.expectCircuitReason || reason2 !== args.expectCircuitReason)) {
        failures.push(`unavailable: 期望熔断原因为 "${args.expectCircuitReason}"，实得 "${reason1}" / "${reason2}"`)
      }
      if (c1.includes('probe-leak-sentinel') || reason1.includes('probe-leak-sentinel')) {
        failures.push('unavailable: 诊断头泄漏了查询参数')
      }
      record('unavailable-circuit-open-and-no-double-render', failures.length === 0, { c1, c2, circuit1, circuit2, reason1, reason2 })
    } else if (args.expectDegraded) {
      const { res: r1, elapsedMs: t1 } = await timedReq(`${args.baseUrl}/`, { headers: { accept: 'text/html' } }, args.timeoutMs)
      recordWire(r1, 'degraded-1', t1)
      const { res: r2, elapsedMs: t2 } = await timedReq(`${args.baseUrl}/`, { headers: { accept: 'text/html' } }, args.timeoutMs)
      recordWire(r2, 'degraded-2', t2)
      const dFailures = evaluateDegradedJourney(r1, r2)
      failures.push(...dFailures)
      record('degraded-non-caching', dFailures.length === 0, {
        status1: r1.status,
        status2: r2.status,
        c1: r1.headers.get('x-home-cache'),
        c2: r2.headers.get('x-home-cache'),
        circuit1: r1.headers.get('x-home-cache-circuit'),
        circuit2: r2.headers.get('x-home-cache-circuit'),
      })
    } else {
      const { res: r1, elapsedMs: t1 } = await timedReq(`${args.baseUrl}/`, { headers: { accept: 'text/html' } }, args.timeoutMs)
      const html1 = await r1.text()
      recordWire(r1, 'anonymous-home-1', t1)
      const { res: r2, elapsedMs: t2 } = await timedReq(`${args.baseUrl}/`, { headers: { accept: 'text/html' } }, args.timeoutMs)
      await r2.text()
      recordWire(r2, 'anonymous-home-2', t2)
      const c1 = r1.headers.get('x-home-cache') ?? ''
      const c2 = r2.headers.get('x-home-cache') ?? ''
      if (r1.status !== 200 || r2.status !== 200) {
        failures.push(`anonymous-home: 期望 HTTP 200，实得 ${r1.status} / ${r2.status}`)
      }
      if (c1 !== 'MISS' && c1 !== 'HIT') {
        failures.push(`anonymous-home-1: 期望 MISS 或 HIT（非降级/非熔断），实得 "${c1}"`)
      }
      if (c2 !== 'HIT') {
        failures.push(`anonymous-home-2: 期望 HIT，实得 "${c2}"`)
      }
      assertPrivateNoStore(r1, 'anonymous-home-1', failures)
      assertPrivateNoStore(r2, 'anonymous-home-2', failures)
      const vary1 = r1.headers.get('vary') ?? ''
      if (!hasVaryToken(vary1, 'cookie') || !hasVaryToken(vary1, 'rsc')) {
        failures.push(`anonymous-home-1: Vary 缺 Cookie/RSC，实得 "${vary1}"`)
      }
      const csp1 = r1.headers.get('content-security-policy') ?? r1.headers.get('content-security-policy-report-only') ?? ''
      const ss1 = scriptSrcOf(r1.headers)
      assertNoWeakScriptSrc(ss1, 'anonymous-home-1', failures)
      if (!ss1.includes('sha256-') || ss1.includes('nonce-')) {
        failures.push(`anonymous-home-1: hash 档须含 sha256- 且不含 nonce-，实得 "${ss1}"`)
      }
      inlineAudit = auditInlineScripts(html1, ss1)
      if (inlineAudit.missingHashes.length > 0) {
        failures.push(`inline-script-audit: ${inlineAudit.missingHashes.length} 段可执行内联脚本未命中 script-src hash`)
      }
      if (inlineAudit.ldJsonInvalid > 0) {
        failures.push(`inline-script-audit: ${inlineAudit.ldJsonInvalid} 段 ld+json 非法 JSON`)
      }
      if (inlineAudit.ldJsonLeakedIntoCsp.length > 0) {
        failures.push(`inline-script-audit: ${inlineAudit.ldJsonLeakedIntoCsp.length} 段 ld+json 误入 script-src`)
      }
      payloadMetrics = measurePayload(html1, csp1, r1.headers.get('content-encoding'))
      record('miss-to-hit-and-hash-csp', failures.length === 0, {
        c1,
        c2,
        status1: r1.status,
        status2: r2.status,
        missOrFirstMs: Number(t1.toFixed(3)),
        warmHitMs: Number(t2.toFixed(3)),
        payloadMetrics,
        inlineAudit,
      })

      // 连续 HIT 延迟采样
      const hitSamples = []
      for (let i = 0; i < args.payloadHits; i += 1) {
        const { res: rh, elapsedMs: th } = await timedReq(`${args.baseUrl}/`, { headers: { accept: 'text/html' } }, args.timeoutMs)
        await rh.text()
        hitSamples.push(th)
        if (rh.headers.get('x-home-cache') !== 'HIT') {
          failures.push(`hit-sample-${i + 1}: 期望 HIT，实得 "${rh.headers.get('x-home-cache') ?? ''}"`)
        }
      }
      hitLatencyMs = summarizeMs(hitSamples)
      record('hit-latency-sampling', hitSamples.length === args.payloadHits, hitLatencyMs)

      // HEAD 空体 + 非敏感 query 合并
      const { res: rhHead, elapsedMs: tHead } = await timedReq(`${args.baseUrl}/`, { method: 'HEAD', headers: { accept: 'text/html' } }, args.timeoutMs)
      recordWire(rhHead, 'anonymous-home-head', tHead)
      const headLen = (await rhHead.text()).length
      if (headLen !== 0) failures.push(`anonymous-home-head: HEAD 响应体须为空，实得 ${headLen} bytes`)
      record('head-empty-body', headLen === 0, { status: rhHead.status, bodyBytes: headLen })

      const { res: rq, elapsedMs: tq } = await timedReq(`${args.baseUrl}/?utm_source=ci-probe&pricing=free`, { headers: { accept: 'text/html' } }, args.timeoutMs)
      await rq.text()
      recordWire(rq, 'coalesced-query', tq)
      assertPrivateNoStore(rq, 'coalesced-query', failures)
      const cq = rq.headers.get('x-home-cache') ?? ''
      const qm = rq.headers.get('x-home-cache-query') ?? ''
      if (cq !== 'HIT' || qm !== 'coalesced') {
        failures.push(`coalesced-query: 期望 HIT + coalesced，实得 "${cq}" / "${qm}"`)
      }
      record('query-coalescing', cq === 'HIT' && qm === 'coalesced', { cache: cq, queryMode: qm })

      const { res: rc1, elapsedMs: tc1 } = await timedReq(`${args.baseUrl}/`, { headers: { accept: 'text/html', cookie: 'better-auth.session_token=ci-probe-a' } }, args.timeoutMs)
      await rc1.text()
      recordWire(rc1, 'cookie-a-bypass', tc1)
      const { res: rc2, elapsedMs: tc2 } = await timedReq(`${args.baseUrl}/`, { headers: { accept: 'text/html', cookie: 'better-auth.session_token=ci-probe-b' } }, args.timeoutMs)
      await rc2.text()
      recordWire(rc2, 'cookie-b-bypass', tc2)
      const { res: ra, elapsedMs: ta } = await timedReq(`${args.baseUrl}/`, { headers: { accept: 'text/html', authorization: 'Bearer ci-probe' } }, args.timeoutMs)
      await ra.text()
      recordWire(ra, 'auth-bypass', ta)
      const { res: rs, elapsedMs: ts } = await timedReq(`${args.baseUrl}/?preview=1`, { headers: { accept: 'text/html' } }, args.timeoutMs)
      await rs.text()
      recordWire(rs, 'sensitive-query-bypass', ts)
      const n1 = NONCE_TOKEN_RE.exec(scriptSrcOf(rc1.headers))?.[1] ?? ''
      const n2 = NONCE_TOKEN_RE.exec(scriptSrcOf(rc2.headers))?.[1] ?? ''
      for (const [label, res] of [['cookie-a', rc1], ['cookie-b', rc2], ['auth', ra], ['sensitive-query', rs]]) {
        assertPrivateNoStore(res, label, failures)
        assertNoWeakScriptSrc(scriptSrcOf(res.headers), label, failures)
        if (res.headers.get('x-home-cache') !== null) {
          failures.push(`${label}: 不应命中微缓存，实得 x-home-cache="${res.headers.get('x-home-cache')}"`)
        }
      }
      if (!n1 || !n2 || n1 === n2) {
        failures.push('cookie-bypass: 两次登录请求必须获得独立随机 nonce')
      }
      record('cookie-auth-sensitive-bypass', Boolean(n1 && n2 && n1 !== n2), { bypassConfirmed: Boolean(n1 && n2 && n1 !== n2), distinctNonces: n1 !== n2 })

      const { res: rf, elapsedMs: tf } = await timedReq(
        `${args.baseUrl}/sites`,
        {
          headers: {
            accept: 'text/html',
            'x-csp-mode': 'hash',
            'x-home-fill-token': 'forged-token',
            'x-nonce': 'forged-nonce',
          },
        },
        args.timeoutMs,
      )
      await rf.text()
      recordWire(rf, 'forged-headers-sites', tf)
      const forgedNonce = NONCE_TOKEN_RE.exec(scriptSrcOf(rf.headers))?.[1] ?? ''
      if (!forgedNonce || forgedNonce === 'forged-nonce') {
        failures.push('forged-headers: 伪造头未被剥离或未生成随机 nonce')
      }
      record('forged-headers-stripped', Boolean(forgedNonce && forgedNonce !== 'forged-nonce'), { status: rf.status })

      if (args.screenshotDir) {
        screenshots = await captureLiveScreenshots(args.baseUrl, args.screenshotDir, failures)
        record('live-screenshots-1920-390', Object.keys(screenshots).length === 2, screenshots)
      }
    }
  } catch (err) {
    if (isUnreachableError(err)) {
      const code = err?.cause?.code ?? err?.code ?? 'UNREACHABLE'
      const payload = { status: 'INCONCLUSIVE', reason: `回环/目标不可达 (${code})`, baseUrl: args.baseUrl }
      if (args.out) {
        mkdirSync(dirname(resolve(process.cwd(), args.out)), { recursive: true })
        writeFileSync(resolve(process.cwd(), args.out), JSON.stringify(payload, null, 2) + '\n', 'utf8')
      }
      console.log(args.json ? JSON.stringify(payload) : `[probe-home-microcache] INCONCLUSIVE: ${payload.reason} (${payload.baseUrl})`)
      process.exit(2)
    }
    failures.push(`probe-exception: ${err instanceof Error ? err.message : String(err)}`)
  }

  const ok = failures.length === 0
  const payload = {
    status: ok ? 'PASS' : 'FAIL',
    timestamp: new Date().toISOString(),
    mode: args.expectUnavailable ? 'unavailable' : args.expectDegraded ? 'degraded' : 'healthy-and-bypass',
    baseUrl: args.baseUrl,
    checks: results,
    ...(payloadMetrics ? { payloadMetrics } : {}),
    ...(inlineAudit ? { inlineAudit } : {}),
    ...(hitLatencyMs ? { hitLatencyMs } : {}),
    ...(screenshots ? { screenshots } : {}),
    ...(wireLog.length ? { wireLog } : {}),
    failures,
  }
  if (args.out) {
    mkdirSync(dirname(resolve(process.cwd(), args.out)), { recursive: true })
    writeFileSync(resolve(process.cwd(), args.out), JSON.stringify(payload, null, 2) + '\n', 'utf8')
  }
  if (args.json) {
    console.log(JSON.stringify(payload, null, 2))
  } else {
    for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}: ${JSON.stringify(r.detail)}`)
    for (const f of failures) console.error(`✗ ${f}`)
    console.log(`[probe-home-microcache] ${payload.status} (${results.length} checks, ${failures.length} failures)`)
  }
  process.exit(ok ? 0 : 1)
}

function isMainModule() {
  if (!process.argv[1]) return false
  return resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])
}

if (isMainModule()) {
  if (process.argv.includes('--self-test')) {
    selfTest()
  } else {
    void main()
  }
}
