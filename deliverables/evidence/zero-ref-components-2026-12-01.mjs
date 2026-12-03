// 扫描 apps/web-overlay/src/components 下所有 .tsx，找出未被任何文件 import 的组件
import fs from 'node:fs'
import path from 'node:path'

const compDir = 'apps/web-overlay/src/components'
const srcRoot = 'apps/web-overlay/src'

// 1) 收集所有组件文件
const compFiles = []
function walkComp(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walkComp(p)
    else if (e.name.endsWith('.tsx') && !e.name.includes('.test.')) compFiles.push(p)
  }
}
walkComp(compDir)

// 2) 收集所有源文件内容，搜 import
const allSrc = []
function walkSrc(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walkSrc(p)
    else if (/\.(ts|tsx)$/.test(e.name) && !e.name.includes('.test.')) allSrc.push(fs.readFileSync(p, 'utf8'))
  }
}
walkSrc(srcRoot)

const allSrcJoined = allSrc.join('\n')

// 3) 对每个组件文件，检查是否被 import
const zeroRef = []
for (const f of compFiles) {
  const rel = path.relative(srcRoot, f).replace(/\\/g, '/')
  // 检查 import 语句：from '@/components/...' 或 from './...' 或 from '../...'
  const compName = path.basename(f, '.tsx')
  // 搜组件名被 import 的模式
  const importPatterns = [
    new RegExp(`from ['"].*${rel}['"]`),
    new RegExp(`from ['"].*${compName}['"]`),
    new RegExp(`import.*${compName}`),
  ]
  const hit = importPatterns.some((re) => re.test(allSrcJoined))
  // 排除自身定义
  if (!hit) {
    // 检查是否被同文件内使用（排除定义行）
    const selfContent = fs.readFileSync(f, 'utf8')
    const exportMatch = selfContent.match(/export (?:const|function|default) (\w+)/)
    const exportedName = exportMatch ? exportMatch[1] : compName
    // 检查全仓是否有该 exportedName 的 import
    const nameImported = new RegExp(`import.*\\b${exportedName}\\b`).test(allSrcJoined)
    if (!nameImported) {
      zeroRef.push(rel)
    }
  }
}

console.log('components=' + compFiles.length)
console.log('zeroReference=' + zeroRef.length)
zeroRef.forEach((f) => console.log('  ' + f))
