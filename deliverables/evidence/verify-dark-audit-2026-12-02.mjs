import fs from 'node:fs'
const s = fs.readFileSync('deliverables/design/dark-mode-audit-2026-12-02.md', 'utf8')
console.log('hasTokenAudit=' + s.includes('token 对比度数值审计'))
console.log('has16Combos=' + s.includes('16 组'))
console.log('has2Fails=' + s.includes('FAIL 清单'))
console.log('hasScreenshotBlocked=' + s.includes('环境受阻'))
console.log('hasReplacementChar=' + s.includes('\uFFFD'))
console.log('bytes=' + Buffer.byteLength(s, 'utf8'))
