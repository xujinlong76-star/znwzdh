import fs from 'node:fs'
const s = fs.readFileSync('docs/design/feedback-report-spec-2026-11-29.md', 'utf8')
console.log('hasStateMachine=' + s.includes('状态机（8 态）'))
console.log('hasForbiddenCopy=' + s.includes('禁用文案'))
console.log('hasTouchCriteria=' + s.includes('触屏验收判据'))
console.log('hasReplacementChar=' + s.includes('\uFFFD'))
console.log('bytes=' + Buffer.byteLength(s, 'utf8'))
