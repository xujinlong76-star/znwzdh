import { test, expect, type Page } from '@playwright/test'

const firstTitle = '持久化回归一'
const secondTitle = '持久化回归二'
const favoritesKey = 'navhub.favorites.v1'

async function installFixture(page: Page, fault: 'favorites' | 'trash', inbox = false) {
  await page.addInitScript(({ fault, inbox, firstTitle, secondTitle, favoritesKey }) => {
    const now = Date.now()
    const items = [firstTitle, secondTitle].map((title, index) => ({
      siteId: `persist-regression-${index}`,
      title,
      href: `https://persist-regression.example/${index}`,
      createdAt: now,
      ...(inbox ? { triageStatus: 'inbox', triageAt: now } : {}),
    }))
    if (!sessionStorage.getItem('persist-fixture-initialized')) {
      localStorage.setItem(favoritesKey, JSON.stringify(items))
      sessionStorage.setItem('persist-fixture-initialized', '1')
      sessionStorage.setItem('persist-fault', fault)
    }
    const original = Storage.prototype.setItem
    let trashFailed = false
    Storage.prototype.setItem = function (key: string, value: string) {
      if (sessionStorage.getItem('persist-fault') === 'favorites' && key === favoritesKey) {
        throw new DOMException('blocked', 'QuotaExceededError')
      }
      if (fault === 'trash' && key === 'navhub.favorites.trash.v1' && !trashFailed) {
        trashFailed = true
        throw new DOMException('blocked', 'QuotaExceededError')
      }
      return original.call(this, key, value)
    }
  }, { fault, inbox, firstTitle, secondTitle, favoritesKey })
}

test('收藏取消写盘失败保持星标与条目，恢复后可重试', async ({ page }) => {
  await installFixture(page, 'favorites')
  await page.goto('/favorites')
  const cancel = page.getByRole('button', { name: `取消收藏：${firstTitle}`, exact: true })
  await expect(cancel).toBeVisible()
  await cancel.click()
  await expect(page.getByText('这一下没能保存', { exact: true })).toBeVisible()
  await expect(cancel).toBeVisible()
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).length, favoritesKey)).toBe(2)
  await page.reload()
  await expect(cancel).toBeVisible()
  await page.evaluate(() => sessionStorage.removeItem('persist-fault'))
  await cancel.click()
  await expect(cancel).toHaveCount(0)
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).map((item: { title: string }) => item.title), favoritesKey)).toEqual([secondTitle])
})

test('待读晋升写盘失败保持原视图，恢复存储后才移入永久库', async ({ page }) => {
  await installFixture(page, 'favorites', true)
  await page.goto('/favorites')
  await page.getByRole('button', { name: /^待读箱 2$/ }).click()
  const promote = page.getByRole('button', { name: `把 ${firstTitle} 留进永久库`, exact: true })
  await expect(promote).toBeVisible()
  await promote.click()
  await expect(promote).toBeVisible()
  await expect(page.getByRole('button', { name: /^待读箱 2$/ })).toBeVisible()
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!)[0].triageStatus, favoritesKey)).toBe('inbox')
  await page.evaluate(() => sessionStorage.removeItem('persist-fault'))
  await promote.click()
  await expect(promote).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^待读箱 1$/ })).toBeVisible()
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!)[0].triageStatus, favoritesKey)).toBe('permanent')
})

test('回收站写入恢复成功后撤下旧错误告警', async ({ page }, testInfo) => {
  await installFixture(page, 'trash')
  await page.goto('/favorites')
  await page.getByRole('button', { name: `取消收藏：${firstTitle}`, exact: true }).click()
  const warning = page.getByRole('alert').filter({ hasText: '回收站写不进去' })
  await expect(warning).toBeVisible()
  await page.getByRole('button', { name: `取消收藏：${secondTitle}`, exact: true }).click()
  await expect(warning).toHaveCount(0)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('navhub.favorites.trash.v1')!).items.map((item: { title: string }) => item.title))).toEqual([secondTitle])
  await testInfo.attach('trash-write-recovered', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
})
