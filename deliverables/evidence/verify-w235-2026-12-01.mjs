import fs from 'node:fs'
const s = fs.readFileSync('deliverables/design/w235-visual-review-2026-12-01.md', 'utf8')
console.log('hasConclusion=' + s.includes('验收通过'))
console.log('hasBreakpoint=' + s.includes('md→lg'))
console.log('hasReplacementChar=' + s.includes('\uFFFD'))
console.log('bytes=' + Buffer.byteLength(s, 'utf8'))
