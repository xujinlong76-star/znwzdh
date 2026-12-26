#!/usr/bin/env node
/**
 * W1071 · 中枢 502 恢复 API 契约只读探测脚本（基于 W1067 设计，efe1f97c）。
 *
 * 只读 GET + 源码只读核对；不写库/不改 env/不重启/不部署；禁打印密钥/Token/.env。
 * 用法：
 *   node scripts/verify-hub502-api-ac.mjs                       # 在线只读 GET（15s 超时）
 *   node scripts/verify-hub502-api-ac.mjs --offline --fixtures=scripts/fixtures/hub502-api-ac --case=pass
 *   node scripts/verify-hub502-api-ac.mjs --offline --fixtures=... --case=n1|n2|n3|n4|n5
 * 退出码：0 = 全 8 项 PASS；1 = 至少一项 FAIL；2 = INCONCLUSIVE（无 FAIL）或参数/执行异常。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TIMEOUT_MS = 15_000
const BASE = 'https://www.58q8.com'
const args = process.argv.slice(2)
const valueOf = (k) => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? null
const OFFLINE = args.includes('--offline')
const FIXTURES = valueOf('fixtures')
const CASE = valueOf('case') ?? 'pass'

const ROUTES = {
  drama_unified: '/api/hub/api/drama/unified',
  brief_today: '/api/hub/api/brief/today',
  brief_history: '/api/hub/api/brief/history',
  brief_page: '/brief',
  short_brief_today: '/api/hub/brief/today',
  short_drama_unified: '/api/hub/drama/unified',
  health: 'http://192.168.1.2:8787/api/health',
}

/** 输出任何字符串前都过这道闸：绝不回显 userinfo / token / key / secret / password / auth */
function safeText(v) {
  return String(v ?? '')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s?@]+@/gi, '$1***REDACTED***@')
    .replace(/(?:\?|&)(token|key|secret|password|auth)=[^&\s]+/gi, '$1$2=***REDACTED***')
}

function parseJson(body) {
  try { return JSON.parse(body) } catch { return null }
}

/**
 * 核心判据（W1067 §3）：不吞 502 / 504，不伪造 200 空 JSON。
 * expected: 'items' | 'brief' | 'history' | 'briefPage' | 'health'
 */
function classify(status, body, expected, fetchError = false, elapsedMs = 0) {
  const json = parseJson(body)
  const verdict = (v, reason) => ({ verdict: v, reason, status, bytes: Buffer.byteLength(body ?? ''), elapsedMs, json })
  if (fetchError) return verdict('INCONCLUSIVE', 'fetch failed / timeout（不猜 502 恢复）')
  if (status === 502) return verdict('FAIL', '502 未消失（hub_upstream_unavailable / hub_upstream_too_large，禁止吞码）')
  if (status === 504) return verdict('FAIL', '504 hub_upstream_timeout（超时/慢查询，不混作 502）')
  if (status !== 200) return verdict('FAIL', `HTTP ${status} 非 200`)
  if (expected === 'briefPage') {
    // HTML 页面：不解析 JSON，单独处理
    if (String(body).includes('每日简报暂时不可用')) return verdict('FAIL', '降级壳未消（每日简报暂时不可用）')
    if (Buffer.byteLength(body ?? '') <= 60_000) return verdict('FAIL', '页面体积异常（疑似空壳）')
    return verdict('PASS', '无降级壳且体积正常')
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return verdict('FAIL', '200 但非对象 JSON')
  if (Object.keys(json).length === 0) return verdict('FAIL', '200 + {}（伪恢复，禁止伪造 200 空 JSON）')

  if (expected === 'items') {
    if (!Array.isArray(json.items)) return verdict('FAIL', '200 但缺 items 数组')
    if (json.items.length === 0) return verdict('FAIL', '200 + {"items":[]}（伪恢复）')
    return verdict('PASS', `items=${json.items.length}`)
  }
  if (expected === 'brief') {
    if (json.opening === undefined || json.hotPicks === undefined || json.newSites === undefined) {
      return verdict('FAIL', '200 但缺 opening/hotPicks/newSites 业务字段')
    }
    const n = (Array.isArray(json.hotPicks) ? json.hotPicks.length : 0) + (Array.isArray(json.newSites) ? json.newSites.length : 0)
    if (n === 0) return verdict('FAIL', '200 但 hotPicks/newSites 均为空（伪恢复）')
    return verdict('PASS', `opening=${String(json.opening).slice(0, 24)} hotPicks+newSites=${n}`)
  }
  if (expected === 'history') {
    if (!Array.isArray(json.items) && !Array.isArray(json.timeline) && !Array.isArray(json.entries)) {
      return verdict('FAIL', '200 但缺历史时间线条目数组')
    }
    const arr = json.items ?? json.timeline ?? json.entries
    return arr.length > 0 ? verdict('PASS', `history=${arr.length}`) : verdict('FAIL', '200 但历史数组为空')
  }
  if (expected === 'health') {
    const db = json.db && typeof json.db === 'object' ? json.db : null
    const build = json.build && typeof json.build === 'object' ? json.build : null
    if (json.ok !== true || !db || db.ok !== true) return verdict('FAIL', 'health ok/db.ok 非 true（违反 W898 契约）')
    if (typeof build?.sha !== 'string' || !build.sha || typeof build?.version !== 'string' || !build.version) {
      return verdict('FAIL', 'build.sha/version 非法（W839 H1 应拒绝）')
    }
    return verdict('PASS', `ok=true db.ok=true build=${build.version}`)
  }
  return verdict('INCONCLUSIVE', '未知 expected 类型')
}

function readSourceAnchor() {
  const p = join(ROOT, 'apps/web-overlay/src/app/api/hub/[...path]/route.ts')
  if (!existsSync(p)) return null
  return readFileSync(p, 'utf8')
}

function checkSource() {
  const src = readSourceAnchor()
  if (!src) return { verdict: 'INCONCLUSIVE', reason: '源码锚点不可读' }
  const hasTimeout = /const timeoutMs = upstreamTimeoutMs\(/.test(src)
  const hasTernary = /timedOut\s*\?\s*'hub_upstream_timeout'\s*:\s*'hub_upstream_unavailable'/.test(src)
  const hasRetryable = /retryable:\s*true/.test(src)
  const hasTimeoutMs = /timeoutMs/.test(src)
  const hasNoStore = /cache:\s*'no-store'/.test(src)
  const hasText = /代理等待 \$\{Math\.round\(timeoutMs \/ 1000\)\} 秒后中断/.test(src)
  const ok = hasTimeout && hasTernary && hasRetryable && hasTimeoutMs && hasNoStore && hasText
  return {
    verdict: ok ? 'PASS' : 'FAIL',
    reason: `upstreamTimeout=${hasTimeout} ternary=${hasTernary} retryable=${hasRetryable} timeoutMs=${hasTimeoutMs} no-store=${hasNoStore} 文案=${hasText}`,
  }
}

async function probe(url, fixture) {
  if (OFFLINE) {
    if (!fixture) return { status: 0, body: '', fetchError: true, elapsedMs: 0 }
    return { status: fixture.status ?? 200, body: fixture.body ?? '', fetchError: Boolean(fixture.fetchError), elapsedMs: 0 }
  }
  const t = Date.now()
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    return { status: res.status, body: await res.text(), fetchError: false, elapsedMs: Date.now() - t }
  } catch {
    return { status: 0, body: '', fetchError: true, elapsedMs: Date.now() - t }
  }
}

async function main() {
  let fixtureSet = null
  if (OFFLINE) {
    if (!FIXTURES) { console.log('✖ --offline 需要 --fixtures=<dir>'); process.exit(2) }
    const file = join(resolve(ROOT, FIXTURES), `${CASE}.json`)
    if (!existsSync(file)) { console.log(`✖ 离线夹具不存在: ${safeText(file)}`); process.exit(2) }
    fixtureSet = JSON.parse(readFileSync(file, 'utf8'))
  }

  const results = []
  const add = (ac, verdict, reason, status, bytes, elapsedMs, cmd) => {
    results.push({ ac, verdict, reason, status, bytes, elapsedMs, cmd })
    const mark = verdict === 'PASS' ? '✓' : verdict === 'FAIL' ? '✖' : '?'
    console.log(`${mark} AC=${ac} | VERDICT=${verdict} | HTTP=${status} BYTES=${bytes} TIME=${elapsedMs}ms | ${safeText(reason)}`)
    console.log(`  CMD=${safeText(cmd)}`)
  }

  const onlineCmd = (key) => `node scripts/verify-hub502-api-ac.mjs${OFFLINE ? ` --offline --fixtures=${FIXTURES} --case=${CASE}` : ''} [${key}]`
  const getCase = (key) => (fixtureSet ? fixtureSet[key] : undefined)
  const checkHttp = async (ac, key, expected, label) => {
    const url = BASE + ROUTES[key]
    const r = await probe(url, getCase(key))
    const c = classify(r.status, r.body, expected, r.fetchError, r.elapsedMs)
    add(ac, c.verdict, c.reason, r.status, c.bytes, r.elapsedMs, onlineCmd(label))
    return c
  }

  const ac1 = await checkHttp('AC-1', 'drama_unified', 'items', 'GET /api/hub/api/drama/unified')
  await checkHttp('AC-2', 'brief_today', 'brief', 'GET /api/hub/api/brief/today')
  await checkHttp('AC-3', 'brief_history', 'history', 'GET /api/hub/api/brief/history')
  const ac4 = await checkHttp('AC-4', 'brief_page', 'briefPage', 'GET /brief')
  await checkHttp('AC-5a', 'short_brief_today', 'brief', 'GET /api/hub/brief/today')
  await checkHttp('AC-5b', 'short_drama_unified', 'items', 'GET /api/hub/drama/unified')
  const s = checkSource()
  add('AC-6', s.verdict, s.reason, 0, 0, 0, 'read apps/web-overlay/src/app/api/hub/[...path]/route.ts:536-552')
  add('AC-7', s.verdict, s.reason, 0, 0, 0, 'read apps/web-overlay/src/app/api/hub/[...path]/route.ts:409-410,545')
  await checkHttp('AC-8', 'health', 'health', 'GET http://192.168.1.2:8787/api/health')

  const fail = results.filter(r => r.verdict === 'FAIL').length
  const inconclusive = results.filter(r => r.verdict === 'INCONCLUSIVE').length
  const pass = results.filter(r => r.verdict === 'PASS').length
  const exitCode = fail > 0 ? 1 : inconclusive > 0 ? 2 : 0
  console.log(`\n# SUMMARY MODE=${OFFLINE ? 'OFFLINE' : 'ONLINE'} CASE=${OFFLINE ? CASE : '-'} TOTAL=${results.length} PASS=${pass} FAIL=${fail} INCONCLUSIVE=${inconclusive} EXIT=${exitCode}`)
  // 保留 AC-1 / AC-4 变量供审计语义（不参与额外网络请求）
  void ac1; void ac4
  process.exit(exitCode)
}

main().catch(err => {
  console.error(`[verify-hub502-api-ac] ERROR: ${safeText(err?.message ?? err)}`)
  process.exit(2)
})
