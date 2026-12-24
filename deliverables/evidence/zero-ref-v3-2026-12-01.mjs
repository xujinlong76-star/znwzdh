// 零引用组件 v3：只匹配 import 语句（不匹配注释/字符串引用）
import fs from 'node:fs'
import path from 'node:path'

const srcRoot = 'apps/web-overlay/src'
const allFiles = []
function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.tsx?$/.test(e.name) && !e.name.includes('.test.')) allFiles.push(p)
  }
}
walk(srcRoot)

// 收集所有 import 语句
const importLines = []
for (const f of allFiles) {
  const content = fs.readFileSync(f, 'utf8')
  const matches = content.matchAll(/import\s+(?:type\s+)?\{[^}]*\}\s+from\s+['"]([^'"]+)['"]/g)
  for (const m of matches) importLines.push(m[1])
  const matches2 = content.matchAll(/import\s+(\w+)\s+from\s+['"]([^'"]+)['"]/g)
  for (const m of matches2) importLines.push(m[2])
  const matches3 = content.matchAll(/import\s*\(\s*['"]([^'"]+)['"]/g)
  for (const m of matches3) importLines.push(m[1])
}
const importJoined = importLines.join('\n')

// 检查 components/ 下的 .tsx 是否被 import
const compFiles = allFiles.filter((f) => f.includes('components' + path.sep) && f.endsWith('.tsx'))
const zeroRef = []

for (const f of compFiles) {
  const rel = path.relative(srcRoot, f).replace(/\\/g, '/')
  const content = fs.readFileSync(f, 'utf8')
  const exportMatch = content.match(/export (?:const|function|default) (\w+)/)
  const exportedName = exportMatch ? exportMatch[1] : path.basename(f, '.tsx')

  // 检查 import 路径匹配（相对路径、别名路径、文件名）
  const pathPatterns = [
    new RegExp(`['"]\\.{0,2}/?${rel.replace(/\//g, '\\/?')}['"]`),
    new RegExp(`['"]\\.{0,2}/?components/${path.basename(f, '.tsx')}['"]`),
    new RegExp(`['"]@/components/${rel.split('components/')[1]?.replace(/\//g, '\\/?') || path.basename(f, '.tsx')}['"]`),
  ]
  // 检查 import 名称匹配
  const namePattern = new RegExp(`import\\s+(?:type\\s+)?\\{[^}]*\\b${exportedName}\\b[^}]*\\}`)

  const pathHit = pathPatterns.some((re) => re.test(importJoined))
  const nameHit = namePattern.test(importJoined)

  if (!pathHit && !nameHit) {
    zeroRef.push({ file: rel, name: exportedName, size: content.length })
  }
}

console.log('components=' + compFiles.length)
console.log('zeroReference=' + zeroRef.length)
zeroRef.forEach((z) => console.log(`  ${z.file} (${z.name}, ${z.size} bytes)`))
const totalBytes = zeroRef.reduce((s, z) => s + z.size, 0)
console.log('totalBytes=' + totalBytes)
