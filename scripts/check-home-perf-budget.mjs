#!/usr/bin/env node
/**
 * 单29 首页性能预算与图片/缓存隔离可执行守卫。
 *
 * 复用 scripts/lib/html-flight.mjs 的 RSC flight 字节量测，补齐：
 *   1. --file=<home.html>   HTML 总字节 / gzip 字节 / RSC flight 字节与块数 / </html> 完整性
 *   2. --url=<origin/>      除上述载荷指标外，加测响应头缓存隔离与 CSP nonce（--check-bypass 额外发带 Cookie 请求）
 *   3. --audit-images       扫描 navigation.json / navigation-default.json / seed-data.json 破图数（=0）、
 *                           brand-icons/ & icons/ 全量文件体积与像素尺寸（PNG/WebP/GIF/JPEG/ICO/SVG）、
 *                           超大图 Top 清单，以及首页核心组件 <img> 懒加载静态审计
 *
 * 选项：
 *   --budget=<path>   覆盖预算表（默认 scripts/home-perf-budget.json）
 *   --root=<dir>      覆盖仓库根（测试坏夹具用）
 *   --json            输出机器可读 JSON
 * 退出码：0 全部通过；1 任一预算超限 / 截断 / 破图 / 懒加载缺失 / 缓存头违例；2 参数或文件读取错误。
 */
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { measureFlightBytes } from './lib/html-flight.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_BUDGET_PATH = resolve(HERE, 'home-perf-budget.json')
const DEFAULT_ROOT = resolve(HERE, '..')

/** 解析 PNG/GIF/WebP/JPEG/ICO/SVG 的像素或 viewBox 尺寸（零外部依赖）。 */
export function readImageDimensions(buf, ext) {
  try {
    if (ext === '.png' && buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
    if (ext === '.gif' && buf.length >= 10 && buf.subarray(0, 3).toString('ascii') === 'GIF') {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) }
    }
    if (ext === '.webp' && buf.length >= 30 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
      const chunk = buf.subarray(12, 16).toString('ascii')
      if (chunk === 'VP8X' && buf.length >= 30) {
        const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
        const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
        return { width, height }
      }
      if (chunk === 'VP8 ' && buf.length >= 30) {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff }
      }
      if (chunk === 'VP8L' && buf.length >= 25) {
        const bits = buf.readUInt32LE(21)
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
      }
    }
    if ((ext === '.jpg' || ext === '.jpeg') && buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue }
        const marker = buf[i + 1]
        if (marker >= 0xc0 && marker <= 0xc3) {
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) }
        }
        const segLen = buf.readUInt16BE(i + 2)
        if (segLen < 2) break
        i += 2 + segLen
      }
    }
    if (ext === '.ico' && buf.length >= 22 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) {
      const count = buf.readUInt16LE(4)
      let maxW = 0
      let maxH = 0
      for (let idx = 0; idx < count && 6 + idx * 16 + 2 <= buf.length; idx++) {
        const off = 6 + idx * 16
        const w = buf[off] === 0 ? 256 : buf[off]
        const h = buf[off + 1] === 0 ? 256 : buf[off + 1]
        if (w * h > maxW * maxH) { maxW = w; maxH = h }
      }
      if (maxW > 0) return { width: maxW, height: maxH }
    }
    if (ext === '.svg') {
      const text = buf.subarray(0, 4096).toString('utf8')
      const vb = text.match(/viewBox=["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i)
      if (vb) return { width: Math.round(Number(vb[1])), height: Math.round(Number(vb[2])) }
      const wm = text.match(/\bwidth=["']([\d.]+)(?:px)?["']/i)
      const hm = text.match(/\bheight=["']([\d.]+)(?:px)?["']/i)
      if (wm && hm) return { width: Math.round(Number(wm[1])), height: Math.round(Number(hm[1])) }
    }
  } catch {
    return null
  }
  return null
}

/** 校验首页 HTML / gzip / RSC flight 载荷预算。 */
export function auditHomeHtmlPayload(body, budget) {
  const buf = Buffer.from(body, 'utf8')
  const bytes = buf.byteLength
  const gzipBytes = gzipSync(buf, { level: 6 }).byteLength
  const { bytes: flightBytes, chunks: flightChunks } = measureFlightBytes(body)
  const complete = /<\/html>\s*$/i.test(body)
  const errors = []

  if (bytes > budget.html.maxBytes) {
    errors.push(`html 字节超预算: ${bytes} > ${budget.html.maxBytes}`)
  }
  if (gzipBytes > budget.html.maxGzipBytes) {
    errors.push(`gzip 字节超预算: ${gzipBytes} > ${budget.html.maxGzipBytes}`)
  }
  if (flightBytes > budget.rsc.maxFlightBytes) {
    errors.push(`RSC flight 字节超预算: ${flightBytes} > ${budget.rsc.maxFlightBytes}`)
  }
  if (flightChunks > budget.rsc.maxChunks) {
    errors.push(`RSC flight 块数超预算: ${flightChunks} > ${budget.rsc.maxChunks}`)
  }
  if (!complete) {
    errors.push('文档不完整（疑似截断，未以 </html> 结尾）')
  }
  return {
    ok: errors.length === 0,
    bytes,
    gzipBytes,
    flightBytes,
    flightChunks,
    complete,
    errors,
  }
}

/** 校验匿名命中/旁路响应头与 CSP 隔离红线。 */
export function auditHomeCacheHeaders(rawHeaders, mode = 'hit', budget = null) {
  const h = {}
  for (const [k, v] of Object.entries(rawHeaders ?? {})) {
    h[k.toLowerCase()] = String(v ?? '')
  }
  const errors = []
  const cc = (h['cache-control'] ?? '').toLowerCase()
  const vary = (h.vary ?? '').toLowerCase()
  const csp = h['content-security-policy'] ?? h['content-security-policy-report-only'] ?? ''
  const scriptSrc = csp.split(';').map((s) => s.trim()).find((d) => d.toLowerCase().startsWith('script-src ')) ?? ''
  const cacheCfg = budget?.cache ?? {
    requirePrivateOnHit: true,
    requireNoStoreOnBypass: true,
    forbidUnsafeInline: true,
    requireVaryCookie: true,
  }

  if (/\bs-maxage\b|\bpublic\b/.test(cc)) {
    errors.push(`Cache-Control 禁含 public/s-maxage（防 nonce 复用与反代串用户）：${cc}`)
  }
  if (mode === 'hit' && cacheCfg.requirePrivateOnHit && !cc.includes('private')) {
    errors.push(`命中响应 Cache-Control 必须含 private：${cc || '(missing)'}`)
  }
  if (mode === 'bypass' && cacheCfg.requireNoStoreOnBypass && (!cc.includes('private') || !cc.includes('no-store'))) {
    errors.push(`旁路响应 Cache-Control 必须含 private, no-store：${cc || '(missing)'}`)
  }
  if (cacheCfg.requireVaryCookie && !vary.includes('cookie')) {
    errors.push(`Vary 必须包含 Cookie：${vary || '(missing)'}`)
  }
  if (cacheCfg.forbidUnsafeInline && /'unsafe-inline'|'strict-dynamic'/i.test(scriptSrc)) {
    errors.push(`CSP script-src 禁含 'unsafe-inline'/'strict-dynamic'：${scriptSrc}`)
  }
  return { ok: errors.length === 0, errors }
}

function collectNavIcons(root) {
  const refs = []
  const walk = (items, source) => {
    for (const it of items ?? []) {
      if (it && typeof it.href === 'string' && typeof it.icon === 'string' && it.enabled !== false) {
        const icon = it.icon.trim()
        if (icon.startsWith('/')) refs.push({ source, id: String(it.id ?? it.href), title: String(it.title ?? ''), icon })
      }
      walk(it?.items, source)
      walk(it?.subCategories, source)
    }
  }
  for (const [label, rel] of [
    ['navigation', 'apps/web-overlay/src/navsphere/content/navigation.json'],
    ['navigation-default', 'apps/web-overlay/src/navsphere/content/navigation-default.json'],
  ]) {
    const p = resolve(root, rel)
    if (existsSync(p)) {
      const data = JSON.parse(readFileSync(p, 'utf8'))
      walk(data.navigationItems, label)
    }
  }
  const seedPath = resolve(root, 'apps/api/src/seed-data.json')
  if (existsSync(seedPath)) {
    const seed = JSON.parse(readFileSync(seedPath, 'utf8'))
    for (const s of seed.sites ?? []) {
      const icon = typeof s.icon === 'string' ? s.icon.trim() : ''
      if (icon.startsWith('/')) refs.push({ source: 'seed-data', id: String(s.url ?? ''), title: String(s.title ?? ''), icon })
    }
  }
  return refs
}

/** 审计本地图片/图标破图、字节/像素超限清单与核心组件懒加载属性。 */
export function auditImagesAndLazy(root, budget) {
  const publicDir = resolve(root, 'apps/web-overlay/public')
  const errors = []

  // 1. 破图（本地引用悬空）检查
  const refs = collectNavIcons(root)
  const broken = []
  for (const r of refs) {
    if (!existsSync(resolve(publicDir, `.${r.icon}`))) {
      broken.push(r)
    }
  }
  if (broken.length > budget.images.maxBrokenLocalRefs) {
    errors.push(`破图引用 ${broken.length} > ${budget.images.maxBrokenLocalRefs}：${broken.slice(0, 5).map((b) => `${b.title}(${b.icon})`).join(', ')}`)
  }

  // 2. 扫描 public/brand-icons & public/icons
  let totalFiles = 0
  let totalBytes = 0
  const overLimitFiles = []
  const oversizeCandidates = []
  const scanDirs = ['brand-icons', 'icons'].map((d) => ({ label: d, dir: resolve(publicDir, d) }))
  for (const { label, dir } of scanDirs) {
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      const lower = name.toLowerCase()
      const dot = lower.lastIndexOf('.')
      const ext = dot >= 0 ? lower.slice(dot) : ''
      if (!['.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico'].includes(ext)) continue
      let st
      let buf
      const fd = openSync(full, 'r')
      try {
        st = fstatSync(fd)
        if (!st.isFile()) continue
        buf = readFileSync(fd)
      } finally {
        closeSync(fd)
      }
      totalFiles++
      totalBytes += st.size
      const isSvg = ext === '.svg'
      const hardLimit = isSvg ? budget.images.maxSvgBytes : budget.images.maxRasterBytes
      const warnLimit = isSvg ? budget.images.warnSvgBytes : budget.images.warnRasterBytes
      const dims = readImageDimensions(buf, ext)
      if (label === 'brand-icons' && st.size > hardLimit) {
        overLimitFiles.push({ file: `${label}/${name}`, bytes: st.size, hardLimit, dims })
        errors.push(`图标体积超硬上限: ${label}/${name} ${st.size}B > ${hardLimit}B (${isSvg ? 'SVG' : 'raster'})`)
      }
      const bigDim = !isSvg && dims && (dims.width > budget.images.warnRasterDim || dims.height > budget.images.warnRasterDim)
      if (st.size > warnLimit || bigDim) {
        oversizeCandidates.push({
          file: `${label}/${name}`,
          bytes: st.size,
          kb: Number((st.size / 1024).toFixed(1)),
          ext,
          dims: dims ? `${dims.width}x${dims.height}` : 'unknown',
          reason: [st.size > warnLimit ? 'bytes' : '', bigDim ? 'dim>256' : ''].filter(Boolean).join('+'),
        })
      }
    }
  }
  oversizeCandidates.sort((a, b) => b.bytes - a.bytes)

  // 3. 首页核心组件 <img> 懒加载静态审计
  const lazyFailed = []
  const lazyAdvisory = []
  let checkedComponents = 0
  for (const rel of budget.lazyComponents ?? []) {
    const abs = resolve(root, rel)
    if (!existsSync(abs)) continue
    checkedComponents++
    const code = readFileSync(abs, 'utf8')
    const imgTags = [...code.matchAll(/<img\s[^>]*?(?:\/>|>)/g)].map((m) => m[0])
    if (imgTags.length === 0) continue
    const hasLazy = imgTags.some((tag) => /loading\s*=\s*(?:"lazy"|'lazy'|\{[^}]*'lazy'[^}]*\}|\{[^}]*"lazy"[^}]*\})/.test(tag))
    if (!hasLazy) {
      lazyFailed.push(rel)
      errors.push(`核心组件缺 loading="lazy" 保护: ${rel}`)
    }
    const missingDecoding = imgTags.filter((tag) => !/decoding\s*=/.test(tag)).length
    const missingDims = imgTags.filter((tag) => !(/\bwidth\s*=/.test(tag) && /\bheight\s*=/.test(tag))).length
    if (missingDecoding > 0 || missingDims > 0) {
      lazyAdvisory.push({ file: rel, imgTags: imgTags.length, missingDecoding, missingDims })
    }
  }

  return {
    ok: errors.length === 0,
    localRefCount: refs.length,
    brokenLocalRefs: broken.length,
    brokenSamples: broken.slice(0, 10),
    totalFiles,
    totalMB: Number((totalBytes / (1024 * 1024)).toFixed(2)),
    overLimitFiles,
    oversizeCount: oversizeCandidates.length,
    oversizeTop: oversizeCandidates.slice(0, 15),
    lazyAudit: { checkedComponents, failed: lazyFailed, advisory: lazyAdvisory },
    errors,
  }
}

async function main() {
  const args = process.argv.slice(2)
  const valueOf = (name) => {
    const hit = args.find((a) => a.startsWith(`--${name}=`))
    return hit ? hit.slice(name.length + 3) : null
  }
  const jsonOut = args.includes('--json')
  const auditImagesFlag = args.includes('--audit-images')
  const checkBypass = args.includes('--check-bypass')
  const filePath = valueOf('file')
  const urlArg = valueOf('url')
  const root = resolve(valueOf('root') ?? DEFAULT_ROOT)
  const budgetPath = resolve(valueOf('budget') ?? DEFAULT_BUDGET_PATH)

  if (!filePath && !urlArg && !auditImagesFlag) {
    console.error('✖ 至少指定 --file=<home.html>、--url=<origin/> 或 --audit-images 之一')
    process.exit(2)
  }
  if (!existsSync(budgetPath)) {
    console.error(`✖ 找不到预算表: ${budgetPath}`)
    process.exit(2)
  }

  const budget = JSON.parse(readFileSync(budgetPath, 'utf8'))
  const report = { ok: true, budgetPath, html: null, cache: null, images: null, errors: [] }

  if (filePath) {
    const abs = resolve(filePath)
    if (!existsSync(abs)) {
      console.error(`✖ 找不到 HTML 文件: ${abs}`)
      process.exit(2)
    }
    report.html = auditHomeHtmlPayload(readFileSync(abs, 'utf8'), budget)
    if (!report.html.ok) { report.ok = false; report.errors.push(...report.html.errors) }
  }

  if (urlArg) {
    const res = await fetch(urlArg, { headers: { 'accept-encoding': 'gzip, br' }, signal: AbortSignal.timeout(30_000) })
    if (!res.ok) {
      report.ok = false
      report.errors.push(`HTTP ${res.status} (${urlArg})`)
    } else {
      const body = await res.text()
      report.html = auditHomeHtmlPayload(body, budget)
      if (!report.html.ok) { report.ok = false; report.errors.push(...report.html.errors) }
      const rawHeaders = Object.fromEntries(res.headers.entries())
      report.cache = auditHomeCacheHeaders(rawHeaders, 'hit', budget)
      if (!report.cache.ok) { report.ok = false; report.errors.push(...report.cache.errors) }
      if (checkBypass) {
        const bRes = await fetch(urlArg, {
          headers: { cookie: 'better-auth.session_token=perf-budget-probe', 'accept-encoding': 'gzip, br' },
          signal: AbortSignal.timeout(30_000),
        })
        const bAudit = auditHomeCacheHeaders(Object.fromEntries(bRes.headers.entries()), 'bypass', budget)
        report.cache.bypass = bAudit
        if (!bAudit.ok) { report.ok = false; report.errors.push(...bAudit.errors) }
      }
    }
  }

  if (auditImagesFlag) {
    report.images = auditImagesAndLazy(root, budget)
    if (!report.images.ok) { report.ok = false; report.errors.push(...report.images.errors) }
  }

  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    if (report.html) {
      console.log(`${report.html.ok ? '✓' : '✖'} HTML ${report.html.bytes} B / gzip ${report.html.gzipBytes} B / RSC flight ${report.html.flightBytes} B (${report.html.flightChunks} 块)`)
    }
    if (report.images) {
      console.log(`${report.images.ok ? '✓' : '✖'} 图片审计: ${report.images.totalFiles} 文件 (${report.images.totalMB} MB) | 引用 ${report.images.localRefCount} 条 / 破图 ${report.images.brokenLocalRefs} | 超预警阈值 ${report.images.oversizeCount} 个 | 超硬上限 ${report.images.overLimitFiles.length} 个`)
      for (const item of report.images.oversizeTop.slice(0, 10)) {
        console.log(`    - ${item.file}: ${item.kb} KB (${item.dims}) [${item.reason}]`)
      }
      if (report.images.lazyAudit.advisory.length > 0) {
        console.log(`  提示（非阻断）: ${report.images.lazyAudit.advisory.map((a) => `${a.file}(缺decoding:${a.missingDecoding},缺w/h:${a.missingDims})`).join('; ')}`)
      }
    }
    if (report.errors.length > 0) {
      for (const e of report.errors) console.error(`✖ ${e}`)
    }
  }
  process.exit(report.ok ? 0 : 1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main()
}
