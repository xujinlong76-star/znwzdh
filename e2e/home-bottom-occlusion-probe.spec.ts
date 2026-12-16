import { writeFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

// 第 1 件补充核查：页脚版权行与短剧小窗内「进入短剧专区」在被滚到视口右下角
// （小猫挂件固定区）时是否被盖。只验只报，不动 xiaomaomao.min.js。
//
// 2026-11-18 改写（44394500 首页极简首屏 + 五大功能小窗化）：影院区入口已不在
// 首屏流中，改为点微胶囊「今日短剧热榜」打开短剧小窗，在小窗内取链接量重叠；
// 页脚用例不动（复现 run4 已通过）。

test.use({ viewport: { width: 1920, height: 1080 } })

type Rect = { x: number; y: number; width: number; height: number }

function overlap(a: Rect, b: Rect): number {
  const x = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const y = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  return Math.round(x * y * 100) / 100
}

async function catRect(page: Page): Promise<Rect> {
  const box = await page.locator('#xiaomaomao').boundingBox()
  expect(box, '应找到 #xiaomaomao 挂件').toBeTruthy()
  return box!
}

async function scrollToRealBottom(page: Page) {
  for (let i = 0; i < 12; i++) {
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' as ScrollBehavior }))
    // 条件等待替代固定 800ms：等滚到底；懒加载撑高后高度再变则下一轮继续滚。
    // 到底后再确认高度稳定（两读一致）才算真到底，避免量到撑高前的假底。
    const atBottom = await page
      .waitForFunction(
        () => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4,
        { timeout: 2500 },
      )
      .then(() => true)
      .catch(() => false)
    if (!atBottom) continue
    const h1 = await page.evaluate(() => document.documentElement.scrollHeight)
    await page.waitForTimeout(150)
    const h2 = await page.evaluate(() => document.documentElement.scrollHeight)
    if (h1 === h2) return true
  }
  return false
}

test('页脚版权行滚到底后是否被小猫盖住', async ({ page }) => {
  test.setTimeout(180_000)
  await page.addInitScript(() => {
    document.documentElement.style.scrollBehavior = 'auto'
    /*
     * 2026-11-22：短剧热榜默认移出全局首屏（dramaExposureAllowed）。
     * 本用例测小窗内链接遮挡，需要显式 opt-in 让微胶囊出现。
     */
    try { localStorage.setItem('navhub.drama-hotlist-optin.v1', '1') } catch {}
  })
  // 确定性等待替代 networkidle：首页有长连接/轮询（热榜、猫挂件媒体），
  // 负载下 networkidle 30s 不达（2026-12-13 CI 分片 2/4 本例 flaky 根因）；
  // 几何量测只依赖挂件 attach + 包围盒稳定，下方条件等待即是判据。
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  // 条件等待替代固定 5s：挂件 attach 且包围盒稳定（入场动画落定）才量几何。
  // 不用 getAnimations().every(finished)：猫有循环闲置动画，永不 finished。
  await expect(page.locator('#xiaomaomao')).toBeAttached({ timeout: 60_000 })
  await expect
    .poll(
      async () => {
        const a = await page.locator('#xiaomaomao').boundingBox()
        await page.waitForTimeout(200)
        const b = await page.locator('#xiaomaomao').boundingBox()
        return a && b && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 ? 'stable' : 'moving'
      },
      { timeout: 10_000 },
    )
    .toBe('stable')

  const reached = await scrollToRealBottom(page)
  const cat = await catRect(page)
  const footerBox = await page.locator('footer').first().boundingBox()
  const copyrights = await page.locator('footer').locator('text=/©|版权|Copyright|备案/').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { text: (el.textContent ?? '').trim().slice(0, 60), rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } }
    }),
  )
  const widest = copyrights.sort((a, b) => b.rect.width - a.rect.width)[0] ?? null
  await page.screenshot({ path: 'test-results/home-footer-bottom.png' })
  const report = {
    reachedRealBottom: reached,
    scrollY: await page.evaluate(() => window.scrollY),
    docHeight: await page.evaluate(() => document.documentElement.scrollHeight),
    cat, footerBox, copyrights, widest,
    overlapFooter: footerBox ? overlap(cat, footerBox) : -1,
    overlapCopyright: widest ? overlap(cat, widest.rect) : -1,
  }
  writeFileSync('test-results/home-footer-occlusion.json', JSON.stringify(report, null, 2))
  console.log('FOOTER-REPORT ' + JSON.stringify(report))
})

test('短剧小窗内「进入短剧专区」与小猫的重叠测量', async ({ page }) => {
  test.setTimeout(180_000)
  await page.addInitScript(() => { document.documentElement.style.scrollBehavior = 'auto' })
  // 确定性等待替代 networkidle：首页有长连接/轮询（热榜、猫挂件媒体），
  // 负载下 networkidle 30s 不达（2026-12-13 CI 分片 2/4 本例 flaky 根因）；
  // 几何量测只依赖挂件 attach + 包围盒稳定，下方条件等待即是判据。
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  // 条件等待替代固定 5s：挂件 attach 且包围盒稳定（入场动画落定）才量几何。
  // 不用 getAnimations().every(finished)：猫有循环闲置动画，永不 finished。
  await expect(page.locator('#xiaomaomao')).toBeAttached({ timeout: 60_000 })
  await expect
    .poll(
      async () => {
        const a = await page.locator('#xiaomaomao').boundingBox()
        await page.waitForTimeout(200)
        const b = await page.locator('#xiaomaomao').boundingBox()
        return a && b && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 ? 'stable' : 'moving'
      },
      { timeout: 10_000 },
    )
    .toBe('stable')

  const cat = await catRect(page)
  // 44394500 后影院区入口不在首屏流中：点微胶囊开短剧小窗，链接在小窗内
  // （E2E 空库无追剧记录时胶囊文案为「今日短剧热榜」；有记录时为「继续追《…》」）。
  // 链接在 fixed 小窗里，滚页面移不动它，故不再做 linkDocY + 页面滚动。
  const dramaCapsule = page.getByRole('button', { name: /今日短剧热榜|继续追/ })
  if ((await dramaCapsule.count()) === 0) {
    test.skip(true, '当前首屏未开启短剧模块（dramaCinema section 关闭），无可测胶囊')
  }
  await dramaCapsule.click()
  const dialog = page.getByRole('dialog', { name: '短剧速览剧场' })
  await expect(dialog).toBeVisible()
  const linkBox = await dialog.getByRole('link', { name: /进入短剧专区/ }).boundingBox()
  await page.screenshot({ path: 'test-results/home-cinema-bottom-right.png' })
  const report = { via: 'drama-mini-dialog', cat, linkBox, overlapCinemaLink: linkBox ? overlap(cat, linkBox) : -1 }
  writeFileSync('test-results/home-cinema-occlusion.json', JSON.stringify(report, null, 2))
  console.log('CINEMA-REPORT ' + JSON.stringify(report))
})
