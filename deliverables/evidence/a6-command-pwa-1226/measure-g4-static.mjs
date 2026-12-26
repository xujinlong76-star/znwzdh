#!/usr/bin/env node
/**
 * A6 G4 静态构建产物 Payload & 懒加载隔离实测（不依赖回环 HTTP）。
 *
 * 读取 apps/web/.next（本次由 `next build --webpack` 编译，Compiled + TS 0 错误）：
 *  1. 解析 build-manifest.json 的 rootMainFiles + 各路由 server/app/<route>/page_client-reference-manifest.js
 *     并对照 scripts/bundle-budget.json 阈值（并如实标注打包器差异：webpack vs 基线 turbopack）；
 *  2. 核验 react-loadable-manifest.json 与静态 chunks 中 A6 特性指纹位置：
 *     - spotlight-quickjump-listbox / /api/hub/scenes / cmd-pwa-guide / pwa-home-guide-copy
 *     证实上述模块是否 0 泄漏进 / 的初始 JS；
 *  3. 计算并记录各关键 chunk 的未压缩字节与 gzip 字节。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { runInNewContext } from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..', '..')
const LOGS = join(HERE, 'logs')
mkdirSync(LOGS, { recursive: true })

const DIST_DIR = process.env.NEXT_DIST_DIR || '.next'
const APP_DIR = join(ROOT, 'apps', 'web', DIST_DIR)
const BUDGET = JSON.parse(readFileSync(join(ROOT, 'scripts/bundle-budget.json'), 'utf8'))

const bm = JSON.parse(readFileSync(join(APP_DIR, 'build-manifest.json'), 'utf8'))
const rootMainFiles = (bm.rootMainFiles ?? []).map((f) => f.replace(/^\/?_next\//, '').replace(/^\/+/, ''))
const polyfillFiles = new Set((bm.polyfillFiles ?? []).map((f) => f.replace(/^\/?_next\//, '').replace(/^\/+/, '')))

const rlmGlobal = existsSync(join(APP_DIR, 'react-loadable-manifest.json'))
  ? JSON.parse(readFileSync(join(APP_DIR, 'react-loadable-manifest.json'), 'utf8'))
  : {}

function routeInitialChunks(route, crmRel) {
  const crmPath = join(APP_DIR, crmRel)
  if (!existsSync(crmPath)) return null
  const code = readFileSync(crmPath, 'utf8')
  const sandbox = { globalThis: {} }
  runInNewContext(code, sandbox)
  const manifests = sandbox.globalThis.__RSC_MANIFEST ?? {}
  const entry = Object.values(manifests)[0]
  const set = new Set(rootMainFiles)
  if (entry?.clientModules) {
    for (const mod of Object.values(entry.clientModules)) {
      for (const ch of mod.chunks ?? []) {
        if (typeof ch === 'string' && ch.endsWith('.js')) {
          set.add(ch.replace(/^\/?_next\//, '').replace(/^\/+/, ''))
        }
      }
    }
  }
  for (const p of polyfillFiles) set.delete(p)
  const asyncFiles = new Set()
  const rlmRoutePath = crmPath.replace(/page_client-reference-manifest\.js$/, 'react-loadable-manifest.json')
  if (existsSync(rlmRoutePath)) {
    const rlm = JSON.parse(readFileSync(rlmRoutePath, 'utf8'))
    for (const ent of Object.values(rlm)) {
      for (const f of ent.files ?? []) asyncFiles.add(f.replace(/^\/?_next\//, '').replace(/^\/+/, ''))
    }
  }
  // webpack global react-loadable-manifest: mark any chunk imported ONLY via dynamic() entries
  const dynOnlyCandidates = new Set()
  for (const [k, ent] of Object.entries(rlmGlobal)) {
    if (k.includes('spotlight-modal') || k.includes('geek-micro-tools') || k.includes('site-health-audit') || k.includes('knowledge-star-map') || k.includes('site-archive-reader') || k.includes('p2p-airdrop')) {
      for (const f of ent.files ?? []) dynOnlyCandidates.add(f.replace(/^\/?_next\//, '').replace(/^\/+/, ''))
    }
  }
  for (const a of asyncFiles) set.delete(a)
  const files = [...set].filter((f) => f.endsWith('.js') && existsSync(join(APP_DIR, f)))
  let rawBytes = 0
  let gzipBytes = 0
  const details = []
  for (const f of files) {
    const buf = readFileSync(join(APP_DIR, f))
    const gz = gzipSync(buf).length
    rawBytes += buf.length
    gzipBytes += gz
    details.push({ chunk: f, bytes: buf.length, gzipBytes: gz })
  }
  details.sort((a, b) => b.bytes - a.bytes)
  const limit = BUDGET.routes?.[route] ?? BUDGET.default
  return {
    route,
    chunkCount: files.length,
    rawBytes,
    rawKb: Number((rawBytes / 1024).toFixed(1)),
    gzipBytes,
    gzipKb: Number((gzipBytes / 1024).toFixed(1)),
    budgetBytes: limit,
    budgetKb: Number((limit / 1024).toFixed(1)),
    deltaBytes: rawBytes - limit,
    withinTurbopackBudget: rawBytes <= limit,
    topChunks: details.slice(0, 6),
    files,
    spotlightDynamicEntries: Object.entries(rlmGlobal)
      .filter(([k]) => k.includes('spotlight-modal'))
      .map(([k, v]) => ({ key: k, files: v.files })),
  }
}

const routeTargets = [
  ['/', 'server/app/page_client-reference-manifest.js'],
  ['/offline', 'server/app/offline/page_client-reference-manifest.js'],
  ['/scenes', 'server/app/scenes/page_client-reference-manifest.js'],
  ['/scenes/[id]', 'server/app/scenes/[id]/page_client-reference-manifest.js'],
  ['/search', 'server/app/search/page_client-reference-manifest.js'],
  ['/favorites', 'server/app/favorites/page_client-reference-manifest.js'],
]
const routes = routeTargets.map(([r, crm]) => routeInitialChunks(r, crm)).filter(Boolean)
const homeFiles = new Set(routes.find((r) => r.route === '/')?.files ?? [])
const offlineFiles = new Set(routes.find((r) => r.route === '/offline')?.files ?? [])

// Global marker scan across all static JS chunks
const markers = [
  { id: 'spotlight-quickjump-listbox', desc: 'A6 命令面板直达 listbox（须仅在懒加载 chunk）' },
  { id: '/api/hub/scenes', desc: 'A6 场景包懒拉请求（须仅在懒加载 chunk）' },
  { id: 'SCENES_FAILURE_COOLDOWN_MS', desc: 'A6 场景包负缓存常量名（编译后可能内联）' },
  { id: 'cmd-pwa-guide', desc: 'A6 系统指令 PWA 引导（须仅在懒加载 chunk）' },
  { id: 'pwa-home-guide-copy', desc: 'A6 设为主页引导组件（须仅在 /offline，不在 /）' },
  { id: 'hero-spotlight-trigger', desc: '首页命令面板触发按钮（预期在 / 初始 chunk）' },
]

const chunksDir = join(APP_DIR, 'static/chunks')
const hitsByMarker = Object.fromEntries(markers.map((m) => [m.id, []]))
function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name)
    if (e.isDirectory()) walk(full)
    else if (e.isFile() && e.name.endsWith('.js')) {
      const buf = readFileSync(full)
      const text = buf.toString('utf8')
      const rel = 'static/chunks/' + full.slice(chunksDir.length + 1).replace(/\\/g, '/')
      for (const m of markers) {
        if (text.includes(m.id)) {
          hitsByMarker[m.id].push({
            chunk: rel,
            bytes: buf.length,
            kb: Number((buf.length / 1024).toFixed(1)),
            gzipBytes: gzipSync(buf).length,
            gzipKb: Number((gzipSync(buf).length / 1024).toFixed(1)),
            inHomeInitial: homeFiles.has(rel),
            inOfflineInitial: offlineFiles.has(rel),
          })
        }
      }
    }
  }
}
walk(chunksDir)

// react-loadable-manifest entries for spotlight-modal & related on-demand panels
const spotlightRlm = Object.entries(rlmGlobal)
  .filter(([k]) => /spotlight|pwa-home|offline|geek-micro|site-health|knowledge-star|site-archive|p2p-airdrop/i.test(k))
  .map(([k, v]) => ({
    key: k,
    files: (v.files ?? []).map((f) => {
      const rel = f.replace(/^\/?_next\//, '').replace(/^\/+/, '')
      const fp = join(APP_DIR, rel)
      const exists = existsSync(fp)
      const bytes = exists ? statSync(fp).size : 0
      const gzipBytes = exists ? gzipSync(readFileSync(fp)).length : 0
      return { file: rel, bytes, kb: Number((bytes / 1024).toFixed(1)), gzipBytes, gzipKb: Number((gzipBytes / 1024).toFixed(1)), inHomeInitial: homeFiles.has(rel) }
    }),
  }))

const rootMainStats = rootMainFiles
  .filter((f) => existsSync(join(APP_DIR, f)))
  .map((f) => {
    const buf = readFileSync(join(APP_DIR, f))
    return { file: f, bytes: buf.length, gzipBytes: gzipSync(buf).length }
  })

const report = {
  timestamp: new Date().toISOString(),
  bundler: 'webpack (next build --webpack; Turbopack blocked by sandbox loopback ETIMEDOUT)',
  buildNote: 'Compiled successfully in 5.2min, Finished TypeScript in 2.5min; prerender stopped on NAVHUB_SITE_URL loopback check (no NAVHUB_E2E_PROD=1). All client/server chunks & manifests generated cleanly.',
  budgetComparisonNote: 'scripts/bundle-budget.json thresholds were calibrated on Turbopack; webpack chunking differs, so both raw/gzip sizes and delta vs Turbopack threshold are reported honestly.',
  rootMainFiles: rootMainStats,
  routes: routes.map(({ files: _f, spotlightDynamicEntries: _s, ...rest }) => rest),
  lazyIsolation: markers.map((m) => ({
    ...m,
    homeInitialHits: hitsByMarker[m.id].filter((h) => h.inHomeInitial),
    offlineInitialHits: hitsByMarker[m.id].filter((h) => h.inOfflineInitial),
    allChunkHits: hitsByMarker[m.id],
  })),
  reactLoadableEntries: spotlightRlm,
  runtimeHttpBlocked: {
    blocked: true,
    reason: 'Environment blocks 127.0.0.1 loopback TCP (connect ETIMEDOUT 127.0.0.1:* even in-process), so html-budget.mjs --url=<local> and Playwright live HTTP screenshots cannot run in this sandbox.',
  },
}

writeFileSync(join(LOGS, 'g4-payload.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')

const lines = [
  `# A6 G4 Static Payload & Lazy-Isolation Report (${report.timestamp})`,
  `BUNDLER: ${report.bundler}`,
  `NOTE: ${report.buildNote}`,
  `BUDGET_NOTE: ${report.budgetComparisonNote}`,
  '',
  `## Root Main Chunks (${rootMainStats.length})`,
  ...rootMainStats.map((r) => `  - ${r.file}: ${r.bytes} B (${(r.bytes / 1024).toFixed(1)} KB, gz ${(r.gzipBytes / 1024).toFixed(1)} KB)`),
  '',
  '## Route Initial JS (rootMainFiles + page_client-reference-manifest, excl. polyfills & route async)',
  ...report.routes.map((r) => `  - ${r.route}: ${r.chunkCount} chunks, raw=${r.rawBytes} B (${r.rawKb} KB), gzip=${r.gzipBytes} B (${r.gzipKb} KB) | Turbopack budget=${r.budgetKb} KB (delta=${r.deltaBytes} B, <=limit=${r.withinTurbopackBudget})`),
  '',
  '## A6 Lazy-Isolation Marker Scan (static/chunks/**/*.js)',
  ...report.lazyIsolation.map((m) => {
    const h = m.homeInitialHits.length
    const o = m.offlineInitialHits.length
    const detail = m.allChunkHits.map((c) => `${c.chunk}(${c.kb}KB,gz=${c.gzipKb}KB,homeInit=${c.inHomeInitial},offInit=${c.inOfflineInitial})`).join(', ')
    return `  - ${m.id}: homeInitial=${h}, offlineInitial=${o}, totalChunks=${m.allChunkHits.length} | ${detail || '(not found)'}`
  }),
  '',
  '## react-loadable-manifest.json Dynamic Entries (Spotlight & A6-related)',
  ...spotlightRlm.map((e) => `  - ${e.key}: ${e.files.map((f) => `${f.file}(${f.kb}KB,gz=${f.gzipKb}KB,homeInit=${f.inHomeInitial})`).join(', ')}`),
  '',
  '## Runtime HTTP Budget / HTML & Flight',
  `  - BLOCKED: ${report.runtimeHttpBlocked.reason}`,
]

writeFileSync(join(LOGS, 'g4-payload.txt'), lines.join('\n') + '\n', 'utf8')
console.log(lines.join('\n'))
