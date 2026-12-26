#!/usr/bin/env node
/**
 * A4 决策对比台 webpack 产物 Payload 增量与零泄露扫描脚本。
 *
 * 读取 apps/web/<distDir> 下的 build-manifest / prerender-manifest /
 * routes-manifest / server/app/**_client-reference-manifest.js，
 * 计算 /compare/desk、/compare、/site/[id] 初始 JS（raw + gzip）与增量，
 * 并全量扫描 static/chunks/*.js 核对懒加载隔离与服务端文案/种子零泄露。
 *
 * 用法：
 *   node deliverables/a4-compare-desk-evidence/measure-a4-payload.mjs --dist-dir=.next-a4-close-wp
 */
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')

function getArg(name, fallback) {
  const prefix = `--${name}=`
  const hit = process.argv.find((a) => a.startsWith(prefix))
  return hit ? hit.slice(prefix.length) : fallback
}

const distDir = getArg('dist-dir', process.env.NEXT_DIST_DIR || '.next-a4-close-wp')
const outPath = resolve(REPO_ROOT, getArg('out', 'deliverables/a4-compare-desk-evidence/payload-wp.json'))
const distRoot = resolve(REPO_ROOT, 'apps', 'web', distDir)

function readFileBufferSafe(filePath) {
  let fd
  try {
    fd = openSync(filePath, 'r')
    if (!fstatSync(fd).isFile()) return null
    return readFileSync(fd)
  } catch {
    return null
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // 关闭 fd 失败不影响已读取结果
      }
    }
  }
}

try {
  readdirSync(distRoot)
} catch {
  throw new Error(`找不到构建目录：${distRoot}`)
}

const readJsonSafe = (p) => {
  const buf = readFileBufferSafe(p)
  return buf ? JSON.parse(buf.toString('utf8')) : null
}

const buildManifest = readJsonSafe(join(distRoot, 'build-manifest.json'))
const appBuildManifest = readJsonSafe(join(distRoot, 'app-build-manifest.json'))
const prerenderManifest = readJsonSafe(join(distRoot, 'prerender-manifest.json'))
const routesManifest = readJsonSafe(join(distRoot, 'routes-manifest.json'))

const sizeCache = new Map()
function measureChunk(relChunk) {
  const clean = relChunk.replace(/^\/?_next\//, '').replace(/^\/+/, '')
  if (sizeCache.has(clean)) return sizeCache.get(clean)
  const buf = readFileBufferSafe(join(distRoot, clean))
  if (!buf) {
    const miss = { file: clean, bytes: 0, gzBytes: 0, missing: true }
    sizeCache.set(clean, miss)
    return miss
  }
  const info = { file: clean, bytes: buf.length, gzBytes: gzipSync(buf).length, missing: false }
  sizeCache.set(clean, info)
  return info
}

function loadClientRefManifestChunks(routeKey) {
  const candidates = [
    join(distRoot, 'server', 'app', routeKey, 'page_client-reference-manifest.js'),
    join(distRoot, 'server', 'app', `${routeKey}_client-reference-manifest.js`),
  ]
  let hit = null
  let buf = null
  for (const candidate of candidates) {
    const data = readFileBufferSafe(candidate)
    if (data) {
      hit = candidate
      buf = data
      break
    }
  }
  if (!hit || !buf) return { present: false, chunks: [] }
  const code = buf.toString('utf8')
  const sandbox = { globalThis: {} }
  vm.runInNewContext(code, sandbox, { filename: hit })
  const rscMap = sandbox.globalThis.__RSC_MANIFEST ?? {}
  const key = Object.keys(rscMap).find((k) => k.includes(`/${routeKey}/page`) || k === `/${routeKey}/page`) ?? Object.keys(rscMap)[0]
  const entry = key ? rscMap[key] : null
  if (!entry) return { present: true, chunks: [] }
  const set = new Set()
  const addChunk = (c) => {
    if (typeof c !== 'string') return
    const norm = c.replace(/^\/?_next\//, '').replace(/^\/+/, '')
    if (norm.endsWith('.js')) set.add(norm)
  }
  for (const list of Object.values(entry.entryJSFiles ?? {})) {
    if (Array.isArray(list)) list.forEach(addChunk)
  }
  for (const mod of Object.values(entry.clientModules ?? {})) {
    if (mod && Array.isArray(mod.chunks)) mod.chunks.forEach(addChunk)
  }
  for (const mod of Object.values(entry.ssrModuleMapping ?? {})) {
    if (mod && Array.isArray(mod.chunks)) mod.chunks.forEach(addChunk)
  }
  return { present: true, chunks: [...set] }
}

function collectRouteInitial(routeKey) {
  const set = new Set()
  const appBuildKey = `/${routeKey}/page`
  const appBuildFiles = appBuildManifest?.pages?.[appBuildKey]
  const hasAppBuildEntry = Array.isArray(appBuildFiles)
  if (hasAppBuildEntry) {
    for (const f of appBuildFiles) {
      if (typeof f === 'string' && f.endsWith('.js')) set.add(f.replace(/^\/?_next\//, ''))
    }
  }
  const ref = loadClientRefManifestChunks(routeKey)
  for (const f of ref.chunks) set.add(f)

  for (const f of buildManifest?.rootMainFiles ?? []) {
    if (typeof f === 'string' && f.endsWith('.js')) set.add(f.replace(/^\/?_next\//, ''))
  }
  for (const f of buildManifest?.polyfillFiles ?? []) {
    if (typeof f === 'string' && f.endsWith('.js')) set.add(f.replace(/^\/?_next\//, ''))
  }

  const files = [...set].sort().map(measureChunk)
  const bytes = files.reduce((s, f) => s + f.bytes, 0)
  const gzBytes = files.reduce((s, f) => s + f.gzBytes, 0)
  return {
    routeKey,
    hasAppBuildEntry,
    hasClientRefManifest: ref.present,
    initial: {
      count: files.length,
      bytes,
      gzBytes,
      files,
    },
  }
}

function walkJs(dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, ent.name)
    if (ent.isDirectory()) walkJs(abs, out)
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(abs)
  }
  return out
}

const routeDesk = collectRouteInitial('compare/desk')
const routeCompare = collectRouteInitial('compare')
const routeSite = collectRouteInitial('site/[id]')

const deskSet = new Set(routeDesk.initial.files.map((f) => f.file))
const compareSet = new Set(routeCompare.initial.files.map((f) => f.file))
const siteSet = new Set(routeSite.initial.files.map((f) => f.file))

const chunksRoot = join(distRoot, 'static', 'chunks')
let allChunks = []
try {
  allChunks = walkJs(chunksRoot).sort()
} catch {
  allChunks = []
}

const MARKERS = {
  controlsMarker: '搜站名或域名',
  noEvidenceLiteral: '暂无证据',
  compareDeskCuratedSublink: '子站种子清单',
  compareDeskToolFacts: '官网核验（tool-facts）',
  compareDeskSeedFallback: '种子快照（无实时存活数据）',
  navJsonSeedMarker: 'navigation.json',
  brokenNoticeMarker: '已失效，已自动给出平替',
  waybackMarker: 'web.archive.org',
}

const scan = Object.fromEntries(Object.keys(MARKERS).map((k) => [k, []]))
for (const abs of allChunks) {
  const rel = relative(distRoot, abs).replaceAll('\\', '/')
  const buf = readFileSync(abs)
  const text = buf.toString('utf8')
  const gzBytes = gzipSync(buf).length
  for (const [key, needle] of Object.entries(MARKERS)) {
    if (text.includes(needle)) {
      scan[key].push({
        chunk: rel,
        bytes: buf.length,
        gzBytes,
        inDeskInit: deskSet.has(rel),
        inCompareInit: compareSet.has(rel),
        inSiteInit: siteSet.has(rel),
      })
    }
  }
}

const report = {
  distDir,
  totalClientJsChunks: allChunks.length,
  manifestsPresent: {
    buildManifest: Boolean(buildManifest),
    appBuildManifest: Boolean(appBuildManifest),
    prerenderManifest: Boolean(prerenderManifest),
    routesManifest: Boolean(routesManifest),
  },
  routes: {
    'compare/desk': routeDesk,
    compare: routeCompare,
    'site/[id]': routeSite,
  },
  deltaDeskVsCompare: {
    bytes: routeDesk.initial.bytes - routeCompare.initial.bytes,
    gzBytes: routeDesk.initial.gzBytes - routeCompare.initial.gzBytes,
    chunkCount: routeDesk.initial.count - routeCompare.initial.count,
  },
  scan,
}

mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
console.log(
  `[measure-a4-payload] wrote ${outPath} | chunks=${allChunks.length} | desk=${routeDesk.initial.bytes}/${routeDesk.initial.gzBytes} (${routeDesk.initial.count}) | compare=${routeCompare.initial.bytes}/${routeCompare.initial.gzBytes} (${routeCompare.initial.count}) | delta=${report.deltaDeskVsCompare.bytes}/${report.deltaDeskVsCompare.gzBytes} (${report.deltaDeskVsCompare.chunkCount})`,
)
for (const [k, hits] of Object.entries(scan)) {
  console.log(`  scan.${k}: ${hits.length}${hits.length && hits.length <= 3 ? ' ' + hits.map((h) => `${h.chunk}(inDeskInit=${h.inDeskInit})`).join(',') : ''}`)
}
