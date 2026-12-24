// Playwright 截图走查：搜索卡收藏按钮 44px + fill-primary
import { chromium } from 'playwright'

const shots = []
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })

// 1) 首页搜索面板
await page.goto('http://localhost:3005/', { waitUntil: 'networkidle', timeout: 30000 })
await page.waitForTimeout(2000)
// 触发搜索面板
await page.keyboard.press('Control+k')
await page.waitForTimeout(1500)
// 输入搜索词
await page.keyboard.type('gemini', { delay: 50 })
await page.waitForTimeout(2000)
// 截图：搜索结果卡收藏按钮
await page.screenshot({ path: 'deliverables/design/search-card-light-2026-12-01.png', fullPage: false })
shots.push('search-card-light-2026-12-01.png')

// 2) 深色模式
await page.evaluate(() => document.documentElement.classList.add('dark'))
await page.waitForTimeout(1000)
await page.screenshot({ path: 'deliverables/design/search-card-dark-2026-12-01.png', fullPage: false })
shots.push('search-card-dark-2026-12-01.png')

// 3) 测量收藏按钮尺寸
const btn = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find(b => /收藏/.test(b.getAttribute('aria-label') || b.getAttribute('title') || ''))
  if (!b) return null
  const r = b.getBoundingClientRect()
  const cs = getComputedStyle(b)
  return { w: Math.round(r.width), h: Math.round(r.height), opacity: cs.opacity, fill: cs.fill, text: cs.color, pointerEvents: cs.pointerEvents }
})

console.log('screenshots=' + JSON.stringify(shots))
console.log('favoriteBtn=' + JSON.stringify(btn))
console.log('exit=0')
await browser.close()
