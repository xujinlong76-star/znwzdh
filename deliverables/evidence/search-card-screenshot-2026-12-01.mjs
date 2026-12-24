// Playwright 截图脚本：搜索卡收藏按钮视觉复核
// 前置：dev server 在 localhost:3000 运行中（API 8787 已确认在线）
// 运行：node deliverables/evidence/search-card-screenshot-2026-12-01.mjs
// 产出：deliverables/evidence/search-card-*.png + 控制台尺寸报告

import { chromium } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

const OUT_DIR = 'deliverables/evidence'
// W270：base 由 runner 通过环境变量注入（独立高位端口，避开 3000/3005/8787）。
// 单独跑时仍可用旧默认 3000，但无人值守场景一律由 runner 传 BASE。
const BASE = process.env.BASE || 'http://localhost:3000'

const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })

// 1. 打开首页
await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 })
console.log('[1] 首页已加载')

// 2. 打开搜索面板（Ctrl+K）
await page.keyboard.press('Control+k')
await page.waitForTimeout(1500)
console.log('[2] 搜索面板已打开')

// 3. 输入查询词，触发搜索结果
await page.keyboard.type('github', { delay: 50 })
await page.waitForTimeout(2000)
console.log('[3] 已输入查询词 github')

// 4. 等待搜索结果卡渲染
const cardSelector = '[data-nav-item="site"] button[aria-label*="收藏"], [data-nav-item="site"] button[aria-label*="取消收藏"]'
await page.waitForSelector(cardSelector, { timeout: 10000 }).catch(() => console.log('[!] 未找到收藏按钮，尝试其他选择器'))
console.log('[4] 搜索结果卡已渲染')

// 5. 截图：搜索结果区（含收藏按钮）
const card = await page.$(cardSelector)
if (card) {
  // 截图收藏按钮区域
  const btnBox = await card.boundingBox()
  if (btnBox) {
    await page.screenshot({
      path: path.join(OUT_DIR, 'search-card-favorite-btn.png'),
      clip: { x: Math.max(0, btnBox.x - 20), y: Math.max(0, btnBox.y - 20), width: btnBox.width + 40, height: btnBox.height + 40 },
    })
    console.log('[5] 收藏按钮截图已保存')

    // 6. 实测尺寸
    const box = await card.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      return {
        width: Math.round(r.width),
        height: Math.round(r.height),
        minH: cs.minHeight,
        minW: cs.minWidth,
        borderRadius: cs.borderRadius,
        focusVisible: cs.outlineStyle,
        ariaLabel: el.getAttribute('aria-label'),
        title: el.getAttribute('title'),
        starFill: el.querySelector('svg')?.getAttribute('class') || '',
      }
    })
    console.log('[6] 收藏按钮实测尺寸：', JSON.stringify(box, null, 2))
    console.log('    44px 触达判定：', box.width >= 44 && box.height >= 44 ? 'PASS' : 'FAIL')
  }
} else {
  console.log('[!] 未找到收藏按钮元素')
}

// 7. 截图：搜索面板全貌
await page.screenshot({ path: path.join(OUT_DIR, 'search-palette-full.png'), fullPage: false })
console.log('[7] 搜索面板全貌截图已保存')

// 8. 深色模式复核
await page.evaluate(() => {
  document.documentElement.classList.remove('light')
  document.documentElement.classList.add('dark')
})
await page.waitForTimeout(500)
const card2 = await page.$(cardSelector)
if (card2) {
  const darkBox = await card2.evaluate((el) => {
    const cs = getComputedStyle(el)
    const star = el.querySelector('svg')
    const starCs = star ? getComputedStyle(star) : null
    return {
      fill: starCs?.fill || '',
      color: starCs?.color || '',
      bg: cs.backgroundColor,
    }
  })
  console.log('[8] 深色模式星标色：', JSON.stringify(darkBox))
}

// 9. 触屏模式复核（pointer: coarse）
const coarsePage = await browser.newPage({
  viewport: { width: 1024, height: 768 },
  isMobile: false,
  hasTouch: true,
})
await coarsePage.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 })
await coarsePage.keyboard.press('Control+k')
await coarsePage.waitForTimeout(1500)
await coarsePage.keyboard.type('github', { delay: 50 })
await coarsePage.waitForTimeout(2000)
const coarseCard = await coarsePage.$(cardSelector)
if (coarseCard) {
  const coarseBox = await coarseCard.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    return { width: Math.round(r.width), height: Math.round(r.height), opacity: cs.opacity, pointerEvents: cs.pointerEvents }
  })
  console.log('[9] 触屏模式收藏按钮：', JSON.stringify(coarseBox))
  console.log('    触屏可见判定：', coarseBox.opacity === '1' && coarseBox.pointerEvents !== 'none' ? 'PASS' : 'FAIL')
}
await coarsePage.screenshot({ path: path.join(OUT_DIR, 'search-card-touch.png') })
console.log('[9] 触屏截图已保存')

await browser.close()
console.log('[done] 截图脚本完成')
