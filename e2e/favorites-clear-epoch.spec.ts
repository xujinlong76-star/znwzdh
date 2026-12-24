import { test, expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test'
import { postWithRateLimitRetry, signInAsAdmin } from './helpers'

/**
 * 收藏 clear_epoch 双上下文清除旅程（198 契约 5 / 客户端②，复用
 * quicklinks-sync 模板）：设备 A 收藏并同步 → 设备 B 登录看到 →
 * 设备 A 清空云端收藏（epoch+1）→ 设备 B 刷新后本地收敛为空、
 * 明示「其它设备已清除」通知 → B 再刷新仍为空（旧条目不回灌重推），
 * 云端回读收藏为 0。
 *
 * 前置：服务端①已部署（sync 响应带 clearEpoch）；①未部署时本旅程
 * 的通知断言会失败——这正是部署顺序①先②后的守卫。
 */
const SITE_TITLE = 'E2E ClearEpoch 同步测试站'
const SITE_URL = 'https://e2e-clear-epoch.example.com'

function apiBase(): string {
  return `http://localhost:${Number(process.env.NAVHUB_API_PORT || 8787)}`
}

async function seedSite(req: APIRequestContext): Promise<void> {
  const base = apiBase()
  await expect
    .poll(
      async () => {
        try {
          const r = await req.get(`${base}/api/categories`, { timeout: 10_000 })
          return r.status()
        } catch {
          return 0
        }
      },
      { timeout: 180_000, message: '中枢 API 应就绪' },
    )
    .toBe(200)
  const catsRes = await req.get(`${base}/api/categories`)
  expect(catsRes.status(), `列类目失败: ${await catsRes.text()}`).toBe(200)
  const cats = (await catsRes.json()) as Array<{ id: string; title: string; parentId?: string | null }>
  let parent = cats.find((c) => c.title === 'E2E根' && !c.parentId)
  if (!parent) {
    const r = await req.post(`${base}/api/categories`, { data: { title: 'E2E根' } })
    expect(r.status(), `建类目失败: ${await r.text()}`).toBe(201)
    parent = await r.json()
  }
  let leaf = cats.find((c) => c.title === 'E2E叶' && c.parentId === parent!.id)
  if (!leaf) {
    const r = await req.post(`${base}/api/categories`, { data: { title: 'E2E叶', parentId: parent!.id } })
    expect(r.status(), `建叶类目失败: ${await r.text()}`).toBe(201)
    leaf = await r.json()
  }
  const siteRes = await postWithRateLimitRetry(req, `${base}/api/sites`, {
    url: SITE_URL, title: SITE_TITLE, description: 'E2E ClearEpoch 同步种子站点', categoryId: leaf!.id,
  })
  expect([201, 409], `建站点失败: ${await siteRes.text()}`).toContain(siteRes.status)
}

async function signIn(initialPage: Page): Promise<Page> {
  let page = initialPage
  for (let attempt = 0; ; attempt++) {
    try {
      await page.goto('/auth/signin?callbackUrl=/favorites', { waitUntil: 'domcontentloaded' })
      break
    } catch (err) {
      if (attempt >= 2) throw err
      const fresh = await page.context().newPage().catch(() => null)
      if (fresh) {
        await page.close().catch(() => {})
        page = fresh
        page.setDefaultNavigationTimeout(120_000)
      }
    }
  }
  if (page.url().includes('/auth/signin')) {
    for (let attempt = 0; attempt < 5; attempt++) {
      await page.locator('#username').fill('admin@navhub.local')
      await page.waitForTimeout(1500)
      if ((await page.locator('#username').inputValue()) === 'admin@navhub.local') break
    }
    await signInAsAdmin(page)
  }
  await page.goto('/favorites', { waitUntil: 'domcontentloaded' })
  return page
}

/** 经当前登录会话回读云端收藏条数（失败返回 -1） */
async function cloudFavoriteCount(page: Page): Promise<number> {
  try {
    const identity = await page.evaluate(() => localStorage.getItem('navhub.userId') ?? undefined)
    const res = await page.request.get('/api/hub/favorites', {
      timeout: 30_000,
      headers: identity ? { 'X-Navhub-Anon-Id': identity } : {},
    })
    if (!res.ok()) return -1
    const body = (await res.json()) as { items?: unknown[] }
    return (body.items ?? []).length
  } catch {
    return -1
  }
}

test.describe('收藏 clear_epoch 跨设备清除', () => {
  test.beforeEach(async ({ playwright }) => {
    const req = await playwright.request.newContext()
    try {
      await seedSite(req)
    } finally {
      await req.dispose()
    }
  })

  test('A 收藏同步 → B 看到 → A 清空云端 → B 收敛为空且明示通知 → 不回灌', async ({ browser }) => {
    test.setTimeout(600_000)
    const ctxA: BrowserContext = await browser.newContext()
    const ctxB: BrowserContext = await browser.newContext()
    try {
      let pageA = await ctxA.newPage()
      pageA.setDefaultNavigationTimeout(120_000)
      pageA = await signIn(pageA)

      // 设备 A：搜索种子站并收藏，同步到云端
      await pageA.goto(`/search?q=${encodeURIComponent('E2E ClearEpoch')}`, { waitUntil: 'domcontentloaded' })
      const row = pageA.getByRole('listitem').filter({ has: pageA.getByRole('link', { name: SITE_TITLE }) }).first()
      await expect(row.getByRole('link', { name: SITE_TITLE })).toBeVisible({ timeout: 60_000 })
      await expect
        .poll(
          async () => {
            if (await row.getByRole('button', { name: /取消收藏/ }).isVisible().catch(() => false)) return true
            await row.getByRole('button', { name: /收藏：E2E/ }).first().click({ timeout: 5_000 }).catch(() => {})
            return row.getByRole('button', { name: /取消收藏/ }).isVisible().catch(() => false)
          },
          { timeout: 90_000, message: '收藏星标应切换为取消收藏' },
        )
        .toBe(true)
      await pageA.goto('/favorites', { waitUntil: 'domcontentloaded' })
      await expect(pageA.getByText(SITE_TITLE).first()).toBeVisible({ timeout: 60_000 })
      await expect
        .poll(
          async () => {
            const n = await cloudFavoriteCount(pageA)
            if (n < 1) await pageA.reload({ waitUntil: 'domcontentloaded' }).catch(() => {})
            return n
          },
          { timeout: 180_000, intervals: [5_000, 10_000, 30_000], message: '云端应有收藏' },
        )
        .toBeGreaterThanOrEqual(1)

      // 设备 B：登录同一账号，看到种子站（本机已见代际落盘）
      let pageB = await ctxB.newPage()
      pageB.setDefaultNavigationTimeout(120_000)
      pageB = await signIn(pageB)
      await expect(pageB.getByText(/E2E ClearEpoch/).first()).toBeVisible({ timeout: 60_000 })

      // 设备 A：清空云端收藏（两步确认，epoch+1）
      await pageA.goto('/favorites', { waitUntil: 'domcontentloaded' })
      const clearBtn = pageA.getByRole('button', { name: '清空云端收藏' })
      await clearBtn.scrollIntoViewIfNeeded({ timeout: 60_000 })
      await clearBtn.click({ timeout: 30_000 })
      await pageA.getByRole('button', { name: '再次点击确认清空' }).click({ timeout: 30_000 })
      await expect(pageA.getByText(/其它设备下次联网会自动变空/).first()).toBeVisible({ timeout: 60_000 })
      await expect
        .poll(async () => cloudFavoriteCount(pageA), { timeout: 120_000, message: '清除后云端收藏应为 0' })
        .toBe(0)

      // 设备 B：刷新触发同步，察觉代际变化 → 本地收敛为空 + 明示通知
      await pageB.reload({ waitUntil: 'domcontentloaded' })
      await expect(pageB.getByText(/收藏已在其它设备清除/).first()).toBeVisible({ timeout: 120_000 })
      await expect(pageB.getByText(/E2E ClearEpoch/)).toHaveCount(0, { timeout: 60_000 })

      // 不回灌：B 再刷新同步，旧条目不得被重推回云端
      await pageB.reload({ waitUntil: 'domcontentloaded' })
      await pageB.waitForTimeout(5_000)
      await expect(pageB.getByText(/E2E ClearEpoch/)).toHaveCount(0, { timeout: 60_000 })
      await expect
        .poll(async () => cloudFavoriteCount(pageB), { timeout: 120_000, message: 'B 同步后云端仍应为 0' })
        .toBe(0)
    } finally {
      await ctxA.close().catch(() => {})
      await ctxB.close().catch(() => {})
    }
  })
})
