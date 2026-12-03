import fs from 'node:fs'
const s = fs.readFileSync('docs/design/w205-visual-review-2026-12-01.md', 'utf8')
console.log('has44px=' + s.includes('44px'))
console.log('hasSpacing=' + s.includes('间距协调'))
console.log('hasDeleteVisibility=' + s.includes('删后可见'))
console.log('hasReplacementChar=' + s.includes('\uFFFD'))
console.log('bytes=' + Buffer.byteLength(s, 'utf8'))
