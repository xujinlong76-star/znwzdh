import { test, expect, type APIRequestContext, type Page, type Playwright } from '@playwright/test'

/**
 * 详情页已收藏卡片：点标题进详情页，只有复选框切换对比（2026-12-02 05:22 轮）。
 *
 * 回归的 bug：详情页相关区 / 平替区 / 兜底平替区里，已收藏站点的标题链接带
 * onClick 拦截（favorites.isFavorite 为真时 preventDefault + 切换对比勾选），
 * 点标题不进详情页、只多个勾；旁边只有一个 16px 复选框是真正的开关，卡片上
 * 没有任何说明。已收藏用户（最愿留下的那批人）在核心探索动作上被直接误导。
 *
 * 修法：三处标题链接删掉 onClick 劫持分支，始终导航；对比切换只剩复选框按钮。
 * 守卫断言见 apps/web-overlay/test/compare-pick-guard.test.ts（源码级），
 * 本文件做浏览器级验证：真点、真导航、真勾选。
 *
 * 造数：E2E 每轮空库（见 e2e/global-setup.ts），先在中枢建一个叶子类目 +
 * 4 个同类目站点，让详情页相关区有真实候选可点（search.spec.ts 同款范式；
 * dev 模式 authRequired=false，匿名即有 write scope）。端口与
 * playwright.config 的 API_PORT 同源。
 */

const FAVORITES_KEY = 'navhub.favorites.v1'
const ROOT_TITLE = 'E2E根'
const LEAF_TITLE = 'E2E详情回归叶'
const SEED_SITES = [
  { key: 'main', title: 'E2E详情回归主站', url: 'https://e2e-detail-main.example.com' },
  { key: 'peer1', title: 'E2E详情回归同类一', url: 'https://e2e-detail-peer1.example.com' },
  { key: 'peer2', title: 'E2E详情回归同类二', url: 'https://e2e-detail-peer2.example.com' },
  { key: 'peer3', title: 'E2E详情回归同类三', url: 'https://e2e-detail-peer3.example.com' },
] as const

type SeedSite = (typeof SEED_SITES)[number]

const RELATED_SECTION = 'section[aria-labelledby="related-sites-heading"]'

async function apiBase(): Promise<string> {
  return `http://localhost:${Number(process.env.NAVHUB_API_PORT || 8787)}`
}

interface CategoryRow {
  id: string
  title: string
  parentId?: string | null
}

interface SiteRow {
  id: string
  title: string
  url: string
}

/** 幂等造数：3 个 project 各自 worker 会重新加载模块，先查后建，409 也算就绪。 */
async function seedCategoryAndSites(req: APIRequestContext): Promise<SiteRow[]> {
  const base = await apiBase()
  const catsRes = await req.get(`${base}/api/categories`)
  expect(catsRes.status(), `列类目失败: ${await catsRes.text()}`).toBe(200)
  const cats = (await catsRes.json()) as CategoryRow[]
  let parent = cats.find((c) => c.title === ROOT_TITLE && !c.parentId)
  if (!parent) {
    const r = await req.post(`${base}/api/categories`, { data: { title: ROOT_TITLE } })
    expect(r.status(), `建根类目失败: ${await r.text()}`).toBe(201)
    parent = (await r.json()) as CategoryRow
  }
  let leaf = cats.find((c) => c.title === LEAF_TITLE && c.parentId === parent!.id)
  if (!leaf) {
    const r = await req.post(`${base}/api/categories`, {
      data: { title: LEAF_TITLE, parentId: parent!.id },
    })
    expect(r.status(), `建叶类目失败: ${await r.text()}`).toBe(201)
    leaf = (await r.json()) as CategoryRow
  }
  const created: SiteRow[] = []
  for (const s of SEED_SITES) {
    const r = await req.post(`${base}/api/sites`, {
      data: { url: s.url, title: s.title, description: 'E2E 详情回归种子站点', categoryId: leaf!.id },
    })
    // 201 新建；409 网址已存在时返回 siteId/site，同样算就绪
    expect([201, 409], `建站点失败: ${await r.text()}`).toContain(r.status())
    const body = (await r.json()) as SiteRow & { site?: SiteRow; siteId?: string }
    const row = body.id ? body : (body.site ?? { id: body.siteId as string, title: s.title, url: s.url })
    expect(row.id, `种子站点 ${s.title} 没有返回 id`).toBeTruthy()
    created.push({ id: row.id, title: s.title, url: s.url })
  }
  return created
}

/** 在已播种的 4 站里找一个能渲染出相关区的详情页入口，返回入口站与全部相关目标站。 */
async function openDetailWithRelated(page: Page, sites: SiteRow[]) {
  for (const entry of sites) {
    await page.goto(`/site/${entry.id}`)
    const related = page.locator(RELATED_SECTION)
    try {
      await expect(related).toBeVisible({ timeout: 10_000 })
    } catch {
      continue
    }
    const hrefs = await related.locator('a[href^="/site/"]').evaluateAll((els) =>
      els.map((el) => (el as HTMLAnchorElement).getAttribute('href') ?? ''),
    )
    const targetIds = [...new Set(hrefs.map((h) => decodeURIComponent(h.replace('/site/', ''))))].filter(
      (id) => id && id !== entry.id,
    )
    if (targetIds.length === 0) continue
    return { entryId: entry.id, targetId: targetIds[0], targetIds }
  }
  throw new Error('4 个种子站的详情页都没有渲染出相关区，无法验证本用例')
}

/** 把一批站点播种为本地收藏并刷新：之后相关区里这些卡片都出现「加入对比」复选框。 */
async function seedFavoritesAndReload(page: Page, items: Array<{ siteId: string; title: string }>) {
  await page.addInitScript(
    ({ key, favs }) => {
      if (window.localStorage.getItem(key)) return
      window.localStorage.setItem(
        key,
        JSON.stringify(
          favs.map((f) => ({
            siteId: f.siteId,
            title: f.title,
            href: `https://example.com/${f.siteId}`,
            createdAt: Date.now(),
          })),
        ),
      )
    },
    { key: FAVORITES_KEY, favs: items },
  )
  await page.reload()
  const related = page.locator(RELATED_SECTION)
  await expect(related).toBeVisible()
}

let SEEDED: SiteRow[] | null = null

/** 每个 worker 只造一次数（3 个 project 各自 worker 会重新加载模块，造数幂等）。 */
async function ensureSeeded(playwright: Playwright): Promise<SiteRow[]> {
  if (SEEDED) return SEEDED
  const req = await playwright.request.newContext()
  try {
    SEEDED = await seedCategoryAndSites(req)
    return SEEDED
  } finally {
    await req.dispose()
  }
}

test('已收藏的相关卡片：点标题进入该站点详情页 @desktop-only', async ({ page, playwright }) => {
  const sites = await ensureSeeded(playwright)
  const { entryId, targetIds } = await openDetailWithRelated(page, sites)
  // 验收标准 1：单会话内连续点 3 张不同已收藏卡片标题，3 次都进详情页
  expect(targetIds.length, `相关区只有 ${targetIds.length} 个候选，凑不够 3 张验收卡片`).toBeGreaterThanOrEqual(3)
  const targets = targetIds.slice(0, 3).map((id) => {
    const found = sites.find((s) => s.id === id)
    return { siteId: id, title: found?.title ?? id }
  })
  await seedFavoritesAndReload(page, targets)

  const related = page.locator(RELATED_SECTION)
  // 收藏态已渲染：3 张卡片各有一个复选框
  const checkboxes = related.getByRole('button', { name: /^加入对比：/ })
  await expect(checkboxes).toHaveCount(3)

  // 点标题：3 次都进详情页，而不是只多个勾
  for (const t of targets) {
    const titleLink = related.locator(`a[href="/site/${t.siteId}"]`).first()
    await titleLink.click()
    await page.waitForURL(`**/site/${t.siteId}`)
    await expect(page).toHaveURL(new RegExp(`/site/${t.siteId}$`))
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/site/${entryId}$`))
    await expect(related).toBeVisible()
  }

  // 复选框仍能正常勾选 / 取消，「去对比」进对比页
  const checkbox = checkboxes.first()
  await expect(checkbox).toHaveAttribute('aria-pressed', 'false')
  await checkbox.click()
  await expect(page.getByText('已选 2/4')).toBeVisible()
  await expect(checkbox).toHaveAttribute('aria-pressed', 'true')
  const goCompare = page.getByRole('button', { name: '去对比' }).first()
  await goCompare.click()
  await page.waitForURL('**/compare?siteIds=**')
  expect(page.url()).toContain(encodeURIComponent(entryId))
  expect(page.url()).toContain(encodeURIComponent(targets[0].siteId))
})

test('键盘：标题 Enter 进详情页，复选框 Space 只切换对比 @desktop-only', async ({ page, playwright }) => {
  const sites = await ensureSeeded(playwright)
  const { targetId } = await openDetailWithRelated(page, sites)
  const target = sites.find((s) => s.id === targetId) ?? { title: targetId }
  await seedFavoritesAndReload(page, [{ siteId: targetId, title: target.title }])

  const related = page.locator(RELATED_SECTION)
  const checkbox = related.getByRole('button', { name: /^加入对比：/ })
  await expect(checkbox).toHaveCount(1)

  // 复选框 Space：只切换对比，不导航
  await checkbox.focus()
  await page.keyboard.press('Space')
  await expect(page.getByText('已选 2/4')).toBeVisible()
  await expect(checkbox).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Space')
  await expect(page.getByText('已选 1/4')).toBeVisible()

  // 标题 Enter：进详情页
  const titleLink = related.locator(`a[href="/site/${targetId}"]`).first()
  await titleLink.focus()
  await page.keyboard.press('Enter')
  await page.waitForURL(`**/site/${targetId}`)
  await expect(page).toHaveURL(new RegExp(`/site/${targetId}$`))
})

test('手机 390px：已收藏的相关卡片点标题同样进入详情页', async ({ page, playwright }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const sites = await ensureSeeded(playwright)
  const { targetId } = await openDetailWithRelated(page, sites)
  const target = sites.find((s) => s.id === targetId) ?? { title: targetId }
  await seedFavoritesAndReload(page, [{ siteId: targetId, title: target.title }])

  const related = page.locator(RELATED_SECTION)
  await expect(related.getByRole('button', { name: /^加入对比：/ })).toHaveCount(1)
  const titleLink = related.locator(`a[href="/site/${targetId}"]`).first()
  await titleLink.click()
  await page.waitForURL(`**/site/${targetId}`)
  await expect(page).toHaveURL(new RegExp(`/site/${targetId}$`))
})
