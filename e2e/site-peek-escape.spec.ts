import { expect, test, type Page } from '@playwright/test'

/**
 * 速览弹窗 Escape 关闭回归（2026-12-01 11:22 轮 W2）。
 *
 * 缺陷：tap/Space 打开速览弹窗后立刻按 Escape，弹窗关不掉（E2E flake）。
 * 根因两条（判定见 apps/web-overlay/src/lib/keyboard-guards.ts）：
 *   H1. useOverlayBehavior 的 document 捕获监听无条件吃掉 Escape；
 *   H2. Radix DismissableLayer 的 Escape 监听需两轮 passive effect 才挂上，
 *       弹窗刚可见、监听未挂上的窗口里按 Escape，键直接丢了。
 * 修法：overlay 只认领自己的键 + 速览弹窗加布局 effect 兜底（绘制前挂上）。
 *
 * 本文件断言验收 1：打开后按 Escape，弹窗关闭且焦点回到触发卡片。
 * 刻意不等动画/监听挂齐就按 Escape——等的越久越测不到这个 flake。
 * 连续 10 次复跑由 W3 执行；本文件在 `node scripts/e2e-local.mjs` 下跑
 * （Web :3200 / API :8900，绝不占 :3000/:8787/:3100）。
 */

/** 等待首页水合、懒加载搜索栏与首批卡片渲染就绪（与 view-modes-matrix 同款） */
async function waitForHomeReady(page: Page) {
  await page.waitForSelector('[data-testid="site-display-mode-trigger"]', {
    state: 'visible',
    timeout: 60_000,
  })
  const searchInput = page.locator('[data-search-input]')
  if (!(await searchInput.isVisible())) {
    await page.getByRole('button', { name: /搜索站点、标签或拼音/ }).click()
  }
  await expect(searchInput).toBeVisible({ timeout: 60_000 })
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-search-input]')
    return !!el && Object.keys(el).some((key) => key.startsWith('__reactFiber$'))
  })
  await page.waitForSelector('[data-navhub-site-id] a[data-prefetch-target="true"]', {
    state: 'visible',
    timeout: 60_000,
  })
  // 等数据落定再动焦点：兜底内容切到真实数据时会整列重渲染，刚聚焦的卡片
  // 节点被替换、焦点丢回 body——这是本文件与 view-modes-matrix 里 focus
  // 时有时无的另一半原因。30 秒内未落定也不堵死（兜底卡片同样支持 Space 速览）。
  await page
    .waitForFunction(() => !document.body.innerText.includes('导航数据暂时取不到'), undefined, {
      timeout: 30_000,
    })
    .catch(() => {})
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  )
}

/** 精准匹配 Radix SitePeekDialog（排除隐藏态常驻的抽屉与小猫面板） */
function peekDialog(page: Page) {
  return page
    .locator('[role="dialog"][data-state="open"]')
    .filter({ has: page.getByRole('button', { name: '访问主站' }) })
}

test.describe('速览弹窗：打开后按 Escape 关闭，焦点回到触发卡片', () => {
  test('Space 呼出速览后立刻按 Escape：弹窗关闭，焦点回到触发卡片', async ({ page }) => {
    await page.goto('/')
    await waitForHomeReady(page)

    const firstAnchor = page
      .locator('[data-navhub-site-id] a[data-prefetch-target="true"]')
      .first()
    await expect(firstAnchor).toBeVisible()
    await firstAnchor.scrollIntoViewIfNeeded()
    await firstAnchor.focus()
    await expect(firstAnchor).toBeFocused()

    await page.keyboard.press('Space')
    const dialog = peekDialog(page)
    await expect(dialog).toBeVisible({ timeout: 15_000 })

    // 不等动画/监听挂齐就按：回归 Radix 监听未挂上窗口里丢键的 flake
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0, { timeout: 10_000 })

    // 焦点回到触发它的那张卡片主链接
    await expect(firstAnchor).toBeFocused({ timeout: 5_000 })
  })

  test('tap「速览与行动」开速览后立刻按 Escape：弹窗关闭，焦点回到触发卡片主链接', async ({
    page,
  }) => {
    await page.goto('/')
    await waitForHomeReady(page)

    const firstCard = page.locator('[data-navhub-site-id]').first()
    const firstAnchor = firstCard.locator('a[data-prefetch-target="true"]').first()
    await expect(firstAnchor).toBeVisible()
    // R1：tap 时 activeElement 是 tabIndex=-1 的 Eye 按钮，关闭后焦点必须回
    // 主链接而不是按钮；按钮只在真实数据渲染的卡片上出现，兜底卡片没有
    const eyeButton = firstCard.getByRole('button', { name: /^速览与行动：/ })
    await expect(eyeButton).toBeVisible({ timeout: 15_000 })

    // Playwright click 会先 mousedown（焦点移到按钮上），与真实 tap 一致
    await eyeButton.click()
    const dialog = peekDialog(page)
    await expect(dialog).toBeVisible({ timeout: 15_000 })

    // 不等动画/监听挂齐就按：回归 Radix 监听未挂上窗口里丢键的 flake
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0, { timeout: 10_000 })

    // 焦点回到触发它的那张卡片主链接（不是 Eye 按钮）
    await expect(firstAnchor).toBeFocused({ timeout: 5_000 })
  })

  test('Space 打开 → Escape 关闭 → 再按 Space 能重新打开（往返）', async ({ page }) => {
    await page.goto('/')
    await waitForHomeReady(page)

    const firstAnchor = page
      .locator('[data-navhub-site-id] a[data-prefetch-target="true"]')
      .first()
    await expect(firstAnchor).toBeVisible()
    await firstAnchor.scrollIntoViewIfNeeded()
    await firstAnchor.focus()
    await expect(firstAnchor).toBeFocused()

    const dialog = peekDialog(page)
    await page.keyboard.press('Space')
    await expect(dialog).toBeVisible({ timeout: 15_000 })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0, { timeout: 10_000 })
    await expect(firstAnchor).toBeFocused({ timeout: 5_000 })

    // 再来一次：兜底监听随弹窗卸载而移除，不应残留、不应阻止二次打开
    await page.keyboard.press('Space')
    await expect(dialog).toBeVisible({ timeout: 15_000 })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0, { timeout: 10_000 })
  })
})
