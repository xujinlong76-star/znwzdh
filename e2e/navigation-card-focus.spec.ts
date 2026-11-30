import { expect, test } from '@playwright/test'

test('标准卡片首次键盘聚焦不重建链接，并可用 Space 打开速览', async ({ page }, testInfo) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  const first = page.locator('[data-card-variant="standard"] a[data-prefetch-target="true"]').first()
  await expect(first).toBeVisible({ timeout: 60_000 })
  await page.waitForFunction(() => {
    const card = document.querySelector('[data-card-variant="standard"]')
    return !!card && Object.keys(card).some(key => key.startsWith('__reactFiber$'))
  })
  await first.scrollIntoViewIfNeeded()
  const original = await first.elementHandle()
  expect(original).not.toBeNull()
  await first.focus()
  await expect(first).toBeFocused()
  expect(await original!.evaluate(el => el.isConnected), '首次聚焦必须保留原链接节点').toBe(true)
  await page.keyboard.press('Space')
  const peek = page.locator('[role="dialog"][data-state="open"]')
    .filter({ has: page.getByRole('button', { name: '访问主站' }) })
  await expect(peek).toBeVisible({ timeout: 15_000 })
  await testInfo.attach('keyboard-peek', { body: await page.screenshot(), contentType: 'image/png' })
  await page.keyboard.press('Escape')
  await expect(peek).toHaveCount(0)
})
