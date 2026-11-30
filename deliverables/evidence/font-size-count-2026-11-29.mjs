// 微字号统计：scope = apps/web-overlay/src 下全部 .ts/.tsx
import fs from 'node:fs'
import path from 'node:path'
const root = 'apps/web-overlay/src'
const files = []
function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.tsx?$/.test(e.name)) files.push(p)
  }
}
walk(root)
const count = { 8: 0, 9: 0, 10: 0, 11: 0 }
const filesWith = { 8: new Set(), 9: new Set(), 10: new Set(), 11: new Set() }
let cjkLines = 0, monoLines = 0, totalLines = 0
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8')
  for (const k of [8, 9, 10, 11]) {
    const re = new RegExp('text-\\[' + k + 'px\\]', 'g')
    const m = s.match(re)
    if (m) { count[k] += m.length; filesWith[k].add(f) }
  }
  for (const line of s.split('\n')) {
    if (!/text-\[(8|9|10|11)px\]/.test(line)) continue
    totalLines++
    if (/[\u4e00-\u9fff]/.test(line)) cjkLines++
    if (/font-mono/.test(line)) monoLines++
  }
}
console.log('files=' + files.length)
for (const k of [8, 9, 10, 11]) console.log('text-[' + k + 'px] => ' + count[k] + ' occurrences, ' + filesWith[k].size + ' files')
console.log('sum(10+11)=' + (count[10] + count[11]))
console.log('lines: total=' + totalLines + ' cjk=' + cjkLines + ' mono=' + monoLines)
