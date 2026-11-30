import { test, expect } from '@playwright/test'

const apiBase = `http://127.0.0.1:${process.env.NAVHUB_API_PORT || 8787}`
const title = '收藏可达性 GitHub 夹具'
let siteId: string

test.beforeAll(async ({ request }) => {
  const categoriesResponse = await request.get(`${apiBase}/api/categories`)
  expect(categoriesResponse.ok(), await categoriesResponse.text()).toBeTruthy()
  const categories = await categoriesResponse.json() as { id: string; parentId?: string | null }[]
  const category = categories.find((candidate) => !categories.some((child) => child.parentId === candidate.id))
  expect(category, '独立测试库必须有可挂载的叶子类目').toBeTruthy()
  const result = await request.post(`${apiBase}/api/sites`, {
    data: { title, categoryId: category!.id, url: 'https://favorite-reachability.example', description: 'favorite-reachability 专用搜索与收藏夹具，不访问外部站点。' },
  })
  expect(result.ok(), await result.text()).toBeTruthy()
  const data = await result.json()
  siteId = data.id ?? data.site?.id
  expect(siteId).toBeTruthy()
})

test.afterAll(async ({ request }) => {
  if (siteId) {
    const result = await request.delete(`${apiBase}/api/sites/${encodeURIComponent(siteId)}`)
    expect(result.ok(), await result.text()).toBeTruthy()
  }
})

test('搜索收藏不导航、不打开标签，并在刷新后保留', async ({ page, context }) => {
  await page.goto('/search?q=favorite-reachability')
  const row = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: title, exact: true }) })
  const favorite = row.getByRole('button', { name: `收藏：${title}`, exact: true })
  await expect(favorite).toBeVisible()
  await expect(favorite).toBeEnabled()
  const url = page.url()
  await favorite.click()
  await expect(row.getByRole('button', { name: `取消收藏：${title}`, exact: true })).toBeVisible()
  expect(page.url()).toBe(url)
  expect(context.pages()).toHaveLength(1)
  await page.reload()
  await expect(row.getByRole('button', { name: `取消收藏：${title}`, exact: true })).toBeVisible()
  await page.goto('/favorites')
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible()
})

test('本机收藏存储不可用时显示错误，不假报保存成功', async ({ page }) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'navhub.favorites.v1') throw new DOMException('blocked', 'QuotaExceededError')
      return original.call(this, key, value)
    }
  })
  await page.goto('/search?q=favorite-reachability')
  await page.getByRole('button', { name: `收藏：${title}`, exact: true }).click()
  await expect(page.getByText('这一下没能保存', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: `收藏：${title}`, exact: true })).toBeVisible()
})

for (const route of ['/favorites', '/me']) {
  test(`${route} 零收藏仍有可点击的问答入口`, async ({ page }) => {
    await page.goto(route)
    const entry = page.getByRole('link', { name: /问问我的收藏/ })
    await expect(entry).toHaveCount(1)
    await expect(entry).toBeVisible()
    await expect(entry).toHaveAttribute('href', '/ask')
    await entry.click()
    await expect(page).toHaveURL(/\/ask$/)
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)
  })
}

test('首访基线与有结果搜索使用同一会话，刷新保持阶段幂等键', async ({ page }) => {
  const delivered: Record<string, unknown>[] = []
  page.on('response', response => {
    if (!response.url().endsWith('/api/hub/events') || !response.ok()) return
    const body = response.request().postDataJSON()
    if (body?.kind === 'first_visit_navigation') delivered.push(body)
  })
  await page.goto('/search?q=favorite-reachability')
  await expect.poll(() => delivered.some(event => event.outcome === 'success')).toBe(true)
  const baseline = delivered.find(event => event.outcome === 'empty')!
  const success = delivered.find(event => event.outcome === 'success')!
  expect(success.sessionId).toBe(baseline.sessionId)
  expect(success.eventId).not.toBe(baseline.eventId)
  expect(success.code).toBe('search_results')
  delivered.length = 0
  await page.reload()
  await expect.poll(() => delivered.some(event => event.outcome === 'success')).toBe(true)
  expect(delivered.find(event => event.outcome === 'success')?.eventId).toBe(success.eventId)
})

test('手机宽度收藏目标至少 44px，页面不横向溢出', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/search?q=favorite-reachability')
  const button = page.getByRole('button', { name: `收藏：${title}`, exact: true })
  await expect(button).toBeVisible()
  const box = await button.boundingBox()
  expect(box!.width).toBeGreaterThanOrEqual(44)
  expect(box!.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await testInfo.attach('search-mobile', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
})
