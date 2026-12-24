import fs from 'node:fs'
const s = fs.readFileSync('docs/design/favorite-fill-primary-review-2026-12-01.md', 'utf8')
console.log('has20Locations=' + s.includes('20 处挂载点清单'))
console.log('hasContrast=' + s.includes('17.72:1'))
console.log('hasSemantic=' + s.includes('语义补偿'))
console.log('hasReplacementChar=' + s.includes('\uFFFD'))
console.log('bytes=' + Buffer.byteLength(s, 'utf8'))
