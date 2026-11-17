import { test, expect } from '@playwright/test'
import { loginViaAdmin } from './helpers'

/**
 * C1：主题/皮肤三处控制统一优先级 + 皮肤菜单可视区。
 *
 * 覆盖：
 *  - 皮肤菜单 14 套在 390x844 与 1280x800 下全部落在视口内、可点到
 *    （菜单限高 + 内部滚动，见 skin-picker 的 max-h/overflow-y-auto）；
 *  - 月亮 vs 皮肤：深色暂停 tokens、浅色恢复，皮肤不丢失；
 *  - 深色下点皮肤：toast 说已保存、不谎称已启用；
 *  - 账号级偏好 vs 月亮：手动选择优先，直到在设置里重新选择偏好。
 *
 * e2e 库是空库：14 套皮肤用路由拦截注入真实主题名/图标；安装/详情同样拦截，不写库。
 */

const THEMES = [
  { slug: 'sakura-mist', name: '樱花薄雾 (Sakura Mist)', icon: '🌸' },
  { slug: 'ocean-deep', name: '深海蓝 (Ocean Deep)', icon: '🌊' },
  { slug: 'forest-pine', name: '松林深绿 (Forest Pine)', icon: '🌲' },
  { slug: 'paper-latte', name: '纸感拿铁 (Paper Latte)', icon: '☕' },
  { slug: 'gruvbox-retro', name: '复古暖棕 (Gruvbox Retro)', icon: '🟤' },
  { slug: 'nord-frost', name: '北欧冰霜 (Nord Frost)', icon: '❄️' },
  { slug: 'mac-sonoma-glass', name: 'macOS Sonoma 深色主题', icon: '🍎' },
  { slug: 'nordic-glacier', name: '北欧冰川极简冷灰主题', icon: '🧊' },
  { slug: 'oled-pure-black', name: 'OLED 纯黑极致省电主题', icon: '⬛' },
  { slug: 'catppuccin-mocha', name: 'Catppuccin Mocha 极客主题', icon: '🐱' },
  { slug: 'sunlit-amber', name: '暖阳琥珀 (Sunlit Amber)', icon: '☀️' },
  { slug: 'aurora-emerald', name: '极光青 (Aurora Emerald)', icon: '🌌' },
  { slug: 'seed-dusk-compass', name: '暮色罗盘', icon: '🧭' },
  { slug: 'dracula-dark', name: '赛博深色主题 (Dracula Dark)', icon: '🧛' },
]

// 北欧冰霜真实 tokens（种子 themes.ts），樱花薄雾真实 tokens
const NORD_TOKENS = {
  '--background': '220 16% 22%', '--foreground': '218 27% 92%', '--card': '222 16% 26%',
  '--card-foreground': '218 27% 92%', '--popover': '222 16% 26%', '--popover-foreground': '218 27% 92%',
  '--primary': '193 44% 67%', '--primary-foreground': '220 16% 16%', '--link': '193 44% 85%',
  '--secondary': '222 16% 30%', '--secondary-foreground': '218 27% 92%', '--muted': '222 16% 30%',
  '--muted-foreground': '219 14% 76%', '--accent': '311 20% 63%', '--accent-foreground': '220 16% 16%',
  '--destructive': '354 42% 46%', '--destructive-foreground': '218 27% 92%', '--border': '222 16% 32%',
  '--input': '222 16% 32%', '--ring': '193 44% 67%', '--radius': '0.5rem',
}
const SAKURA_TOKENS = {
  '--background': '350 40% 98%', '--foreground': '330 15% 22%', '--card': '0 0% 100%',
  '--card-foreground': '330 15% 22%', '--popover': '0 0% 100%', '--popover-foreground': '330 15% 22%',
  '--primary': '340 70% 49%', '--primary-foreground': '0 0% 100%', '--link': '340 70% 47%',
  '--secondary': '345 35% 94%', '--secondary-foreground': '330 18% 28%', '--muted': '345 30% 95%',
  '--muted-foreground': '330 10% 45%', '--accent': '15 75% 44%', '--accent-foreground': '0 0% 100%',
  '--destructive': '0 72% 50%', '--destructive-foreground': '0 0% 100%', '--border': '345 25% 89%',
  '--input': '345 25% 89%', '--ring': '340 70% 55%', '--radius': '1rem',
}

async function interceptThemes(page) {
  // 用仓库先例的 glob 风格（函数谓词在本环境未命中，见复现首轮）。
  page.on('response', (res) => {
    if (res.url().includes('/api/hub/plugins')) console.log('RES ' + res.status() + ' ' + res.url())
  })
  await page.route('**/api/hub/plugins?kind=theme*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: THEMES.map((t) => ({ ...t, kind: 'theme', status: 'published' })),
        total: 14,
        limit: 50,
        offset: 0,
      }),
    }),
  )
  await page.route('**/api/hub/plugins/installed', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [] }) }),
  )
  await page.route('**/api/hub/plugins/nord-frost', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        plugin: { name: '北欧冰霜 (Nord Frost)', manifest: { payload: { tokens: NORD_TOKENS, accent: 'emerald' } } },
        summary: {},
      }),
    }),
  )
  await page.route('**/api/hub/plugins/nord-frost/install', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, slug: 'nord-frost' }) }),
  )
}

// 主题 tokens 是否已注入：探 --background（樱花为 350 40% 98%）。
// 注意不用 style.length：深色下 next-themes 的 color-scheme 等仍占 2 个内联位。
async function themeBackground(page) {
  return page.evaluate(() => document.documentElement.style.getPropertyValue('--background'))
}

async function openSkinMenu(page) {
  // 菜单打开时 Radix 会把背景 aria-hidden：触发器改用 CSS 定位
  const trigger = page.locator('button[aria-label^="皮肤切换"]')
  await expect(trigger).toBeVisible({ timeout: 60000 })
  await trigger.click()
  await expect(page.getByText('樱花薄雾')).toBeVisible({ timeout: 20000 })
  const menu = page.locator('[role="menu"]').first()
  await menu.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((a) => a.finished))
  })
  return { trigger, menu }
}

// C1 修复后菜单是限高 + 内部滚动：14 套不可能同时全在视口内，
// “可点到”的正确度量是把每一项滚进菜单可视区再量——滚不到才是真缺陷。
// （旧版断言“全部项同时在视口内”在可滚动菜单下恒为假，已按新行为改写。）
async function measureMenuItems(page) {
  const vp = page.viewportSize()!
  const items = page.locator('[role="menuitem"]')
  const n = await items.count()
  const rows: Array<{ text: string; bottom: number | null; out: boolean }> = []
  for (let i = 0; i < n; i++) {
    const it = items.nth(i)
    const text = (await it.innerText()).replace(/\s+/g, ' ').slice(0, 40)
    await it.scrollIntoViewIfNeeded({ timeout: 5000 })
    const box = await it.boundingBox()
    rows.push({
      text,
      bottom: box ? Math.round(box.y + box.height) : null,
      out: box
        ? box.y + box.height > vp.height + 1 || box.y < -1 || box.x < -1 || box.x + box.width > vp.width + 1
        : true,
    })
  }
  return { vp, n, rows, out: rows.filter((r) => r.out).map((r) => r.text) }
}

test.describe('C1：皮肤菜单可视区', () => {
  test('390x844：菜单全部项在视口内、可点到', async ({ page }) => {
    test.setTimeout(180000)
    await page.setViewportSize({ width: 390, height: 844 })
    await interceptThemes(page)
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.waitForLoadState('load', { timeout: 120000 }).catch(() => {})
    const { menu } = await openSkinMenu(page)
    const style = await menu.evaluate((el) => {
      const cs = getComputedStyle(el)
      return { maxHeight: cs.maxHeight, overflowY: cs.overflowY, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
    })
    console.log('MENU_STYLE_390 ' + JSON.stringify(style))
    const m = await measureMenuItems(page)
    console.log('MENU_OUT_390 ' + JSON.stringify(m.out))
    console.log('MENU_ROWS_390 ' + JSON.stringify(m.rows.map((r) => `${r.text}@${r.bottom}`)))
    expect(m.n, '菜单项数：系统默认 + 14 套皮肤 + 市场链接').toBe(16)
    expect(style.overflowY, '菜单必须可内部滚动').toBe('auto')
    expect(m.out, '滚进可视区后仍点不到的菜单项').toEqual([])
  })

  test('1280x800：菜单全部项在视口内、可点到', async ({ page }) => {
    test.setTimeout(180000)
    await page.setViewportSize({ width: 1280, height: 800 })
    await interceptThemes(page)
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.waitForLoadState('load', { timeout: 120000 }).catch(() => {})
    const { menu } = await openSkinMenu(page)
    const style = await menu.evaluate((el) => {
      const cs = getComputedStyle(el)
      return { maxHeight: cs.maxHeight, overflowY: cs.overflowY, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
    })
    console.log('MENU_STYLE_1280 ' + JSON.stringify(style))
    const m = await measureMenuItems(page)
    console.log('MENU_OUT_1280 ' + JSON.stringify(m.out))
    expect(m.n, '菜单项数：系统默认 + 14 套皮肤 + 市场链接').toBe(16)
    expect(style.overflowY, '菜单必须可内部滚动').toBe('auto')
    expect(m.out, '滚进可视区后仍点不到的菜单项').toEqual([])
  })
})

test.describe('C1：三处控制优先级', () => {
  test('月亮 vs 皮肤：深色暂停、浅色恢复，皮肤不丢失', async ({ page }) => {
    test.setTimeout(180000)
    await interceptThemes(page)
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.waitForLoadState('load', { timeout: 120000 }).catch(() => {})
    await page.evaluate((tokens) => {
      localStorage.setItem(
        'navhub_active_theme_v1',
        JSON.stringify({ slug: 'sakura-mist', name: '樱花薄雾 (Sakura Mist)', tokens, accent: 'rose', appliedAt: Date.now() }),
      )
    }, SAKURA_TOKENS)
    await page.reload({ waitUntil: 'domcontentloaded' })
    // 水合门：触发器标题出现樱花才算主题运行时已挂载
    await expect(page.locator('button[aria-label^="皮肤切换"]')).toHaveAttribute('title', /樱花薄雾/, { timeout: 60000 })
    const isDark = () => page.evaluate(() => document.documentElement.classList.contains('dark'))
    expect(await themeBackground(page)).toBe('350 40% 98%')
    expect(await isDark()).toBe(false)
    await page.getByRole('button', { name: '切换主题' }).click()
    await expect(page.locator('html')).toHaveClass(/dark/, { timeout: 10000 })
    expect(await themeBackground(page)).toBe('')
    await expect(page.locator('button[aria-label^="皮肤切换"]')).toHaveAttribute('title', /暂停/, { timeout: 10000 })
    await page.getByRole('button', { name: '切换主题' }).click()
    await expect(page.locator('html')).not.toHaveClass(/dark/, { timeout: 10000 })
    expect(await themeBackground(page)).toBe('350 40% 98%')
    const stored = await page.evaluate(() => localStorage.getItem('navhub_active_theme_v1') || '')
    expect(stored).toContain('sakura-mist')
  })

  test('深色下点皮肤：toast 不谎称已启用', async ({ page }) => {
    test.setTimeout(180000)
    await interceptThemes(page)
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.waitForLoadState('load', { timeout: 120000 }).catch(() => {})
    await expect(page.locator('button[aria-label^="皮肤切换"]')).toBeVisible({ timeout: 60000 })
    await page.getByRole('button', { name: '切换主题' }).click()
    await expect(page.locator('html')).toHaveClass(/dark/, { timeout: 10000 })
    await openSkinMenu(page)
    await page.getByRole('menuitem', { name: /北欧冰霜/ }).click()
    // C1 修复后：深色下 toast 标题改为「皮肤已保存」，不再说「已应用/已启用」
    // （旧断言等「皮肤已应用」在新行为下恒等不到，已按新行为改写）。
    await expect(page.getByText('皮肤已保存', { exact: true })).toBeVisible({ timeout: 15000 })
    const toastText = await page.evaluate(() => {
      const els = [...document.querySelectorAll('[role="status"]')]
      return els.map((e) => e.innerText.replace(/\s+/g, ' ').slice(0, 120)).filter(Boolean)
    })
    console.log('DARK_TOAST ' + JSON.stringify(toastText))
    const bg = await themeBackground(page)
    console.log('DARK_TOAST_BG [' + bg + ']')
    expect(bg, '深色下皮肤 tokens 应暂停（未注入）').toBe('')
    // 暂停态下 toast 不得说“已启用”
    expect(toastText.join(' ')).not.toContain('已启用')
  })

  test('账号级偏好 vs 月亮：手动切换在新会话里不被账号值压回', async ({ page }) => {
    test.setTimeout(240000)
    await interceptThemes(page)
    await loginViaAdmin(page)
    await page.goto('/me/settings', { waitUntil: 'domcontentloaded' })
    const sel = page.locator('#me-settings-theme-preference')
    await expect(sel).toBeVisible({ timeout: 60000 })
    await sel.selectOption('dark')
    await expect(page.locator('html')).toHaveClass(/dark/, { timeout: 10000 })
    const me = await page.evaluate(async () => (await fetch('/api/me', { cache: 'no-store' })).json())
    console.log('ME_THEME_PREF ' + JSON.stringify(me?.settings?.themePreference))
    expect(me?.settings?.themePreference).toBe('dark')
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.waitForLoadState('load', { timeout: 120000 }).catch(() => {})
    await page.getByRole('button', { name: '切换主题' }).click()
    await expect(page.locator('html')).not.toHaveClass(/dark/, { timeout: 10000 })
    // 同会话刷新：仍浅色
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(1500)
    const afterReloadDark = await page.evaluate(() => document.documentElement.classList.contains('dark'))
    console.log('AFTER_RELOAD_DARK ' + afterReloadDark)
    expect(afterReloadDark).toBe(false)
    // 新会话（同设备：只清 sessionStorage，localStorage 保留）→ 手动选择应胜出
    await page.evaluate(() => sessionStorage.clear())
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(2000)
    const freshDark = await page.evaluate(() => document.documentElement.classList.contains('dark'))
    console.log('FRESH_SESSION_DARK ' + freshDark)
    expect(freshDark, '手动切换应优先于账号偏好，直到在设置里重新选择').toBe(false)
  })
})
