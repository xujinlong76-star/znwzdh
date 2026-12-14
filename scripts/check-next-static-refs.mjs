#!/usr/bin/env node
/**
 * 构建产物静态引用一致性检查（2026-12-14 事故复盘产物）。
 *
 * 背景：增量构建（`.next` 未清空）时，Turbopack 可能产出引用了**已不存在**
 * chunk 的 HTML —— 页面 200、HTML 正常，但浏览器加载 chunk 404/500，前端
 * 直接掉进「站点详情加载失败 / 页面资源已更新」错误边界。构建本身报成功，
 * 本地 `next start` 也看不出问题，只有真机访问才暴露。
 *
 * 本脚本做一件很窄的事：把 `.next/server/**` 里所有 HTML 提到的
 * `/_next/static/...` 路径收集起来，逐个确认文件真的在 `.next/static` 下。
 * 有任何悬空引用即非 0 退出，适合放在发布前当门禁。
 *
 * 用法：
 *   node scripts/check-next-static-refs.mjs             # 检查 apps/web/.next
 *   node scripts/check-next-static-refs.mjs --dir=xxx   # 指定 dist 目录
 */
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const arg = process.argv.find((a) => a.startsWith('--dir='))
const distDir = arg ? arg.slice('--dir='.length) : join(repoRoot, 'apps', 'web', '.next')

/** 递归列出目录下所有文件（不跟随符号链接，跳过超大二进制目录） */
function walk(dir, out = []) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      // cache 里是构建缓存，不含发布期 HTML，跳过以免误报
      if (entry.name === 'cache') continue
      walk(full, out)
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

if (!existsSync(distDir)) {
  console.error(`[static-refs] 找不到构建目录：${distDir}`)
  process.exit(2)
}

const serverDir = join(distDir, 'server')
const staticDir = join(distDir, 'static')
const files = walk(serverDir).filter((f) => /\.(html|rsc)$/.test(f))

/** 被引用的静态资源 → 引用它的文件集合 */
const referenced = new Map()
const refRe = /\/_next\/static\/[A-Za-z0-9._\-/]+\.(?:js|css|woff2?|ttf|png|jpg|jpeg|svg|webp|avif|ico)/g

for (const file of files) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    continue
  }
  for (const match of text.matchAll(refRe)) {
    const rel = match[0].replace('/_next/static/', '')
    if (!referenced.has(rel)) referenced.set(rel, new Set())
    referenced.get(rel).add(file.slice(serverDir.length + 1))
  }
}

const missing = []
for (const [rel, refs] of referenced) {
  const target = join(staticDir, rel)
  if (!existsSync(target) || statSync(target).size === 0) {
    missing.push({ rel, refs: [...refs].slice(0, 3) })
  }
}

console.log(
  `[static-refs] 扫描 ${files.length} 个 HTML/RSC 文件，` +
  `引用 ${referenced.size} 个静态资源，悬空 ${missing.length} 个`,
)

if (missing.length > 0) {
  console.error('[static-refs] 悬空引用（浏览器会 404/500，页面会掉进资源更新错误边界）：')
  for (const item of missing.slice(0, 20)) {
    console.error(`  - ${item.rel}  ← ${item.refs.join(', ')}`)
  }
  if (missing.length > 20) console.error(`  ……还有 ${missing.length - 20} 个未列出`)
  console.error('[static-refs] 修复：删掉 .next 后重新完整构建（rm -rf .next && next build）')
  process.exit(1)
}

console.log('[static-refs] OK：所有静态引用在 .next/static 下都存在')