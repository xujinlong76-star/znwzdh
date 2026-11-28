import { test, expect, type Page } from '@playwright/test'

/**
 * 回访钩子 v1（「继续看 / 继续学」）E2E：短剧角标 + 过滤 toggle + /exam 快照回访。
 *
 * 覆盖设计稿验收 5 条里需要真浏览器验证的部分（其余已由 vitest 纯函数 +
 * 源码守卫覆盖）：
 *  - E1：最近 tab 里短剧胶囊带「短剧」角标，非短剧胶囊无角标；
 *  - E2：「短剧 (n)」toggle 开启只留短剧、关闭恢复全部，顺序不变；
 *  - E3：/exam 点官方入口后回首页，「最近」首位出现 exam 条目，再点仍 1 条；
 *  - E4（360px）：移动端经顶行快捷坞入口开弹窗，「最近访问」区角标可见且不换行。
 *
 * 种子说明：最近访问经 addInitScript 写 localStorage（`navhub:recent-offline:v1`），
 * readOfflineVisits 在 IndexedDB 为空时回退读它；id 取自当日真实数据
 * （红果短剧 nav-557388e01d50、快手 nav-536bfabaa406、国家公务员局 nav-c6c24bd6dc9e）。
 * 坞本体在 360px 下隐藏（`hidden md:flex`），移动端只测弹窗链路。
 */
const LS_KEY = 'navhub:recent-offline:v1'

const NOW = Date.now()
const MIN = 60_000

const SEEDED_VISITS = [
  { id: 'nav-557388e01d50', title: '红果短剧', href: 'https://hongguoduanju.com/', icon: null, visitedAt: NOW - 5 * MIN, count: 1 },
  { id: 'nav-c6c24bd6dc9e', title: '国家公务员局', href: 'https://www.scs.gov.cn', icon: null, visitedAt: NOW - 10 * MIN, count: 1 },
  { id: 'nav-536bfabaa406', title: '快手', href: 'https://www.kuaishou.com', icon: null, visitedAt: NOW - 20 * MIN, count: 1 },
]

async function seedRecentVisits(page: Page) {
  await page.addInitScript(
    ({ key, visits }: { key: string; visits: typeof SEEDED_VISITS }) => {
      window.localStorage.setItem(key, JSON.stringify(visits))
    },
    { key: LS_KEY, visits: SEEDED_VISITS },
  )
}

test.describe('回访钩子 v1：短剧角标与过滤', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test.beforeEach(async ({ page }) => {
    await seedRecentVisits(page)
    await page.goto('/')
    // 无钉选 + 有最近访问：坞回填后默认切到「最近」tab。
    // 冷启动下水合 + IDB 回读可能超过默认 15s，显式放宽到 60s（2026-11-29 首轮 E2E：
    // E1/E4 在 15s 等待里只等到 SSR 的「极速置顶」态，E2/E3 重试时通过）。
    await expect(page.getByRole('button', { name: /快捷坞模式：最近/ })).toBeVisible({ timeout: 60_000 })
  })

  test('E1：短剧胶囊带「短剧」角标 2 处，非短剧胶囊无角标', async ({ page }) => {
    const tray = page.locator('#quick-access-tray')
    await expect(tray.locator('a')).toHaveCount(3)
    await expect(tray.locator('span:text-is("短剧")')).toHaveCount(2)
    // 角标只在短剧胶囊上：国家公务员局胶囊内无角标 span
    const other = tray.locator('a', { hasText: '国家公务员局' })
    await expect(other.locator('span:text-is("短剧")')).toHaveCount(0)
  })

  test('E2：「短剧 (2)」toggle 开启只留 2 条短剧、关闭恢复 3 条原顺序', async ({ page }) => {
    const tray = page.locator('#quick-access-tray')
    const toggle = page.getByRole('button', { name: /只看短剧，共 2 条/ })
    await expect(toggle).toBeVisible()
    await toggle.click()
    await expect(tray.locator('a')).toHaveCount(2)
    await expect(tray.locator('a').first()).toContainText('红果短剧')
    await expect(tray.locator('a').nth(1)).toContainText('快手')
    await toggle.click()
    await expect(tray.locator('a')).toHaveCount(3)
    await expect(tray.locator('a').nth(1)).toContainText('国家公务员局')
  })
})

test.describe('回访钩子 v1：/exam 快照回访', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('E3：点国考准考证入口后回首页，「最近」首位出现 exam 条目', async ({ page }) => {
    await page.goto('/exam')
    const link = page
      .getByRole('link', { name: '准考证打印官方打印入口（新窗口打开）' })
      .first()
    await expect(link).toBeVisible()
    // target=_blank 会开新窗口：只验点击已发出（快照是点击时 fire-and-forget 写库），
    // 不等站外站点建连。写库是异步 IDB 操作，留 500ms 再切页。
    const popupPromise = page.waitForEvent('popup', { timeout: 10_000 }).catch(() => null)
    await link.click()
    const popup = await popupPromise
    await page.waitForTimeout(500)
    if (popup) await popup.close().catch(() => undefined)

    await page.goto('/')
    await expect(page.getByRole('button', { name: /快捷坞模式：最近/ })).toBeVisible({ timeout: 60_000 })
    const first = page.locator('#quick-access-tray a').first()
    await expect(first).toContainText('国考 · 准考证打印')
    // 再点一次同一节点仍为 1 条（去重合并，不新增条目）：回 /exam 再点同一链接
    await page.goto('/exam')
    await expect(link).toBeVisible()
    const popup2Promise = page.waitForEvent('popup', { timeout: 10_000 }).catch(() => null)
    await link.click()
    const popup2 = await popup2Promise
    await page.waitForTimeout(500)
    if (popup2) await popup2.close().catch(() => undefined)
    await page.goto('/')
    await expect(page.getByRole('button', { name: /快捷坞模式：最近/ })).toBeVisible({ timeout: 60_000 })
    const examCapsules = page.locator('#quick-access-tray a', { hasText: '国考 · 准考证打印' })
    await expect(examCapsules).toHaveCount(1)
    await expect(page.locator('#quick-access-tray a').first()).toContainText('国考 · 准考证打印')
  })
})

test.describe('回访钩子 v1：360px 移动端弹窗角标', () => {
  test.use({ viewport: { width: 360, height: 800 } })

  test('E4：顶行快捷坞入口开弹窗，「最近访问」区角标可见且不换行', async ({ page }) => {
    await seedRecentVisits(page)
    await page.goto('/')
    // 360px 下坞本体隐藏，走顶行快捷坞入口开同一个全部弹窗
    const openButton = page.getByRole('button', { name: '快捷坞：极速置顶、常用与全部快捷站点' })
    const dialog = page.getByRole('dialog')
    // 冷启动下点击可能落在水合完成前被吞掉（按钮 SSR 可见、但 React 尚未接管）：
    // 轮询点按直到弹窗出现；弹窗一旦打开就不再点（它是开关，再点会关掉）。
    await expect(async () => {
      await openButton.click()
      await expect(dialog).toBeVisible({ timeout: 5_000 })
    }).toPass({ timeout: 60_000 })
    await expect(dialog.getByText('最近访问 (3)')).toBeVisible({ timeout: 60_000 })
    const pills = dialog.locator('span:text-is("短剧")')
    await expect(pills).toHaveCount(2)
    // 角标单行：pill 高度不超过一行（约 16px + 边框），换行会翻倍
    for (const pill of await pills.all()) {
      const box = await pill.boundingBox()
      expect(box?.height).toBeLessThanOrEqual(20)
    }
  })
})
