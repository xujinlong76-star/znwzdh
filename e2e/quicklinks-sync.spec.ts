import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { signInAsAdmin } from './helpers'

/**
 * 双设备实验：两个浏览器上下文分别登录同一测试账号，不共享浏览器存储。
 * 造数经有会话的 Web 网关，真实编辑请求不做 mock。快捷命令解析另由 quicklinks 单测覆盖。
 */
const SITE_TITLE = 'E2E Quicklinks 同步测试站'
const SITE_URL = 'https://e2e-quicklinks-sync.example.com'
const FIRST = { quickPrefix: 'gh', templateUrl: 'https://github.com/search?q={q}' }
const UPDATED = { quickPrefix: 'repo', templateUrl: 'https://github.com/search?q={q}&type=repositories' }
const CLEARED = { quickPrefix: null, templateUrl: null }

async function seedFavorite(req: APIRequestContext): Promise<string> {
  const categories = await req.get('/api/hub/categories')
  expect(categories.ok()).toBeTruthy()
  const cats = await categories.json() as Array<{ id: string; title: string; parentId?: string | null }>
  async function category(title: string, parentId?: string): Promise<string> {
    const found = cats.find((cat) => cat.title === title && (cat.parentId ?? undefined) === parentId)
    if (found) return found.id
    const result = await req.post('/api/hub/categories', { data: { title, parentId } })
    expect(result.status(), await result.text()).toBe(201)
    return (await result.json() as { id: string }).id
  }
  const parentId = await category('E2E 快捷链接根')
  const categoryId = await category('E2E 快捷链接叶', parentId)
  const site = await req.post('/api/hub/sites', { data: { url: SITE_URL, title: SITE_TITLE, categoryId } })
  let id: string
  if (site.status() === 409) {
    const existing = await req.get('/api/hub/sites/' + encodeURIComponent(SITE_URL))
    expect(existing.status(), await existing.text()).toBe(200)
    id = (await existing.json() as { id: string }).id
  } else {
    expect(site.status(), await site.text()).toBe(201)
    id = (await site.json() as { id: string }).id
  }
  const favorite = await req.post('/api/hub/favorites', { data: { siteId: id } })
  expect(favorite.ok(), await favorite.text()).toBeTruthy()
  return id
}

async function signIn(page: Page): Promise<void> {
  await page.goto('/auth/signin?callbackUrl=/favorites', { waitUntil: 'domcontentloaded' })
  await signInAsAdmin(page)
  // 只在回调没有直接落到收藏页时再导航，避免水合阶段重复导航。
  if (new URL(page.url()).pathname !== '/favorites') await page.goto('/favorites', { waitUntil: 'domcontentloaded' })
}

async function remotePair(page: Page, siteId: string) {
  const res = await page.request.get('/api/hub/favorites', { timeout: 15_000 })
  if (!res.ok()) return undefined
  const body = await res.json() as { items?: Array<{ siteId: string; quickPrefix?: string | null; templateUrl?: string | null }> }
  const item = body.items?.find((i) => i.siteId === siteId)
  return item && { quickPrefix: item.quickPrefix ?? null, templateUrl: item.templateUrl ?? null }
}

async function edit(page: Page, mode: '快捷链接' | '改快捷链接', pair: typeof FIRST) {
  await page.getByRole('button', { name: mode, exact: true }).click()
  await page.getByLabel('快捷链接前缀').fill(pair.quickPrefix)
  await page.getByLabel('快捷链接模板').fill(pair.templateUrl)
  await page.getByRole('button', { name: '保存快捷链接' }).click()
}

test('快捷链接：设备 A 新增、设备 B 读取并修改和清除、A 刷新后不恢复旧值', async ({ browser, baseURL }) => {
  test.setTimeout(180_000)
  const deviceA = await browser.newContext({ baseURL })
  const deviceB = await browser.newContext({ baseURL })
  try {
    const a = await deviceA.newPage()
    await signIn(a)
    const siteId = await seedFavorite(a.request)
    await a.reload({ waitUntil: 'domcontentloaded' })
    await expect(a.getByText(SITE_TITLE, { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    const existing = await remotePair(a, siteId)
    if (existing?.quickPrefix || existing?.templateUrl) {
      await a.getByRole('button', { name: '改快捷链接', exact: true }).click()
      await a.getByRole('button', { name: '清除', exact: true }).click()
      await expect.poll(() => remotePair(a, siteId), { timeout: 20_000 }).toEqual(CLEARED)
    }
    await edit(a, '快捷链接', FIRST)
    await expect(a.getByText('!gh', { exact: true })).toBeVisible()
    // A 不刷新、不点重试，保存本身必须触发写入。
    await expect.poll(() => remotePair(a, siteId), { timeout: 20_000 }).toEqual(FIRST)

    const b = await deviceB.newPage()
    await signIn(b)
    await expect(b.getByText('!gh', { exact: true })).toBeVisible({ timeout: 30_000 })
    await edit(b, '改快捷链接', UPDATED)
    await expect.poll(() => remotePair(b, siteId), { timeout: 20_000 }).toEqual(UPDATED)
    await a.reload({ waitUntil: 'domcontentloaded' })
    await expect(a.getByText('!repo', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(a.getByText('!gh', { exact: true })).toHaveCount(0)

    await b.getByRole('button', { name: '改快捷链接', exact: true }).click()
    await b.getByRole('button', { name: '清除', exact: true }).click()
    await expect.poll(() => remotePair(b, siteId), { timeout: 20_000 }).toEqual(CLEARED)
    await a.reload({ waitUntil: 'domcontentloaded' })
    await expect(a.getByText(SITE_TITLE, { exact: true }).first()).toBeVisible()
    await expect(a.getByText('!repo', { exact: true })).toHaveCount(0, { timeout: 30_000 })
    await expect(a.getByRole('button', { name: '快捷链接', exact: true })).toBeVisible()
    await expect.poll(() => remotePair(a, siteId), { timeout: 20_000 }).toEqual(CLEARED)
  } finally {
    await deviceA.close().catch(() => {})
    await deviceB.close().catch(() => {})
  }
})
