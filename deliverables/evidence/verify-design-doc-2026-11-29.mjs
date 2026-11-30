import fs from 'node:fs'
const s = fs.readFileSync('docs/DESIGN-SYSTEM.md', 'utf8')
console.log('hasSection8=' + s.includes('## 8. 字号收敛口径'))
console.log('has2050=' + s.includes('2050'))
console.log('hasReplacementChar=' + s.includes('\uFFFD'))
console.log('lines=' + s.split('\n').length)
console.log('hasSiteCardAcceptance=' + s.includes('site-card.tsx:287'))
