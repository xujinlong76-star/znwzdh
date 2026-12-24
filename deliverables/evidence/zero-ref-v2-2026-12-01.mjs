// 零引用组件全量扫描 v2：扫描 apps/web-overlay/src 下所有 .tsx（含 components/、app/、lib/）
// 检查是否被任何文件 import 或在源码中引用
import fs from 'node:fs'
import path from 'node:path'

const srcRoot = 'apps/web-overlay/src'
const allFiles = []
function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.tsx?$/.test(e.name) && !e.name.includes('.test.') && !e.name.includes('.spec.')) allFiles.push(p)
  }
}
walk(srcRoot)

// 收集所有源码内容
const allSrc = allFiles.map((f) => fs.readFileSync(f, 'utf8'))
const allSrcJoined = allSrc.join('\n')

// 对每个组件文件（components/ 下的 .tsx），检查是否被 import
const compFiles = allFiles.filter((f) => f.includes('components' + path.sep) && f.endsWith('.tsx'))
const zeroRef = []

for (const f of compFiles) {
  const rel = path.relative(srcRoot, f).replace(/\\/g, '/')
  // 提取 exported name
  const content = fs.readFileSync(f, 'utf8')
  const exportMatch = content.match(/export (?:const|function|default) (\w+)/)
  const exportedName = exportMatch ? exportMatch[1] : path.basename(f, '.tsx')

  // 检查是否被 import
  const importPatterns = [
    new RegExp(`import.*\\b${exportedName}\\b`),
    new RegExp(`from ['"].*${rel}['"]`),
    new RegExp(`from ['"].*${path.basename(f, '.tsx')}['"]`),
  ]
  const hit = importPatterns.some((re) => re.test(allSrcJoined))

  // 检查是否在源码中被引用（字符串引用、data-testid 等）
  const refPatterns = [
    new RegExp(`\\b${exportedName}\\b`),
    new RegExp(`${path.basename(f, '.tsx')}`),
  ]
  const refHit = refPatterns.some((re) => re.test(allSrcJoined))

  if (!hit && !refHit) {
    // 排除自身
    const selfContent = content
    const selfExcluded = selfContent.replace(new RegExp(`\\b${exportedName}\\b`, 'g'), '')
    // 检查全仓（排除自身）是否有引用
    const otherSrc = allSrc.filter((s, i) => allFiles[i] !== f).join('\n')
    const otherHit = new RegExp(`\\b${exportedName}\\b`).test(otherSrc)
    if (!otherHit) {
      zeroRef.push({ file: rel, name: exportedName, size: content.length })
    }
  }
}

console.log('totalFiles=' + allFiles.length)
console.log('components=' + compFiles.length)
console.log('zeroReference=' + zeroRef.length)
zeroRef.forEach((z) => console.log(`  ${z.file} (${z.name}, ${z.size} bytes)`))
const totalBytes = zeroRef.reduce((s, z) => s + z.size, 0)
console.log('totalBytes=' + totalBytes)
