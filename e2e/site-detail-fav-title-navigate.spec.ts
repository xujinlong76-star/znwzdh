import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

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
 */

const FAVORITES_KEY = 'navhub.favorites.v1'
const NAV_PATH = join(
  import.meta.dirname,
  '..',
  'apps',
  'web-overlay',
  'src',
  'navsphere',
  'content',
  'navigation.json',
)

interface NavItem {
  id: string
  title: string
  href?: string
  enabled?: boolean
}

interface NavSubCategory {
  items?: NavItem[]
}

interface NavCategory {
  subCategories?: NavSubCategory[]
}

/** 取一个有 ≥3 个站点的子分类的首站作详情页入口 A（ChatGPT 一类，相关区必有同类站点）。 */
function pickDetailEntryId(): string {
  const nav = JSON.parse(readFileSync(NAV_PATH, 'utf8')) as { navigationItems: NavCategory[] }
  for (const cat of nav.navigationItems) {
    for (const sub of cat.subCategories ?? []) {
      const enabled = (sub.items ?? []).filter((i) => i.enabled !== false)
      if (enabled.length >= 3) return enabled[0].id
    }
  }
  throw new Error('navigation.json 里找不到 ≥3 站的子分类，无法确定详情页入口')
}

const RELATED_SECTION = 'section[aria-labelledby="related-sites-heading"]'

async function openDetailWithRelated(page: Page) {
  const entryId = pickDetailEntryId()
  await page.goto(`/site/${entryId}`)
  const related = page.locator(RELATED_SECTION)
  await expect(related).toBeVisible()
  const firstLink = related.locator('a[href^="/site/"]').first()
  await expect(firstLink).toBeVisible()
  const href = await firstLink.getAttribute('href')
  const targetId = decodeURIComponent((href ?? '').replace('/site/', ''))
  expect(targetId.length).toBeGreaterThan(0)
  return { entryId, targetId }
}

/** 把 targetId 播种为本地收藏并刷新：之后相关区里该卡片出现「加入对比」复选框。 */
async function seedFavoriteAndReload(page: Page, siteId: string) {
  await page.addInitScript(
    ({ key, item }) => {
      if (window.localStorage.getItem(key)) return
      window.localStorage.setItem(key, JSON.stringify([item]))
    },
    {
      key: FAVORITES_KEY,
      item: {
        siteId,
        title: `E2E 收藏 ${siteId}`,
        href: `https://example.com/${siteId}`,
        createdAt: Date.now(),
      },
    },
  )
  await page.reload()
  const related = page.locator(RELATED_SECTION)
  await expect(related).toBeVisible()
}

test('已收藏的相关卡片：点标题进入该站点详情页 @desktop-only', async ({ page }) => {
  const { entryId, targetId } = await openDetailWithRelated(page)
  await seedFavoriteAndReload(page, targetId)

  const related = page.locator(RELATED_SECTION)
  // 收藏态已渲染：复选框出现（且只有被收藏的这一张有）
  const checkbox = related.getByRole('button', { name: /^加入对比：/ })
  await expect(checkbox).toHaveCount(1)
  await expect(checkbox).toHaveAttribute('aria-pressed', 'false')

  // 点标题：进详情页，而不是只多个勾
  const titleLink = related.locator(`a[href="/site/${targetId}"]`).first()
  await titleLink.click()
  await page.waitForURL(`**/site/${targetId}`)
  await expect(page).toHaveURL(new RegExp(`/site/${targetId}$`))

  // 回到入口详情页：复选框仍能正常勾选 / 取消
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/site/${entryId}$`))
  await expect(related).toBeVisible()
  const checkboxAgain = related.getByRole('button', { name: /^加入对比：/ })
  await checkboxAgain.click()
  await expect(page.getByText('已选 2/4')).toBeVisible()
  await expect(checkboxAgain).toHaveAttribute('aria-pressed', 'true')
  await checkboxAgain.click()
  await expect(page.getByText('已选 1/4')).toBeVisible()
  await expect(checkboxAgain).toHaveAttribute('aria-pressed', 'false')
})

test('键盘：标题 Enter 进详情页，复选框 Space 只切换对比 @desktop-only', async ({ page }) => {
  const { targetId } = await openDetailWithRelated(page)
  await seedFavoriteAndReload(page, targetId)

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

test('手机 390px：已收藏的相关卡片点标题同样进入详情页', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { targetId } = await openDetailWithRelated(page)
  await seedFavoriteAndReload(page, targetId)

  const related = page.locator(RELATED_SECTION)
  await expect(related.getByRole('button', { name: /^加入对比：/ })).toHaveCount(1)
  const titleLink = related.locator(`a[href="/site/${targetId}"]`).first()
  await titleLink.click()
  await page.waitForURL(`**/site/${targetId}`)
  await expect(page).toHaveURL(new RegExp(`/site/${targetId}$`))
})
