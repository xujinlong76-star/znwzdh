#!/usr/bin/env node
/**
 * A6 G4 Payload 实测脚本：
 *  1. 静态首屏 JS 预算：调用 scripts/check-bundle-budget.mjs --json，提取 /、/offline、/scenes、/search；
 *  2. 懒加载隔离实证：检查 / 的初始 chunk 与全量 static/chunks 中是否含 spotlight-quickjump-listbox /
 *     /api/hub/scenes / pwa-home-guide-copy，证明 A6 新增代码零泄漏进首页初始 JS；
 *  3. 运行时 HTML / RSC Flight / 响应体字节实测：调用 scripts/html-budget.mjs --url=<base>/ --json，
 *     并实测 /、/offline、/llms.txt、/manifest.webmanifest、/api/hub/scenes 的 raw 与 gzip 字节。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { runInNewContext } from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..', '..')
const LOGS = join(HERE, 'logs')
mkdirSync(LOGS, { recursive: true })

function argVal(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

// 本脚本只测本机起的站：--base 必须是 loopback，拒绝把任意远程响应写进证据文件
// （CodeQL js/http-to-file-access #365）。校验失败 fail-closed，不回退、不继续。
function loopbackBase(raw) {
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`--base 不是合法 URL: ${raw}`)
  }
  const host = url.hostname.toLowerCase()
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
    throw new Error(`--base 只允许 loopback（127.0.0.1/localhost/::1），收到 host=${host}`)
  }
  if (url.protocol !== 'http:' || url.username || url.password || url.search || url.hash) {
    throw new Error('--base 只允许无凭据、无查询串的 http:// loopback 地址')
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error(`--base 不允许带路径，收到 pathname=${url.pathname}`)
  }
  const port = url.port ? `:${url.port}` : ''
  return host === '[::1]' ? `http://[::1]${port}` : `http://${host}${port}`
}

const BASE = loopbackBase(argVal('base', 'http://127.0.0.1:13111'))
const DIST_DIR = process.env.NEXT_DIST_DIR || '.next'
const APP_DIR = join(ROOT, 'apps', 'web', DIST_DIR)

// 1. check-bundle-budget.mjs --json
let bundleJson = null
let bundleExit = 0
try {
  const raw = execFileSync(process.execPath, [join(ROOT, 'scripts/check-bundle-budget.mjs'), '--json'], {
    cwd: ROOT,
    env: { ...process.env, NEXT_DIST_DIR: DIST_DIR },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  bundleJson = JSON.parse(raw)
} catch (err) {
  bundleExit = err.status ?? 1
  const out = String(err.stdout ?? '')
  try {
    bundleJson = JSON.parse(out)
  } catch {
    bundleJson = { error: String(err.message), stderr: String(err.stderr ?? '').slice(0, 1000) }
  }
}

const keyRoutes = ['/', '/vm/[mode]', '/offline', '/scenes', '/scenes/[id]', '/search', '/favorites']
const selectedRoutes = Array.isArray(bundleJson?.routes)
  ? bundleJson.routes
      .filter((r) => keyRoutes.includes(r.route))
      .map((r) => ({ route: r.route, bytes: r.bytes, limit: r.limit, delta: r.bytes - r.limit, ok: r.bytes <= r.limit }))
  : []

// 2. 首页初始 chunk vs 懒加载 chunk 指纹审计
const markers = [
  { id: 'spotlight-quickjump-listbox', desc: 'A6 命令面板直达 listbox' },
  { id: '/api/hub/scenes', desc: 'A6 场景包懒拉端点' },
  { id: 'cmd-pwa-guide', desc: 'A6 系统指令 PWA 引导入口' },
  { id: 'pwa-home-guide-copy', desc: 'A6 设为主页引导组件' },
  { id: 'hero-spotlight-trigger', desc: '首页命令面板触发按钮（已在首页内）' },
]

function getHomeInitialChunkFiles() {
  const files = new Set()
  const bmPath = join(APP_DIR, 'build-manifest.json')
  if (existsSync(bmPath)) {
    const bm = JSON.parse(readFileSync(bmPath, 'utf8'))
    for (const f of bm.rootMainFiles ?? []) files.add(f.replace(/^\/?_next\//, '').replace(/^\/+/, ''))
  }
  const crmPath = join(APP_DIR, 'server/app/page_client-reference-manifest.js')
  if (existsSync(crmPath)) {
    const code = readFileSync(crmPath, 'utf8')
    const sandbox = { globalThis: {} }
    runInNewContext(code, sandbox)
    const manifests = sandbox.globalThis.__RSC_MANIFEST ?? {}
    const entry = Object.values(manifests)[0]
    if (entry?.clientModules) {
      for (const mod of Object.values(entry.clientModules)) {
        for (const ch of mod.chunks ?? []) {
          if (typeof ch === 'string' && ch.endsWith('.js')) {
            files.add(ch.replace(/^\/?_next\//, '').replace(/^\/+/, ''))
          }
        }
      }
    }
  }
  const rlmPath = join(APP_DIR, 'server/app/page/react-loadable-manifest.json')
  const asyncFiles = new Set()
  if (existsSync(rlmPath)) {
    const rlm = JSON.parse(readFileSync(rlmPath, 'utf8'))
    for (const entry of Object.values(rlm)) {
      for (const ch of entry.files ?? []) {
        asyncFiles.add(ch.replace(/^\/?_next\//, '').replace(/^\/+/, ''))
      }
    }
  }
  for (const a of asyncFiles) files.delete(a)
  return [...files].filter((f) => f.endsWith('.js'))
}

const homeInitialFiles = getHomeInitialChunkFiles()
const homeInitialHit = {}
for (const m of markers) homeInitialHit[m.id] = []

for (const rel of homeInitialFiles) {
  const fp = join(APP_DIR, rel)
  if (!existsSync(fp)) continue
  const text = readFileSync(fp, 'utf8')
  for (const m of markers) {
    if (text.includes(m.id)) {
      homeInitialHit[m.id].push({ chunk: rel, bytes: statSync(fp).size })
    }
  }
}

const chunksDir = join(APP_DIR, 'static/chunks')
const allChunksHit = {}
for (const m of markers) allChunksHit[m.id] = []

function walkChunks(dir) {
  if (!existsSync(dir)) return
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name)
    if (e.isDirectory()) walkChunks(full)
    else if (e.isFile() && e.name.endsWith('.js')) {
      const buf = readFileSync(full)
      const text = buf.toString('utf8')
      const rel = 'static/chunks/' + full.slice(chunksDir.length + 1).replace(/\\/g, '/')
      for (const m of markers) {
        if (text.includes(m.id)) {
          allChunksHit[m.id].push({
            chunk: rel,
            bytes: buf.length,
            gzipBytes: gzipSync(buf).length,
            inHomeInitial: homeInitialFiles.includes(rel),
          })
        }
      }
    }
  }
}
walkChunks(chunksDir)

// 3. html-budget.mjs --url=<BASE>/ --json
let htmlBudgetJson = null
let htmlBudgetExit = 0
try {
  const raw = execFileSync(process.execPath, [join(ROOT, 'scripts/html-budget.mjs'), `--url=${BASE}/`, '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  htmlBudgetJson = JSON.parse(raw)
} catch (err) {
  htmlBudgetExit = err.status ?? 1
  const out = String(err.stdout ?? '')
  try {
    htmlBudgetJson = JSON.parse(out)
  } catch {
    htmlBudgetJson = { error: String(err.message), stderr: String(err.stderr ?? '').slice(0, 1000) }
  }
}

const ALLOWED_CONTENT_TYPES = [
  'text/html',
  'text/plain',
  'application/json',
  'application/manifest+json',
  'application/javascript',
  'text/css',
  'application/octet-stream',
]

function sanitizeContentType(raw) {
  const mime = String(raw ?? '').split(';')[0].trim().toLowerCase()
  const matched = ALLOWED_CONTENT_TYPES.find((item) => item === mime)
  return matched ?? 'other'
}

function sanitizeChunkSrc(raw) {
  if (typeof raw !== 'string') return null
  if (!/^\/_next\/static\/chunks\/[A-Za-z0-9_.\-/]+\.js$/.test(raw)) return null
  if (raw.includes('..')) return null
  return raw
}

// 4. 运行时关键路由字节实测（raw + gzip + elapsed）
const routePaths = ['/', '/offline', '/llms.txt', '/manifest.webmanifest', '/api/hub/scenes']
const runtimeRoutes = []
for (const p of routePaths) {
  const url = `${BASE}${p}`
  const started = Date.now()
  const res = await fetch(url, { headers: { 'accept-encoding': 'identity' } })
  const buf = Buffer.from(await res.arrayBuffer())
  const elapsedMs = Date.now() - started
  const rawBytes = buf.length
  const gzipBytes = gzipSync(buf).length
  runtimeRoutes.push({
    path: p,
    status: Number(res.status) || 0,
    contentType: sanitizeContentType(res.headers.get('content-type')),
    rawBytes,
    rawKb: Number((rawBytes / 1024).toFixed(2)),
    gzipBytes,
    gzipKb: Number((gzipBytes / 1024).toFixed(2)),
    elapsedMs: Number(elapsedMs) || 0,
  })
}

// 5. 实际首页 HTML 引用的 <script src="/_next/static/chunks/..."> 统计（与构建 manifest 交叉验证）
const homeHtmlRes = await fetch(`${BASE}/`, { headers: { 'accept-encoding': 'identity' } })
const homeHtml = await homeHtmlRes.text()
const scriptSrcs = [...new Set([...homeHtml.matchAll(/src="(\/_next\/static\/chunks\/[^"]+\.js)"/g)].map((m) => sanitizeChunkSrc(m[1])).filter(Boolean))]
const appDirResolved = resolve(APP_DIR)
const htmlScriptCheck = { scriptCount: scriptSrcs.length, totalRawBytes: 0, totalGzipBytes: 0, markerHits: {} }
for (const m of markers) htmlScriptCheck.markerHits[m.id] = []
for (const src of scriptSrcs) {
  const fp = resolve(appDirResolved, src.replace(/^\/_next\//, ''))
  if (!fp.startsWith(`${appDirResolved}\\`) && !fp.startsWith(`${appDirResolved}/`)) continue
  if (!existsSync(fp)) continue
  const buf = readFileSync(fp)
  htmlScriptCheck.totalRawBytes += buf.length
  htmlScriptCheck.totalGzipBytes += gzipSync(buf).length
  const text = buf.toString('utf8')
  for (const m of markers) {
    if (text.includes(m.id)) htmlScriptCheck.markerHits[m.id].push({ chunkIndex: scriptSrcs.indexOf(src), bytes: buf.length })
  }
}

const report = {
  timestamp: new Date().toISOString(),
  baseUrl: BASE,
  distDir: DIST_DIR,
  bundleBudget: {
    exitCode: bundleExit,
    bundler: bundleJson?.bundler ?? null,
    totalRoutes: bundleJson?.routes?.length ?? 0,
    violationCount: bundleJson?.violations?.length ?? null,
    violations: bundleJson?.violations ?? [],
    selectedRoutes,
  },
  homeInitialChunkCount: homeInitialFiles.length,
  lazyIsolation: {
    markers: markers.map((m) => ({
      ...m,
      inHomeInitialManifest: homeInitialHit[m.id],
      inHomeHtmlScripts: htmlScriptCheck.markerHits[m.id],
      allChunks: allChunksHit[m.id],
    })),
    homeHtmlScriptStats: {
      scriptCount: htmlScriptCheck.scriptCount,
      totalRawBytes: htmlScriptCheck.totalRawBytes,
      totalRawKb: Number((htmlScriptCheck.totalRawBytes / 1024).toFixed(1)),
      totalGzipBytes: htmlScriptCheck.totalGzipBytes,
      totalGzipKb: Number((htmlScriptCheck.totalGzipBytes / 1024).toFixed(1)),
    },
  },
  htmlBudget: {
    exitCode: htmlBudgetExit,
    ...htmlBudgetJson,
  },
  runtimeRoutes,
}

writeFileSync(join(LOGS, 'g4-payload.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')

const lines = [
  `# A6 G4 Payload Measurement (${report.timestamp})`,
  `BASE=${BASE} DIST_DIR=${DIST_DIR} BUNDLER=${report.bundleBudget.bundler}`,
  `BUNDLE_BUDGET_EXIT=${bundleExit} VIOLATIONS=${report.bundleBudget.violationCount}`,
  ...selectedRoutes.map((r) => `  ROUTE ${r.route}: ${(r.bytes / 1024).toFixed(1)} KB / limit ${(r.limit / 1024).toFixed(1)} KB (${r.ok ? 'PASS' : 'FAIL'}, delta=${r.delta} B)`),
  '',
  `HTML_BUDGET_EXIT=${htmlBudgetExit} OK=${htmlBudgetJson?.ok}`,
  `  HTML=${htmlBudgetJson?.kb} KB (budget ${htmlBudgetJson?.budgetKb} KB) | FLIGHT=${htmlBudgetJson?.flightKb} KB (${htmlBudgetJson?.flightChunks} chunks, budget ${htmlBudgetJson?.flightBudgetKb} KB) | COMPLETE=${htmlBudgetJson?.complete}`,
  '',
  `HOME_HTML_SCRIPTS: count=${htmlScriptCheck.scriptCount}, raw=${report.lazyIsolation.homeHtmlScriptStats.totalRawKb} KB, gzip=${report.lazyIsolation.homeHtmlScriptStats.totalGzipKb} KB`,
  'LAZY_ISOLATION:',
  ...report.lazyIsolation.markers.map((m) =>
    `  - ${m.id}: homeManifest=${m.inHomeInitialManifest.length} homeHtml=${m.inHomeHtmlScripts.length} asyncTotal=${m.allChunks.filter((c) => !c.inHomeInitial).length} allChunks=${m.allChunks.map((c) => `${c.chunk}(${(c.bytes / 1024).toFixed(1)}KB,gz=${(c.gzipBytes / 1024).toFixed(1)}KB,initial=${c.inHomeInitial})`).join(', ')}`,
  ),
  '',
  'RUNTIME_ROUTES:',
  ...runtimeRoutes.map((r) => `  - ${r.path}: HTTP ${r.status}, raw=${r.rawBytes} B (${r.rawKb} KB), gzip=${r.gzipBytes} B (${r.gzipKb} KB), ${r.elapsedMs}ms`),
]

writeFileSync(join(LOGS, 'g4-payload.txt'), lines.join('\n') + '\n', 'utf8')
console.log(lines.join('\n'))
