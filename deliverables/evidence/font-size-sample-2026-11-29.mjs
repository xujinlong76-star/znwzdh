// 抽样：微字号所在行的用途分类（按 class 上下文启发式，仅用于定判据，不做精确计数）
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
const buckets = { monoNumeric: 0, cjkBadge: 0, cjkBody: 0, iconOrDecor: 0, other: 0 }
const samples = { cjkBadge: [], cjkBody: [], monoNumeric: [] }
for (const f of files) {
  const lines = fs.readFileSync(f, 'utf8').split('\n')
  lines.forEach((line, i) => {
    if (!/text-\[(8|9|10|11)px\]/.test(line)) return
    const hasCjk = /[\u4e00-\u9fff]/.test(line)
    const mono = /font-mono|tabular-nums/.test(line)
    const badge = /Badge|rounded-full|rounded-md|px-1|chip|chip/.test(line)
    const decor = /aria-hidden|sr-only|Grip|<[A-Z][A-Za-z]*Icon|className="[a-z-]*"/.test(line)
    if (decor) buckets.iconOrDecor++
    else if (mono) {
      buckets.monoNumeric++
      if (samples.monoNumeric.length < 6) samples.monoNumeric.push(f + ':' + (i + 1) + ' ' + line.trim().slice(0, 90))
    } else if (hasCjk && badge) {
      buckets.cjkBadge++
      if (samples.cjkBadge.length < 6) samples.cjkBadge.push(f + ':' + (i + 1) + ' ' + line.trim().slice(0, 90))
    } else if (hasCjk) {
      buckets.cjkBody++
      if (samples.cjkBody.length < 8) samples.cjkBody.push(f + ':' + (i + 1) + ' ' + line.trim().slice(0, 90))
    } else buckets.other++
  })
}
console.log('buckets=' + JSON.stringify(buckets))
for (const k of ['cjkBody', 'cjkBadge', 'monoNumeric']) {
  console.log('--- ' + k + ' ---')
  samples[k].forEach((s) => console.log(s))
}
