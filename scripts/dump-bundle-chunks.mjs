#!/usr/bin/env node
/**
 * bundle 首屏 chunk 归因诊断（只读，不改预算、不改代码）。
 *
 * 口径与 scripts/check-bundle-budget.mjs 的 Turbopack 分支完全一致：
 *   rootMainFiles（框架）+ 路由 page_client-reference-manifest.js 的非 async clientModules
 *   − 该路由 react-loadable-manifest.json 的异步 chunk。
 *
 * 输出：指定路由的首屏 chunk 明细（按字节倒序）+ 大 chunk 的内容指纹
 * （关键依赖标记计数 + Turbopack 模块路径抽样），用于定位超标构成。
 *
 * 用法：node scripts/dump-bundle-chunks.mjs [/] [/vm/[mode]] [--top N]
 *   不传路由时默认只量 / 与 /vm/[mode]。
 */
import { readFileSync, existsSync, statSync, mkdirSync, copyFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
// 与 check-bundle-budget.mjs 同款：构建产物在 apps/web/<NEXT_DIST_DIR|.next> 下
const distDir = process.env.NEXT_DIST_DIR ?? '.next'
const appDir = join(repoRoot, 'apps', 'web', distDir)
const toDisk = (f) => f.replace(/^\/_next\//, '')
const kb = (n) => (n / 1024).toFixed(1)

const args = process.argv.slice(2)
let topN = 25
const topIdx = args.indexOf('--top')
if (topIdx >= 0) {
  topN = Number(args[topIdx + 1] ?? 25) || 25
  args.splice(topIdx, 2)
}
// --copy-top <dir>：把 / 的前 8 大路由 chunk 复制到该目录（供 CI 上传 artifact 后本地细查内容）
let copyDir = null
const copyIdx = args.indexOf('--copy-top')
if (copyIdx >= 0) {
  copyDir = args[copyIdx + 1]
  args.splice(copyIdx, 2)
}
const wantedRoutes = args.length ? args : ['/', '/vm/[mode]']

function fileSize(rel) {
  try {
    return statSync(join(appDir, rel)).size
  } catch {
    return 0
  }
}

const manifest = JSON.parse(readFileSync(join(appDir, 'build-manifest.json'), 'utf8'))
const framework = new Set((manifest.rootMainFiles ?? []).map(toDisk))

const loadRscManifest = (routeKey, rel) => {
  const p = join(appDir, 'server', 'app', rel, 'page_client-reference-manifest.js')
  if (!existsSync(p)) return null
  const sandbox = {}
  runInNewContext(readFileSync(p, 'utf8'), sandbox, { timeout: 5000 })
  return sandbox.__RSC_MANIFEST ? sandbox.__RSC_MANIFEST[routeKey] ?? null : null
}

const loadAsyncChunks = (rel) => {
  const p = join(appDir, 'server', 'app', rel, 'react-loadable-manifest.json')
  if (!existsSync(p)) return new Set()
  const j = JSON.parse(readFileSync(p, 'utf8'))
  const set = new Set()
  for (const v of Object.values(j)) for (const f of v?.files ?? []) set.add(toDisk(f))
  return set
}

let budgets = {}
try {
  budgets = JSON.parse(readFileSync(join(repoRoot, 'scripts', 'bundle-budget.json'), 'utf8')).routes ?? {}
} catch {}

// 内容指纹：关键依赖标记（出现次数）+ Turbopack 模块路径抽样
const MARKERS = [
  'createLucideIcon',
  'lucide-react',
  'recharts',
  'monaco-editor',
  'pinyin-pro',
  'framer-motion',
  'zustand',
  'date-fns',
  'zod',
  'better-auth',
  'next-auth',
  'dramas.unified',
  'react-dom',
]
function fingerprint(rel) {
  let src = ''
  try {
    src = readFileSync(join(appDir, rel), 'utf8')
  } catch {
    return { markers: {}, modules: [] }
  }
  const markers = {}
  for (const m of MARKERS) {
    let n = 0
    let i = -1
    while ((i = src.indexOf(m, i + 1)) >= 0) n++
    if (n) markers[m] = n
  }
  const mods = new Set()
  for (const m of src.matchAll(/\[project\]\/([^\s"'\)\]]+)/g)) {
    mods.add(m[1])
    if (mods.size >= 12) break
  }
  // Turbopack 生产产物也可能直接带相对路径
  if (!mods.size) {
    for (const m of src.matchAll(/apps\/web(?:-overlay)?\/src\/([^\s"'\)\]]+)/g)) {
      mods.add('src/' + m[1])
      if (mods.size >= 12) break
    }
  }
  return { markers, modules: [...mods] }
}

for (const routeKey of Object.keys(manifest.pagesChunkGroupBootstrapParams ?? {})) {
  if (!routeKey.endsWith('/page')) continue
  const url = routeKey.replace(/^\/app/, '').replace(/\/page$/, '') || '/'
  if (!wantedRoutes.includes(url)) continue
  const rel = routeKey === '/page' ? '' : routeKey.slice(1, -'/page'.length)
  const asyncChunks = loadAsyncChunks(rel)
  const chunks = new Set(framework)
  const man = loadRscManifest(routeKey, rel)
  if (man) {
    for (const info of Object.values(man.clientModules ?? {})) {
      if (info.async) continue
      for (const c of info.chunks ?? []) chunks.add(toDisk(c))
    }
  }
  const rows = [...chunks]
    .map((c) => ({ file: c, bytes: fileSize(c), framework: framework.has(c) }))
    .filter((r) => !asyncChunks.has(r.file))
    .sort((a, b) => b.bytes - a.bytes)
  const total = rows.reduce((s, r) => s + r.bytes, 0)
  // --copy-top：只对 / 做，把前 8 大路由 chunk 复制出来供本地细查
  if (copyDir && url === '/') {
    mkdirSync(copyDir, { recursive: true })
    rows.filter((r) => !r.framework).slice(0, 8).forEach((r, i) => {
      const name = `#${i + 1}_${r.bytes}B_${r.file.replace('static/chunks/', '')}`
      copyFileSync(join(appDir, r.file), join(copyDir, name))
      console.log(`[copy-top] ${name}`)
    })
  }
  const budget = budgets[url]
  console.log(`\n===== ${url}  total=${total} B (${kb(total)} KB)` +
    (budget ? `  budget=${budget} B (${kb(budget)} KB)  over=${total - budget} B` : '') +
    `  chunks=${rows.length}  framework=${[...framework].reduce((s, f) => s + fileSize(f), 0)} B =====`)
  rows.slice(0, topN).forEach((r, i) => {
    const share = ((r.bytes / total) * 100).toFixed(1)
    console.log(`#${String(i + 1).padStart(2)} ${String(r.bytes).padStart(9)} B (${kb(r.bytes).padStart(8)} KB, ${share}%) ${r.framework ? '[framework]' : '[route]   '} ${r.file}`)
  })
  console.log(`--- 内容指纹（前 ${Math.min(10, rows.length)} 大 chunk）---`)
  for (const r of rows.slice(0, 10)) {
    const fp = fingerprint(r.file)
    const marks = Object.entries(fp.markers).map(([k, v]) => `${k}×${v}`).join(' ') || '(无关键标记)'
    console.log(`  ${r.file} :: ${marks}`)
    if (fp.modules.length) console.log(`      modules: ${fp.modules.join(' | ')}`)
  }
  // 模块→chunk 映射：RSC 清单的 clientModules 键就是模块路径，
  // 直接回答“这个大 chunk 里装了哪些源码模块”。
  const cleanMod = (id) =>
    id
      .replace(/^\[project\]\//, '')
      .replace(/ \[app-client\] \(ecmascript\)$/, '')
      .replace(/^apps\/web\/src\//, 'src/')
  const chunkMods = new Map()
  if (man) {
    for (const [modId, info] of Object.entries(man.clientModules ?? {})) {
      if (info.async) continue
      for (const c of info.chunks ?? []) {
        const disk = toDisk(c)
        if (asyncChunks.has(disk)) continue
        if (!chunkMods.has(disk)) chunkMods.set(disk, [])
        chunkMods.get(disk).push(cleanMod(modId))
      }
    }
  }
  console.log(`--- 模块→chunk 映射（前 ${Math.min(8, rows.length)} 大 chunk）---`)
  for (const r of rows.slice(0, 8)) {
    const mods = [...new Set(chunkMods.get(r.file) ?? [])]
    console.log(`  ${r.file} (${r.bytes} B)：${mods.length} 个客户端模块`)
    for (const m of mods.slice(0, 15)) console.log(`      - ${m}`)
    if (mods.length > 15) console.log(`      … 还有 ${mods.length - 15} 个`)
  }
}
