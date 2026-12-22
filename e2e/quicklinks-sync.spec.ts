import { test, expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test'
import { clickUntilVisible, postWithRateLimitRetry, signInAsAdmin } from './helpers'

/**
 * Quicklinks 跨设备同步真实旅程（契约扩展守卫）：
 * 设备 A 登录 → 收藏站点 → 设快捷链接 → 云端落库（API 回读带对）；
 * 设备 B（全新浏览器上下文）登录同一账号 → 收藏页看到 !gh 徽标 →
 * 搜索面板输入「!gh react」命中 quicklink 并打开代入后的模板 URL；
 * 设备 B 清除快捷链接 → 云端对变 null → 设备 A 刷新后徽标消失。
 *
 * 造数口径与 search.spec.ts 相同：E2E 空库，先经中枢 API 建类目+站点。
 * 登录走播种管理员（signInAsAdmin），两个上下文即两台设备。
 */
const SITE_TITLE = 'E2E Quicklinks 同步测试站'
const SITE_URL = 'https://e2e-quicklinks-sync.example.com'
const SITE_ORIGIN = new URL(SITE_URL).origin

/** 站点 URL 是否属于种子站：按 origin 精确比对，不用字符串前缀（防 example.com.evil 型误配） */
function isSeedSiteUrl(url: string | undefined): boolean {
  if (!url) return false
  try {
    return new URL(url).origin === SITE_ORIGIN
  } catch {
    return false
  }
}
const TEMPLATE = 'https://github.com/search?q={q}'

function apiBase(): string {
  return `http://localhost:${Number(process.env.NAVHUB_API_PORT || 8787)}`
}

async function seedSite(req: APIRequestContext): Promise<void> {
  const base = apiBase()
  // API 冷启动偶发慢于 webServer 就绪判定（高负载下插件启动超时）：先等接口活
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
    url: SITE_URL, title: SITE_TITLE, description: 'E2E Quicklinks 同步种子站点', categoryId: leaf!.id,
  })
  expect([201, 409], `建站点失败: ${await siteRes.text()}`).toContain(siteRes.status)
}

async function signIn(initialPage: Page): Promise<Page> {
  let page = initialPage
  // 高负载下 goto 偶发 ERR_ABORTED / Page crashed：崩溃的页面对象不可复用，
  // 换同上下文新页面重试导航而非整测失败。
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
    // 水合竞态下 fill 可能被受控组件重置（实测第二上下文出现 username 被还原成
    // 「admin」→ Invalid email）：填完隔 1.5s 回读仍稳定才提交，不对就重填。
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

/** 经当前登录会话回读云端收藏里种子站的 quicklink 对（无此收藏返回 undefined） */
async function cloudQuicklink(page: Page): Promise<{ quickPrefix: string | null; templateUrl: string | null } | undefined> {
  let res
  try {
    // 与应用同口径：身份走 X-Navhub-Anon-Id（本机 identity），服务端再解析到账号 canonical
    const identity = await page.evaluate(() => localStorage.getItem('navhub.userId') ?? undefined)
    res = await page.request.get('/api/hub/favorites', {
      timeout: 30_000,
      headers: identity ? { 'X-Navhub-Anon-Id': identity } : {},
    })
  } catch {
    return undefined
  }
  if (!res.ok()) return undefined
  const body = (await res.json()) as {
    items?: Array<{ site?: { url?: string; title?: string } | null; quickPrefix?: string | null; templateUrl?: string | null }>
  }
  const items = body.items ?? []
  const item =
    items.find((i) => i.site?.title === SITE_TITLE || isSeedSiteUrl(i.site?.url)) ??
    (items.length === 1 ? items[0] : undefined)
  if (!item) return undefined
  return { quickPrefix: item.quickPrefix ?? null, templateUrl: item.templateUrl ?? null }
}

test.describe('Quicklinks 跨设备同步', () => {
  test.beforeEach(async ({ playwright }) => {
    const req = await playwright.request.newContext()
    try {
      await seedSite(req)
    } finally {
      await req.dispose()
    }
  })

  test('设备 A 设快捷链接 → 云端落库 → 设备 B 命中 !gh 搜索 → B 清除 → A 徽标消失', async ({ browser }) => {
    test.setTimeout(600_000)
    const ctxA: BrowserContext = await browser.newContext()
    const ctxB: BrowserContext = await browser.newContext()
    try {
      let pageA = await ctxA.newPage()
      pageA.setDefaultNavigationTimeout(120_000)
      pageA = await signIn(pageA)

      // 设备 A：搜索种子站并收藏
      await pageA.goto(`/search?q=${encodeURIComponent('E2E Quicklinks')}`, { waitUntil: 'domcontentloaded' })
      const row = pageA.getByRole('listitem').filter({ has: pageA.getByRole('link', { name: SITE_TITLE }) }).first()
      await expect(row.getByRole('link', { name: SITE_TITLE })).toBeVisible({ timeout: 60_000 })
      // 水合未完成时星标点击会被吞：轮询重点击直到变成「取消收藏」
      await expect
        .poll(
          async () => {
            if (await row.getByRole('button', { name: /取消收藏/ }).isVisible().catch(() => false)) return true
            await row
              .getByRole('button', { name: /收藏：E2E/ })
              .first()
              .click({ timeout: 5_000 })
              .catch(() => {})
            return row.getByRole('button', { name: /取消收藏/ }).isVisible().catch(() => false)
          },
          { timeout: 90_000, message: '收藏星标应切换为取消收藏' },
        )
        .toBe(true)

      // 设备 A：收藏页设置快捷链接（页面只有种子站一张卡，按钮名唯一定位）
      await pageA.goto('/favorites', { waitUntil: 'domcontentloaded' })
      await expect(pageA.getByText(SITE_TITLE).first()).toBeVisible({ timeout: 60_000 })
      const setBtn = pageA.getByRole('button', { name: '快捷链接', exact: true })
      await setBtn.scrollIntoViewIfNeeded()
      await setBtn.click({ timeout: 30_000 })
      await pageA.getByLabel('快捷链接前缀').fill('gh')
      await pageA.getByLabel('快捷链接模板').fill(TEMPLATE)
      await pageA.getByRole('button', { name: '保存快捷链接' }).click()
      await expect(pageA.getByText('!gh', { exact: true })).toBeVisible({ timeout: 30_000 })

      // 云端落库回读：对必须完整到达服务端（不是只存本机）。
      // 同步在页面挂载/周期触发：轮询期间每约 30s 刷新一次促使推送。
      await pageA.reload({ waitUntil: 'domcontentloaded' })
      await expect
        .poll(
          async () => {
            const pair = await cloudQuicklink(pageA)
            if (!pair?.quickPrefix) await pageA.reload({ waitUntil: 'domcontentloaded' }).catch(() => {})
            return pair
          },
          { timeout: 180_000, intervals: [5_000, 10_000, 30_000], message: '云端收藏应带 quicklink 对' },
        )
        .toEqual({ quickPrefix: 'gh', templateUrl: TEMPLATE })

      // 设备 B：全新上下文登录同一账号，收藏页直接看到 !gh
      let pageB = await ctxB.newPage()
      pageB.setDefaultNavigationTimeout(120_000)
      pageB = await signIn(pageB)
      // 卡片标题在窄卡里会被截断渲染（「E2E …」），用部分文本定位种子站卡片
      await expect(pageB.getByText(/E2E Quicklinks/).first()).toBeVisible({ timeout: 60_000 })
      await expect(pageB.getByText('!gh', { exact: true })).toBeVisible({ timeout: 60_000 })

      // 设备 B：搜索面板输入 !gh react 命中 quicklink，打开代入后的模板
      let openedUrl = ''
      // 上下文级路由：quicklink 以新标签打开时 popup 页也走拦截（page 级路由不覆盖 popup）
      await ctxB.route('https://github.com/**', async (route) => {
        openedUrl = route.request().url()
        await route.fulfill({ status: 200, contentType: 'text/html', body: '<title>gh</title>' })
      })
      await pageB.goto('/', { waitUntil: 'domcontentloaded' })
      // 顶栏搜索是懒挂载：未挂载态是真实 GET 表单的 searchbox（A-05），
      // 聚焦即挂载真实搜索框。移动端（<640）搜索收为图标钮「打开搜索」，
      // 先点它展开搜索行，searchbox 才进无障碍树（与 search.spec.ts 的
      // openSearch 同口径）；桌面端图标钮 sm:hidden 不在树里。两入口互斥，
      // 等任一可见再分流，水合未完成时首点会被吞，用 clickUntilVisible
      // 轮询点按直到输入框出现。
      const paletteInput = pageB.locator('[data-search-input]').first()
      const mobileEntry = pageB.getByRole('button', { name: '打开搜索' })
      const trigger = pageB.getByRole('searchbox', { name: /搜索站点、标签或拼音/ })
      const entry = await Promise.race([
        mobileEntry.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'mobile' as const),
        trigger.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'desktop' as const),
        paletteInput.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'input' as const),
      ])
      if (entry === 'mobile') {
        // 点图标会连发 focus-search，面板可能直接挂载（触发钮一闪而过
        // 甚至不出现）：探针取触发钮与输入框的并集。
        await clickUntilVisible(mobileEntry, trigger.or(paletteInput), { timeout: 60_000 })
      }
      if (entry !== 'input') {
        const mounted = await Promise.race([
          trigger.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'trigger' as const),
          paletteInput.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'input' as const),
        ])
        if (mounted === 'trigger') {
          await clickUntilVisible(trigger, paletteInput, { timeout: 60_000 })
        }
      }
      await expect(paletteInput, '搜索框应挂载').toBeVisible({ timeout: 60_000 })
      await paletteInput.fill('!gh react')
      const hit = pageB.getByText(/github\.com\/search\?q=react|!gh/).first()
      await expect(hit).toBeVisible({ timeout: 30_000 })
      const popupPromise = pageB.waitForEvent('popup', { timeout: 30_000 }).catch(() => null)
      await pageB.keyboard.press('Enter')
      const popup = await popupPromise
      // 打开方式可能是新标签（popup）或本页跳转：轮询上下文内所有页面的 URL
      await expect
        .poll(
          () => {
            const urls = ctxB.pages().map((p) => p.url())
            return urls.find((u) => u.includes('github.com/search?q=react')) ?? openedUrl
          },
          { timeout: 30_000, message: 'quicklink 应打开代入后的模板 URL' },
        )
        .toContain('github.com/search?q=react')
      void popup

      // 设备 B：清除快捷链接 → 云端对变 null → 设备 A 刷新后徽标消失
      await pageB.goto('/favorites', { waitUntil: 'domcontentloaded' })
      const editBtn = pageB.getByRole('button', { name: '改快捷链接', exact: true })
      await expect(editBtn).toBeVisible({ timeout: 60_000 })
      await editBtn.scrollIntoViewIfNeeded({ timeout: 60_000 })
      await editBtn.click({ timeout: 30_000 })
      await pageB.getByRole('button', { name: '清除', exact: true }).click()
      await pageB.reload({ waitUntil: 'domcontentloaded' })
      await expect
        .poll(async () => cloudQuicklink(pageB), { timeout: 120_000, message: '清除后云端对应为双 null' })
        .toEqual({ quickPrefix: null, templateUrl: null })

      await pageA.reload({ waitUntil: 'domcontentloaded' })
      await expect(pageA.getByText(SITE_TITLE).first()).toBeVisible({ timeout: 60_000 })
      await expect(pageA.getByText('!gh', { exact: true })).toHaveCount(0, { timeout: 60_000 })
    } finally {
      await ctxA.close().catch(() => {})
      await ctxB.close().catch(() => {})
    }
  })
})
