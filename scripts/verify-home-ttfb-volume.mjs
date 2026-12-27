#!/usr/bin/env node
/**
 * W1083 · 首页 3 连击 TTFB / 体积降级判据脚本（按 W1075，只读；离线自测不触生产）。
 *
 * 用法：
 *   node scripts/verify-home-ttfb-volume.mjs [--url=https://www.58q8.com/]
 *   node scripts/verify-home-ttfb-volume.mjs --offline --fixtures=scripts/fixtures/home-ttfb-volume --case=pass
 * 退出码（每 verdict 唯一）：PASS=0 WARN=1 DEGRADED=2 VOLUME_REGRESSION=3 INCONCLUSIVE=4
 * 判据（W1075 §三）：
 *   - 同页 3 连击，以 hit2/hit3 热态定级；仅 hit1 冷启单独记录，不拿 hit1 报故障。
 *   - 热态 TTFB(max hit2,hit3)：≤500 PASS / 500–1500 WARN / >1500 且 hit2+hit3 均超线
 *     且伴 degradedCatalog:true（值匹配，禁字段名包含匹配）或可见横幅 ≥2/3 才判 DEGRADED。
 *   - 字节数独立轴：≤600KB PASS / 600–900 WARN / >900KB VOLUME_REGRESSION。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const valueOf = (k) => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? null
const OFFLINE = args.includes('--offline')
const FIXTURES = valueOf('fixtures')
const CASE = valueOf('case') ?? 'pass'
const URL = valueOf('url') ?? 'https://www.58q8.com/'
const TIMEOUT_MS = 30_000
const KB = 1024
const EXIT = { PASS: 0, WARN: 1, DEGRADED: 2, VOLUME_REGRESSION: 3, INCONCLUSIVE: 4 }

function safeText(v) {
  return String(v ?? '')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s?@]+@/gi, '$1***REDACTED***@')
    .replace(/(?:\?|&)(token|key|secret|password|auth)=[^&\s]+/gi, '$1$2=***REDACTED***')
}

/** 禁字段名包含匹配：必须匹配值 true 或可见横幅文案（W1075 §四） */
function detectDegraded(body) {
  const s = String(body ?? '')
  const degradedTrue = /degradedCatalog"\s*:\s*true/.test(s) || /degradedCatalog:\s*true/.test(s)
  const banner = s.includes('导航数据暂时取不到') || s.includes('HubDegradedNotice')
  return { degradedTrue, banner }
}

async function probeHit(url, fixture) {
  if (fixture?.fetchError) {
    return { hit: 0, status: 0, bytes: 0, chars: 0, ttfbMs: 0, totalMs: 0, xcache: '-', degradedTrue: false, banner: false, fetchError: true }
  }
  if (OFFLINE) {
    // 离线夹具用 bytes 显式声明体积、marker 模拟可见降级证据，避免把 MB 级 HTML 塞进仓库
    const marker = String(fixture?.marker ?? '')
    const body = String(fixture?.body ?? '') + marker
    return {
      hit: 0, status: fixture?.status ?? 200,
      bytes: Number(fixture?.bytes ?? Buffer.byteLength(body)),
      chars: Number(fixture?.chars ?? body.length),
      ttfbMs: Number(fixture?.ttfbMs ?? 0), totalMs: Number(fixture?.totalMs ?? 0),
      xcache: fixture?.xcache ?? '-', ...detectDegraded(body), fetchError: false,
    }
  }
  const t0 = Date.now()
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'cache-control': 'no-cache', 'accept-encoding': 'gzip' },
    })
    const ttfbMs = Date.now() - t0
    const body = await res.text()
    const totalMs = Date.now() - t0
    return {
      hit: 0, status: res.status, bytes: Buffer.byteLength(body), chars: body.length,
      ttfbMs, totalMs, xcache: res.headers.get('x-cache') ?? '-',
      ...detectDegraded(body), fetchError: false,
    }
  } catch {
    return { hit: 0, status: 0, bytes: 0, chars: 0, ttfbMs: 0, totalMs: 0, xcache: '-', degradedTrue: false, banner: false, fetchError: true }
  }
}

function grade(hits) {
  if (hits.length !== 3 || hits.some(h => h.fetchError || h.status !== 200)) {
    return { verdict: 'INCONCLUSIVE', reason: '3 连击未全部取得 HTTP 200（fetch failed/超时/非 200）' }
  }
  const hot = hits.slice(1) // hit2 / hit3
  const hotTtfbMax = Math.max(...hot.map(h => h.ttfbMs))
  const hotTotalMax = Math.max(...hot.map(h => h.totalMs))
  const bytesMax = Math.max(...hits.map(h => h.bytes))
  const bothOver1500 = hot.every(h => h.ttfbMs > 1500)
  const degradedEvidence = hits.filter(h => h.degradedTrue || h.banner).length >= 2

  // TTFB 轴
  let ttfbGrade = 'PASS'
  if (bothOver1500 && degradedEvidence) ttfbGrade = 'DEGRADED'
  else if (hotTtfbMax > 500) ttfbGrade = 'WARN'
  // 体积轴（独立）
  let volumeGrade = 'PASS'
  if (bytesMax > 900 * KB) volumeGrade = 'VOLUME_REGRESSION'
  else if (bytesMax > 600 * KB) volumeGrade = 'WARN'

  // 总判定优先级：DEGRADED > VOLUME_REGRESSION > WARN > PASS
  let verdict = 'PASS'
  if (ttfbGrade === 'DEGRADED') verdict = 'DEGRADED'
  else if (volumeGrade === 'VOLUME_REGRESSION') verdict = 'VOLUME_REGRESSION'
  else if (ttfbGrade === 'WARN' || volumeGrade === 'WARN' || hotTotalMax > 1500) verdict = 'WARN'

  const reason = `hotTtfbMax=${hotTtfbMax}ms(hit2=${hot[0].ttfbMs},hit3=${hot[1].ttfbMs}) hotTotalMax=${hotTotalMax}ms bytesMax=${bytesMax} degradedEvidence=${degradedEvidence} ttfbGrade=${ttfbGrade} volumeGrade=${volumeGrade} coldHit1=${hits[0].ttfbMs}ms`
  return { verdict, reason }
}

async function main() {
  let fixtureSet = null
  if (OFFLINE) {
    if (!FIXTURES) { console.log('✖ --offline 需要 --fixtures=<dir>'); process.exit(EXIT.INCONCLUSIVE) }
    const file = join(resolve(ROOT, FIXTURES), `${CASE}.json`)
    if (!existsSync(file)) { console.log(`✖ 离线夹具不存在: ${safeText(file)}`); process.exit(EXIT.INCONCLUSIVE) }
    fixtureSet = JSON.parse(readFileSync(file, 'utf8'))
  }

  const hits = []
  for (let i = 1; i <= 3; i++) {
    const h = await probeHit(URL, fixtureSet ? fixtureSet[`hit${i}`] : undefined)
    h.hit = i
    hits.push(h)
    console.log(`HIT=${i} | HTTP=${h.status} BYTES=${h.bytes} CHARS=${h.chars} TTFB=${h.ttfbMs}ms TOTAL=${h.totalMs}ms XCACHE=${h.xcache} degradedTrue=${h.degradedTrue} banner=${h.banner} fetchError=${h.fetchError}`)
  }
  const g = grade(hits)
  const code = EXIT[g.verdict]
  console.log(`\n# VERDICT=${g.verdict} EXIT=${code} | ${g.reason}`)
  console.log(`# CMD=node scripts/verify-home-ttfb-volume.mjs${OFFLINE ? ` --offline --fixtures=${FIXTURES} --case=${CASE}` : ` --url=${URL}`}`)
  process.exit(code)
}

main().catch(err => {
  console.error(`[verify-home-ttfb-volume] ERROR: ${safeText(err?.message ?? err)}`)
  process.exit(EXIT.INCONCLUSIVE)
})
