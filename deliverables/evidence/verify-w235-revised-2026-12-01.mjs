import fs from 'node:fs'
const s = fs.readFileSync('deliverables/design/w235-visual-review-2026-12-01.md', 'utf8')
console.log('hasRetraction=' + s.includes('误报撤回'))
console.log('has44pxBoth=' + s.includes('两按钮均 44px 通过'))
console.log('hasMeasuredData=' + s.includes('实测数据'))
console.log('hasNo18pxGap=' + s.includes('不存在 18px 差距'))
console.log('hasScreenshotRef=' + s.includes('search-card-favorite-btn.png'))
console.log('hasReplacementChar=' + s.includes('\uFFFD'))
console.log('bytes=' + Buffer.byteLength(s, 'utf8'))
