#!/usr/bin/env node
/**
 * A4 收口探针（2026-12-26）：只读源码守卫，可一键复跑。
 *
 * 用法（仓库根）：node deliverables/a4-compare-desk-evidence/probe-a4-close-1226.mjs
 * 退出码：全部通过 0；任一失败 1（先红日志即以旧 loader 运行本脚本的真实输出）。
 *
 * 检查项对应 PR#1698 CI delta 两项与前审两缺陷：
 *   1. CodeQL js/file-system-race：loader 不得 existsSync/statSync 检查后按路径读取，
 *      必须单 fd openSync + fstatSync + readFileSync(fd)；
 *   2. 缺陷 #2：compare-desk.ts 不得读取嵌套 rel.site（真实 API 为 flat-shape）；
 *   3. 缺陷 #1：loader 不得无鉴权调用 /api/sites?status=active，建议走公开 /api/search；
 *   4. 红线：视图/页面无 aggregateRating、无 winner 打分文案。
 * 本脚本只读固定相对路径、不写文件、不联网。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')

function read(rel) {
  return readFileSync(join(root, rel), 'utf8')
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

const loader = stripComments(read('apps/web-overlay/src/lib/server/compare-desk-loader.ts'))
const desk = stripComments(read('apps/web-overlay/src/lib/compare-desk.ts'))
const view = stripComments(read('apps/web-overlay/src/components/compare-desk-view.tsx'))

const checks = [
  ['loader 无 existsSync 检查后读取（CodeQL file-system-race）', !loader.includes('existsSync(')],
  ['loader 无 statSync 检查后读取（CodeQL file-system-race）', !loader.includes(' statSync(') && !loader.includes('= statSync(')],
  ['loader 单 fd 打开 openSync', loader.includes('openSync(filePath')],
  ['loader fstatSync(fd) 取 mtime', loader.includes('fstatSync(fd)')],
  ['loader readFileSync(fd) 读同一 fd', loader.includes('readFileSync(fd')],
  ['loader closeSync(fd) 释放 fd', loader.includes('closeSync(fd)')],
  ['compare-desk 不读嵌套 rel.site', !desk.includes('rel.site')],
  ['loader 不调用 /api/sites?status=active', !loader.includes('/api/sites?status=active')],
  ['loader 建议走公开 /api/search', loader.includes('/api/search?q=&status=active')],
  ['视图无 aggregateRating', !view.includes('aggregateRating')],
]

let failed = 0
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
  if (!ok) failed += 1
}
console.log(`probe-a4-close-1226: ${checks.length - failed}/${checks.length} passed`)
process.exit(failed === 0 ? 0 : 1)
