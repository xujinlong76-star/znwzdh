// WCAG 2.1 对比度实算：favorite-button.tsx:68 已收藏态星标
// 候选：A) fill-primary  B) fill-yellow-400 + dark stroke  C) fill-amber-500
// token 来自 globals.css:279-280(浅 primary) :396-397(深 primary) :275(浅 card) :392(深 card)

function hsl2rgb(h, s, l) {
  s /= 100; l /= 100
  const k = (n) => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return [f(0) * 255, f(8) * 255, f(4) * 255]
}

function lum(rgb) {
  const [r, g, b] = rgb.map((v) => {
    v /= 255
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function ratio(a, b) {
  const l1 = lum(a), l2 = lum(b)
  return +((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2)
}

// hex -> rgb
function hex2rgb(hex) {
  const h = hex.replace('#', '')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

// 浅色模式
const lightCard = hsl2rgb(0, 0, 100)       // --card: 0 0% 100% → 白
const lightPrimary = hsl2rgb(240, 5.9, 10) // --primary: 240 5.9% 10% → 近黑
const darkCard = hsl2rgb(240, 10, 3.9)     // --card: 240 10% 3.9% → 近黑
const darkPrimary = hsl2rgb(0, 0, 98)       // --primary: 0 0% 98% → 近白

// 候选色（hex）
const yellow400 = hex2rgb('#facc15')   // Tailwind yellow-400
const amber500 = hex2rgb('#f59e0b')    // Tailwind amber-500
const amber600 = hex2rgb('#d97706')    // Tailwind amber-600
const zinc900 = hex2rgb('#18181b')     // Tailwind zinc-900（描边用）

console.log('=== 浅色模式（card=白） ===')
console.log('A) fill-primary (近黑 #171717) vs card(白):', ratio(lightPrimary, lightCard), ':1')
console.log('B) fill-yellow-400 (#facc15) vs card(白):', ratio(yellow400, lightCard), ':1')
console.log('C) fill-amber-500 (#f59e0b) vs card(白):', ratio(amber500, lightCard), ':1')
console.log('B+) fill-yellow-400 + zinc-900 stroke (#18181b) vs card(白):', ratio(zinc900, lightCard), ':1 (stroke)')

console.log('')
console.log('=== 深色模式（card=近黑 #09090B） ===')
console.log('A) fill-primary (近白 #FAFAFA) vs card(近黑):', ratio(darkPrimary, darkCard), ':1')
console.log('B) fill-yellow-400 (#facc15) vs card(近黑):', ratio(yellow400, darkCard), ':1')
console.log('C) fill-amber-500 (#f59e0b) vs card(近黑):', ratio(amber500, darkCard), ':1')
console.log('B+) fill-yellow-400 + zinc-900 stroke (#18181b) vs card(近黑):', ratio(zinc900, darkCard), ':1 (stroke)')

console.log('')
console.log('=== 非文本 3:1 判定 ===')
console.log('A 浅色:', ratio(lightPrimary, lightCard) >= 3 ? 'PASS' : 'FAIL', ratio(lightPrimary, lightCard))
console.log('A 深色:', ratio(darkPrimary, darkCard) >= 3 ? 'PASS' : 'FAIL', ratio(darkPrimary, darkCard))
console.log('B 浅色:', ratio(yellow400, lightCard) >= 3 ? 'PASS' : 'FAIL', ratio(yellow400, lightCard))
console.log('B 深色:', ratio(yellow400, darkCard) >= 3 ? 'PASS' : 'FAIL', ratio(yellow400, darkCard))
console.log('C 浅色:', ratio(amber500, lightCard) >= 3 ? 'PASS' : 'FAIL', ratio(amber500, lightCard))
console.log('C 深色:', ratio(amber500, darkCard) >= 3 ? 'PASS' : 'FAIL', ratio(amber500, darkCard))
