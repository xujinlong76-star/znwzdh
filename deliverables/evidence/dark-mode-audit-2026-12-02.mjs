// W320 暗色走查：Playwright 暗色仿真截图 + token 对比度数值审计
import { chromium } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

const OUT = 'deliverables/evidence'
const BASE = 'http://localhost:3005'
const PAGES = [
  { name: 'home', url: '/' },
  { name: 'search', url: '/search?q=gemini' },
  { name: 'category', url: '/category/ai-tools' },
  { name: 'hot', url: '/hot' },
  { name: 'brief', url: '/brief' },
]

// WCAG 2.1 相对亮度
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
function hex2rgb(hex) {
  const h = hex.replace('#', '')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

// 暗色 token（globals.css:418-450）
const dark = {
  background: hsl2rgb(240, 10, 3.9),
  foreground: hsl2rgb(0, 0, 98),
  card: hsl2rgb(240, 10, 3.9),
  'card-foreground': hsl2rgb(0, 0, 98),
  primary: hsl2rgb(0, 0, 98),
  'primary-foreground': hsl2rgb(240, 5.9, 10),
  secondary: hsl2rgb(240, 3.7, 15.9),
  'secondary-foreground': hsl2rgb(0, 0, 98),
  muted: hsl2rgb(240, 3.7, 15.9),
  'muted-foreground': hsl2rgb(240, 5, 64.9),
  accent: hsl2rgb(240, 3.7, 15.9),
  'accent-foreground': hsl2rgb(0, 0, 98),
  destructive: hsl2rgb(0, 62.8, 30.6),
  'destructive-foreground': hsl2rgb(0, 85.7, 97.3),
  'destructive-text': hsl2rgb(0, 84, 70),
  border: hsl2rgb(240, 3.7, 15.9),
  'border-strong': hsl2rgb(240, 4, 39),
  ring: hsl2rgb(240, 4.9, 83.9),
  link: hsl2rgb(0, 0, 98),
  success: hsl2rgb(158, 64, 52),
  'success-foreground': hsl2rgb(158, 64, 52),
  pinned: hsl2rgb(43, 96, 56),
  'pinned-foreground': hsl2rgb(43, 96, 56),
  'info-foreground': hsl2rgb(213, 94, 68),
  'category-foreground': hsl2rgb(234, 89, 74),
}

// 12+ 组 token 组合
const combos = [
  { name: '正文（foreground on background）', fg: 'foreground', bg: 'background', threshold: 4.5 },
  { name: '正文（foreground on card）', fg: 'foreground', bg: 'card', threshold: 4.5 },
  { name: '次要文字（muted-foreground on background）', fg: 'muted-foreground', bg: 'background', threshold: 4.5 },
  { name: '次要文字（muted-foreground on card）', fg: 'muted-foreground', bg: 'card', threshold: 4.5 },
  { name: '链接（link on background）', fg: 'link', bg: 'background', threshold: 4.5 },
  { name: '主按钮（primary-foreground on primary）', fg: 'primary-foreground', bg: 'primary', threshold: 4.5 },
  { name: '次按钮（secondary-foreground on secondary）', fg: 'secondary-foreground', bg: 'secondary', threshold: 4.5 },
  { name: '禁用态（muted-foreground on muted）', fg: 'muted-foreground', bg: 'muted', threshold: 4.5 },
  { name: '卡片边框（border on background）', fg: 'border', bg: 'background', threshold: 3 },
  { name: '卡片边框（border on card）', fg: 'border', bg: 'card', threshold: 3 },
  { name: '控件边界（border-strong on background）', fg: 'border-strong', bg: 'background', threshold: 3 },
  { name: '危险文字（destructive-text on background）', fg: 'destructive-text', bg: 'background', threshold: 4.5 },
  { name: '危险文字（destructive-text on card）', fg: 'destructive-text', bg: 'card', threshold: 4.5 },
  { name: '焦点环（ring on background）', fg: 'ring', bg: 'background', threshold: 3 },
  { name: '成功文字（success-foreground on background）', fg: 'success-foreground', bg: 'background', threshold: 4.5 },
  { name: '置顶文字（pinned-foreground on background）', fg: 'pinned-foreground', bg: 'background', threshold: 4.5 },
]

console.log('=== 暗色 token 对比度审计 ===')
const fails = []
for (const c of combos) {
  const fg = dark[c.fg]
  const bg = dark[c.bg]
  const r = ratio(fg, bg)
  const pass = r >= c.threshold
  console.log(`${c.name}: ${r}:1 (阈值 ${c.threshold}:1) ${pass ? 'PASS' : 'FAIL'}`)
  if (!pass) fails.push({ ...c, ratio: r })
}
console.log(`\n总计 ${combos.length} 组，FAIL ${fails.length} 组`)
if (fails.length > 0) {
  console.log('\nFAIL 清单：')
  fails.forEach((f) => console.log(`  ${f.name}: ${f.ratio}:1 < ${f.threshold}:1`))
}

// Playwright 暗色截图
console.log('\n=== Playwright 暗色仿真截图 ===')
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({
  viewport: { width: 1280, height: 800 },
  colorScheme: 'dark',
})
for (const p of PAGES) {
  try {
    await page.goto(BASE + p.url, { waitUntil: 'networkidle', timeout: 20000 })
    await page.waitForTimeout(1500)
    const fp = path.join(OUT, `dark-${p.name}-2026-12-02.png`)
    await page.screenshot({ path: fp, fullPage: false })
    console.log(`  dark-${p.name}-2026-12-02.png saved (${fs.statSync(fp).size} bytes)`)
  } catch (e) {
    console.log(`  ${p.name}: ERROR ${e.message}`)
  }
}
await browser.close()
console.log('\nexit=0')
