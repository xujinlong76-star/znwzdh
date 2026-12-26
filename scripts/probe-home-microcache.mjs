#!/usr/bin/env node
/**
 * 真实栈 CSP 微缓存探针（供 CI Linux runner 实跑；纯 Node 24 ESM，零外部依赖）。
 *
 * 覆盖四项生产契约：
 *   1. 匿名 GET /：MISS → HIT（或已预热 HIT → HIT），hash CSP 无 unsafe-inline/strict-dynamic/unsafe-eval，
 *      Cache-Control 严格 private + no-store（禁 public/s-maxage），Vary 含 Cookie 与 RSC；
 *   2. 非敏感 query 合并：GET /?utm_source=ci-probe&pricing=free 命中同一规范槽位（coalesced）；
 *   3. Cookie / Authorization / 敏感 query 旁路零串：独立随机 nonce、无 x-home-cache、private no-store；
 *   4. 外部伪造头剥离：GET /sites 带 x-csp-mode:hash / x-home-fill-token / x-nonce 仍走随机 nonce；
 *   5. --expect-unavailable：验证 unavailable 熔断不入缓存、x-home-cache-circuit=open、
 *      诊断头无用户数据、连续请求短路 BYPASS-circuit-open（零双渲染）。
 *
 * 回环 TCP 或网络不可达（ETIMEDOUT/ECONNREFUSED 等）输出 INCONCLUSIVE 并 exit 2，绝不冒充 PASS。
 *
 * 用法：
 *   node scripts/probe-home-microcache.mjs --base-url http://127.0.0.1:3000
 *   node scripts/probe-home-microcache.mjs --base-url http://127.0.0.1:3000 --expect-unavailable --json
 */

const CIRCUIT_REASON_RE = /^[a-z0-9-]{1,40}$/
const NONCE_TOKEN_RE = /'nonce-([^']+)'/
const UNREACHABLE_CODES = new Set(['ETIMEDOUT', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN'])

function parseArgs(argv) {
  let baseUrl = 'http://127.0.0.1:3000'
  let expectUnavailable = false
  let json = false
  let timeoutMs = 15_000
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--base-url' && argv[i + 1]) {
      baseUrl = argv[++i]
    } else if (a.startsWith('--base-url=')) {
      baseUrl = a.slice('--base-url='.length)
    } else if (a === '--expect-unavailable') {
      expectUnavailable = true
    } else if (a === '--json') {
      json = true
    } else if (a === '--timeout-ms' && argv[i + 1]) {
      timeoutMs = Number(argv[++i]) || timeoutMs
    }
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ''), expectUnavailable, json, timeoutMs }
}

function scriptSrcOf(headers) {
  // 防回归（2026-12-26 探针 bug）：调用方须传 res.headers，误传 Response 时
  // 立即抛可定位的 TypeError，而不是 headers.get is not a function 掩盖真结果。
  if (!headers || typeof headers.get !== 'function') {
    throw new TypeError('scriptSrcOf expects Headers (pass res.headers, not the Response)')
  }
  const csp = headers.get('content-security-policy') ?? headers.get('content-security-policy-report-only') ?? ''
  return csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('script-src ')) ?? ''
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
  if (failures.length > 0) {
    for (const f of failures) console.error(`✗ self-test: ${f}`)
    process.exit(1)
  }
  console.log('[probe-home-microcache] self-test PASS')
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

async function req(url, opts, timeoutMs) {
  return fetch(url, {
    ...opts,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  })
}

function isUnreachableError(err) {
  const code = err?.cause?.code ?? err?.code
  return typeof code === 'string' && UNREACHABLE_CODES.has(code)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const results = []
  const failures = []
  const record = (name, ok, detail) => results.push({ name, ok, detail })

  try {
    if (args.expectUnavailable) {
      const r1 = await req(`${args.baseUrl}/?utm_source=probe-leak-sentinel`, { headers: { accept: 'text/html' } }, args.timeoutMs)
      const r2 = await req(`${args.baseUrl}/?tag=probe-short-circuit`, { headers: { accept: 'text/html' } }, args.timeoutMs)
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
      if (c1.includes('probe-leak-sentinel') || reason1.includes('probe-leak-sentinel')) {
        failures.push('unavailable: 诊断头泄漏了查询参数')
      }
      record('unavailable-circuit-open-and-no-double-render', failures.length === 0, { c1, c2, circuit1, circuit2, reason1, reason2 })
    } else {
      const r1 = await req(`${args.baseUrl}/`, { headers: { accept: 'text/html' } }, args.timeoutMs)
      const r2 = await req(`${args.baseUrl}/`, { headers: { accept: 'text/html' } }, args.timeoutMs)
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
      if (!vary1.includes('Cookie') || !vary1.includes('RSC')) {
        failures.push(`anonymous-home-1: Vary 缺 Cookie/RSC，实得 "${vary1}"`)
      }
      const ss1 = scriptSrcOf(r1.headers)
      assertNoWeakScriptSrc(ss1, 'anonymous-home-1', failures)
      if (!ss1.includes('sha256-') || ss1.includes('nonce-')) {
        failures.push(`anonymous-home-1: hash 档须含 sha256- 且不含 nonce-，实得 "${ss1}"`)
      }
      record('miss-to-hit-and-hash-csp', failures.length === 0, { c1, c2, status1: r1.status, status2: r2.status })

      const rq = await req(`${args.baseUrl}/?utm_source=ci-probe&pricing=free`, { headers: { accept: 'text/html' } }, args.timeoutMs)
      assertPrivateNoStore(rq, 'coalesced-query', failures)
      const cq = rq.headers.get('x-home-cache') ?? ''
      const qm = rq.headers.get('x-home-cache-query') ?? ''
      if (cq !== 'HIT' || qm !== 'coalesced') {
        failures.push(`coalesced-query: 期望 HIT + coalesced，实得 "${cq}" / "${qm}"`)
      }
      record('query-coalescing', cq === 'HIT' && qm === 'coalesced', { cache: cq, queryMode: qm })

      const rc1 = await req(`${args.baseUrl}/`, { headers: { accept: 'text/html', cookie: 'better-auth.session_token=ci-probe-a' } }, args.timeoutMs)
      const rc2 = await req(`${args.baseUrl}/`, { headers: { accept: 'text/html', cookie: 'better-auth.session_token=ci-probe-b' } }, args.timeoutMs)
      const ra = await req(`${args.baseUrl}/`, { headers: { accept: 'text/html', authorization: 'Bearer ci-probe' } }, args.timeoutMs)
      const rs = await req(`${args.baseUrl}/?preview=1`, { headers: { accept: 'text/html' } }, args.timeoutMs)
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
      record('cookie-auth-sensitive-bypass', Boolean(n1 && n2 && n1 !== n2), { bypassConfirmed: true })

      const rf = await req(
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
      const forgedNonce = NONCE_TOKEN_RE.exec(scriptSrcOf(rf.headers))?.[1] ?? ''
      if (!forgedNonce || forgedNonce === 'forged-nonce') {
        failures.push('forged-headers: 伪造头未被剥离或未生成随机 nonce')
      }
      record('forged-headers-stripped', Boolean(forgedNonce && forgedNonce !== 'forged-nonce'), { status: rf.status })
    }
  } catch (err) {
    if (isUnreachableError(err)) {
      const code = err?.cause?.code ?? err?.code ?? 'UNREACHABLE'
      const payload = { status: 'INCONCLUSIVE', reason: `回环/目标不可达 (${code})`, baseUrl: args.baseUrl }
      console.log(args.json ? JSON.stringify(payload) : `[probe-home-microcache] INCONCLUSIVE: ${payload.reason} (${payload.baseUrl})`)
      process.exit(2)
    }
    failures.push(`probe-exception: ${err instanceof Error ? err.message : String(err)}`)
  }

  const ok = failures.length === 0
  const payload = { status: ok ? 'PASS' : 'FAIL', baseUrl: args.baseUrl, checks: results, failures }
  if (args.json) {
    console.log(JSON.stringify(payload, null, 2))
  } else {
    for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}: ${JSON.stringify(r.detail)}`)
    for (const f of failures) console.error(`✗ ${f}`)
    console.log(`[probe-home-microcache] ${payload.status} (${results.length} checks, ${failures.length} failures)`)
  }
  process.exit(ok ? 0 : 1)
}

if (process.argv.includes('--self-test')) {
  selfTest()
} else {
  void main()
}
