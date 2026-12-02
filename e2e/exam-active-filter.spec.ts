import { test, expect, type Page } from '@playwright/test'

/**
 * /exam「只看进行中」筛选（2026-12-02）：默认只看可办场次。
 *
 * 只断言本轮改动：默认 /exam 显示「进行中（8）」「全部（12）」两个 tab、
 * h2 为「8场大考倒计时」、倒计时区 8 张卡片；点「全部」或访问
 * /exam?filter=all 后 h2 为「12场大考倒计时」、卡片 12 张；当前 tab
 * 带 aria-current="page"。卡片只数倒计时区内的 article，不碰备考区。
 */
test.describe('/exam 只看进行中筛选', () => {
  const countdownSection = (page: Page) =>
    page.locator('section[aria-labelledby="exam-countdown-heading"]')

  test('默认：进行中 tab + 8 场倒计时 + 8 张卡片', async ({ page }) => {
    await page.goto('/exam')
    await expect(
      page.getByRole('link', { name: '进行中（8）', exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('link', { name: '全部（12）', exact: true })).toBeVisible()
    await expect(
      page.getByRole('heading', { name: '8场大考倒计时', exact: true }),
    ).toBeVisible()
    await expect(countdownSection(page).locator('article')).toHaveCount(8)
    await expect(
      page.getByRole('link', { name: '进行中（8）', exact: true }),
    ).toHaveAttribute('aria-current', 'page')
  })

  test('点「全部」：12 场倒计时 + 12 张卡片，当前 tab 切换', async ({ page }) => {
    await page.goto('/exam')
    await page.getByRole('link', { name: '全部（12）', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: '12场大考倒计时', exact: true }),
    ).toBeVisible()
    await expect(countdownSection(page).locator('article')).toHaveCount(12)
    await expect(
      page.getByRole('link', { name: '全部（12）', exact: true }),
    ).toHaveAttribute('aria-current', 'page')
    await expect(
      page.getByRole('link', { name: '进行中（8）', exact: true }),
    ).not.toHaveAttribute('aria-current', 'page')
  })

  test('直访 /exam?filter=all：12 场倒计时 + 12 张卡片', async ({ page }) => {
    await page.goto('/exam?filter=all')
    await expect(
      page.getByRole('heading', { name: '12场大考倒计时', exact: true }),
    ).toBeVisible()
    await expect(countdownSection(page).locator('article')).toHaveCount(12)
    await expect(
      page.getByRole('link', { name: '全部（12）', exact: true }),
    ).toHaveAttribute('aria-current', 'page')
  })
})
