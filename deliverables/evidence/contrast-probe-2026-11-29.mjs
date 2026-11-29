// WCAG 2.1 对比度实算：weather-page.tsx 错误条 bg-destructive/15 + text-destructive-text
// token 来自 globals.css:275/293/297（浅）与 :392/405/409（深）
function hsl2rgb(h, s, l) {
  s /= 100
  l /= 100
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
  const l1 = lum(a)
  const l2 = lum(b)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}
function comp(fg, alpha, bg) {
  return fg.map((v, i) => alpha * v + (1 - alpha) * bg[i])
}
const light = { d: hsl2rgb(0, 72.22, 50.59), t: hsl2rgb(0, 74, 42), c: hsl2rgb(0, 0, 100) }
const dark = { d: hsl2rgb(0, 62.8, 30.6), t: hsl2rgb(0, 84, 70), c: hsl2rgb(240, 10, 3.9) }
for (const [k, v] of [['LIGHT', light], ['DARK', dark]]) {
  const bar15 = comp(v.d, 0.15, v.c)
  const bar10 = comp(v.d, 0.1, v.c)
  console.log(k, 'destructive=', v.d.map((x) => x.toFixed(0)).join(','), 'text=', v.t.map((x) => x.toFixed(0)).join(','), 'card=', v.c.map((x) => x.toFixed(0)).join(','))
  console.log(k, 'bar/15 composite=', bar15.map((x) => x.toFixed(1)).join(','))
  console.log(k, 'text vs bar/15 =', ratio(v.t, bar15).toFixed(2) + ':1')
  console.log(k, 'text vs bar/10(old) =', ratio(v.t, bar10).toFixed(2) + ':1')
  console.log(k, 'text vs card =', ratio(v.t, v.c).toFixed(2) + ':1')
}
