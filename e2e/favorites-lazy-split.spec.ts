import { test, expect, type Page } from '@playwright/test'

/**
 * 收藏引擎按需加载拆分（2026-12-03，设计 C）的浏览器级回归。
 *
 * 覆盖：
 *  1. 星标点击：占位星标首点加载引擎、toggle 写盘、刷新后仍实星（轻读）、再点取消；
 *  2. 工作台固定：首 pin 加载引擎写盘，且不覆盖盘里既有收藏（经速览弹窗——
 *     首页标准卡片 DOM 里只有星标一个按钮，pin 入口在速览弹窗，见
 *     site-peek-dialog.tsx P1-20；卡片上 <640px 被藏起的两项也在弹窗里补齐）；
 *  3. 键盘：方向键进操作区找到星标、Enter 切换，升级为 live 星标后焦点不丢。
 *
 * 稳定门（card-keyboard.spec.ts 同款教训 + 本轮实测）：首页水合后卡片树还会
 * 有一波迟到重挂载（门通过后约 1 秒内首卡节点仍会被替换），此时点按会撞上
 * “mousedown 命中旧节点、mouseup 时节点已卸载、click 不触发”。因此交互前
 * 多等一道“首卡节点身份连续 1 秒不变”才动手；星标定位器限定在首卡内，
 * 用 `收藏/取消收藏` 双前缀匹配，翻转后仍指同一枚星标。
 *
 * 跑法（生产构建，:3200 起）：NAVHUB_E2E_PROD=1 node scripts/e2e-local.mjs e2e/favorites-lazy-split.spec.ts
 */

const FAV_KEY = 'navhub.favorites.v1'

async function waitForHomeReady(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-navhub-site-id] a[data-prefetch-target]', { timeout: 60_000 })
  // 水合后揭示全部分类（card-keyboard.spec.ts 同款门）：占位 section 由 2 个变为 12 个。
  await page.waitForFunction(
    () => document.querySelectorAll('section[id$="-placeholder"]').length > 2,
    undefined,
    { timeout: 60_000 },
  )
  await page.waitForFunction(
    () => !!document.getElementById('navhub-card-keyboard-hint'),
    undefined,
    { timeout: 60_000 },
  )
  // 迟到重挂载波次过去再动手：首卡节点身份连续 1 秒不变。
  await page.waitForFunction(
    () => {
      const w = window as unknown as {
        __navhubFavSettle?: { el: Element | null; since: number }
      }
      const cur = document.querySelector('[data-navhub-site-id]')
      const now = Date.now()
      if (!w.__navhubFavSettle || w.__navhubFavSettle.el !== cur) {
        w.__navhubFavSettle = { el: cur, since: now }
        return false
      }
      return now - w.__navhubFavSettle.since >= 1000
    },
    undefined,
    { timeout: 30_000 },
  )
}

/** 首卡内的星标（翻转前后都匹配，始终是同一枚）。 */
function firstCardStar(page: Page) {
  return page
    .locator('[data-navhub-site-id]')
    .first()
    .locator('button[aria-label^="收藏"], button[aria-label^="取消收藏"]')
    .first()
}

async function readFavorites(page: Page): Promise<Array<{ siteId: string }>> {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as Array<{ siteId: string }>) : []
  }, FAV_KEY)
}

/**
 * 可靠点按：首页卡片树在鼠标移入/按下时会整卡重挂载（迟到揭示波次的余波，
 * 与收藏拆分无关——v7 无交互 7.7 秒稳定、v8 证明 mouse.move 即触发替换），
 * 点按可能落在 mousedown 时被卸载的旧节点上、click 不触发。定位器每次
 * 重新解析为当前节点，重试直到期望态出现（最多 5 次），最后一次不断言失败。
 */
async function clickUntil(
  page: Page,
  click: () => Promise<void>,
  check: () => Promise<void>,
  attempts = 5,
) {
  let lastError: unknown = null
  for (let i = 0; i < attempts; i++) {
    await click()
    try {
      await check()
      return
    } catch (e) {
      lastError = e
      await page.waitForTimeout(400)
    }
  }
  throw lastError
}

async function clickStarTo(page: Page, labelRe: RegExp) {
  const star = firstCardStar(page)
  await clickUntil(
    page,
    () => star.click({ timeout: 10_000 }),
    () => expect(star).toHaveAttribute('aria-label', labelRe, { timeout: 3000 }),
  )
}

/**
 * 聚焦首卡主链接并验真：迟到重挂载波次可能在 focus() 与按键之间替换链接
 * 节点、焦点掉回 body，按键随即落空。循环聚焦直到 activeElement 确是卡片
 * 主链接（每次重新解析当前节点），最多 5 次。
 */
async function focusFirstCardLink(page: Page) {
  const link = page.locator('[data-navhub-site-id] a[data-prefetch-target]').first()
  for (let i = 0; i < 5; i++) {
    await link.focus()
    const ok = await page.evaluate(
      () => (document.activeElement as HTMLElement | null)?.hasAttribute('data-prefetch-target') === true,
    )
    if (ok) return
    await page.waitForTimeout(400)
  }
  throw new Error('首卡主链接聚焦 5 次仍未落到链接上（迟到重挂载波次未停）')
}

test('星标点击：首点加载引擎写盘，刷新后仍实星，再点取消', async ({ page }) => {
  await waitForHomeReady(page)
  const star = firstCardStar(page)
  await expect(star).toBeVisible()
  await expect(star).toHaveAttribute('aria-label', /^收藏：/)

  await clickStarTo(page, /^取消收藏/)
  await expect(page.getByText(/^已收藏/).first()).toBeVisible()
  await expect.poll(() => readFavorites(page).then((items) => items.length)).toBe(1)

  // 刷新：占位轻读 localStorage，星标仍实星（不依赖引擎已加载）。
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitForHomeReady(page)
  const starAfterReload = firstCardStar(page)
  await expect(starAfterReload).toHaveAttribute('aria-label', /^取消收藏/)

  await clickStarTo(page, /^收藏：/)
  await expect(page.getByText(/^已取消收藏/).first()).toBeVisible()
  await expect.poll(() => readFavorites(page).then((items) => items.length)).toBe(0)
})

test('工作台固定：首 pin 写盘且不覆盖既有收藏', async ({ page }) => {
  // 盘里先有一条既有收藏（懒加载下首 pin 的引擎刚加载、store 从未初始化；
  // 不先 ensure 的话这次 pin 会把既有收藏覆盖成只剩新 pin 的一条）。
  await page.addInitScript((key) => {
    localStorage.setItem(
      key,
      JSON.stringify([
        { siteId: 'seeded-old', title: '既有收藏', href: 'https://old.example.com/', createdAt: 1000 },
      ]),
    )
  }, FAV_KEY)
  await waitForHomeReady(page)

  // Space 在卡片主链接上打开速览弹窗，pin 按钮在弹窗里。
  // 聚焦→按键之间链接节点可能被迟到波次替换：重试直到弹窗出现。
  const dialog = page.getByRole('dialog').first()
  await clickUntil(
    page,
    async () => {
      await focusFirstCardLink(page)
      await page.keyboard.press('Space')
    },
    () => expect(dialog).toBeVisible({ timeout: 3000 }),
  )
  const pin = dialog.locator('button[aria-label^="固定到工作台"]').first()
  await expect(pin).toBeVisible()
  await clickUntil(
    page,
    () => pin.click({ timeout: 10_000 }),
    () => expect(page.getByText(/已固定到工作台/).first()).toBeVisible({ timeout: 3000 }),
  )
  const items = await readFavorites(page)
  expect(items).toHaveLength(2)
  expect(items.map((i) => i.siteId)).toContain('seeded-old')
})

test('键盘：方向键找到星标、Enter 切换，升级后焦点仍在星标上', async ({ page }) => {
  await waitForHomeReady(page)
  await clickUntil(
    page,
    async () => {
      await focusFirstCardLink(page)
      await page.keyboard.press('ArrowRight')
    },
    () =>
      expect
        .poll(() => page.evaluate(() => (document.activeElement as HTMLElement)?.hasAttribute('data-card-action')), {
          timeout: 3000,
        })
        .toBe(true),
  )

  // 在操作区内循环 →，直到焦点落在星标上（星标在操作区内的顺序不假定）。
  let focusedStar = false
  for (let i = 0; i < 8; i++) {
    const label = await page.evaluate(() => (document.activeElement as HTMLElement)?.getAttribute('aria-label') ?? '')
    if (/^(收藏|取消收藏)/.test(label)) {
      focusedStar = true
      break
    }
    await page.keyboard.press('ArrowRight')
  }
  expect(focusedStar).toBe(true)

  await page.keyboard.press('Enter')
  const star = firstCardStar(page)
  await expect(star).toHaveAttribute('aria-label', /^取消收藏/, { timeout: 15_000 })
  // 升级为 live 星标会替换 DOM 节点：焦点必须还在星标上（C5 焦点恢复），不能掉回 body。
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        return el?.getAttribute('aria-label') ?? ''
      }),
    )
    .toMatch(/^取消收藏/)
  await expect.poll(() => readFavorites(page).then((items) => items.length)).toBe(1)
})
