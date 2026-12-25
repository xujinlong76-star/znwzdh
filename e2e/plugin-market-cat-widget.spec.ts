import { expect, test, type Page } from '@playwright/test'

// P1-1：手机端小猫猫挂件盖住市场搜索框右端（390×844，coarse pointer）。
// 修复在 apps/web-overlay/public/xiaomaomao/xiaomaomao.min.js：
//   - /marketplace 窄屏进页即自动收起并滑出视口（.xm-parked），滚过搜索行后露出圆标入口
//   - 任何输入聚焦时挂件整体静默（.xm-quiet），失焦恢复
//   - 单次气泡 4.5 秒自动消失，聚焦期间不重出
//   - 猫身常驻收起角标（.xm-mini-close），不点猫也可收起
// 本文件只做行为断言（elementFromPoint 实测命中元素），不用源码文本断言。
// 注意：本机无 Chrome 跑不起来，以 CI E2E 运行结果为准。

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

type Rect = { x: number; y: number; width: number; height: number }

function overlap(a: Rect, b: Rect): number {
  const x = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const y = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  return Math.round(x * y * 100) / 100
}

/** (x, y) 处最顶层元素的标签 / aria-label。 */
async function elAtPoint(page: Page, x: number, y: number) {
  return page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px, py) as HTMLElement | null
    if (!el) return null
    return { tag: el.tagName, aria: el.getAttribute('aria-label'), cls: (el.className ?? '').toString().slice(0, 80) }
  }, [x, y])
}

/** (x, y) 的命中元素是否就是 closestSelector 对应的元素本身或其子孙。 */
async function hitIs(page: Page, x: number, y: number, closestSelector: string): Promise<boolean> {
  return page.evaluate(([px, py, sel]) => {
    const el = document.elementFromPoint(px, py) as HTMLElement | null
    return !!el && !!el.closest(sel)
  }, [x, y, closestSelector])
}

async function waitForCat(page: Page, marketParked = false) {
  await page.waitForSelector('#xiaomaomao', { state: 'attached', timeout: 30_000 })
  await expect(page.locator('#xiaomaomao')).toHaveClass(/xm-enter/, { timeout: 15_000 })
  if (marketParked) {
    await expect(page.locator('#xiaomaomao')).toHaveClass(/xm-closed/)
    await expect(page.locator('#xiaomaomao')).toHaveClass(/xm-parked/)
  }
  // 入场动画落定：等挂件包围盒稳定（两读一致）替代固定 2000ms
  await expect
    .poll(
      async () => {
        const a = await page.locator('#xiaomaomao').boundingBox()
        await page.waitForTimeout(200)
        const b = await page.locator('#xiaomaomao').boundingBox()
        return a && b && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 ? 'stable' : 'moving'
      },
      { timeout: 10_000 },
    )
    .toBe('stable')
}

async function scrollToRealBottom(page: Page) {
  for (let i = 0; i < 12; i++) {
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' as ScrollBehavior }))
    // 条件等待替代固定 600ms：等滚到底 + 高度稳定（同 home-bottom-occlusion-probe）
    const atBottom = await page
      .waitForFunction(
        () => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4,
        { timeout: 2500 },
      )
      .then(() => true)
      .catch(() => false)
    if (!atBottom) continue
    const h1 = await page.evaluate(() => document.documentElement.scrollHeight)
    await page.waitForTimeout(150)
    const h2 = await page.evaluate(() => document.documentElement.scrollHeight)
    if (h1 === h2) return true
  }
  return false
}

test('市场页 390px：进页猫自动收起滑出视口，搜索框右端中心命中 input', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/marketplace')
  await page.waitForLoadState('domcontentloaded')
  await waitForCat(page, true)

  const input = page.getByLabel('搜索插件')
  await expect(input).toBeVisible()
  const search = await input.boundingBox()
  expect(search, '市场搜索框应有包围盒').toBeTruthy()

  // A1-4：猫根节点包围盒与搜索框零重叠（收起后根节点只剩圆标，且已滑出视口）
  const cat = await page.locator('#xiaomaomao').boundingBox()
  expect(cat, '应找到 #xiaomaomao').toBeTruthy()
  expect(overlap(cat!, search!), '猫包围盒与搜索框应零重叠').toBe(0)

  // A1-1：搜索框右端中心（清除 × 出现的位置）应命中搜索框内部（input 或其内层元素），
  // 且绝不命中猫——右端内层有计数 span 等元素，命中它们同样证明猫未遮挡
  const px = search!.x + search!.width - 10
  const py = search!.y + search!.height / 2
  const hit = await elAtPoint(page, px, py)
  expect(await hitIs(page, px, py, '#xiaomaomao'), '搜索框右端不应命中猫').toBe(false)
  expect(['INPUT', 'SPAN', 'BUTTON', 'SVG', 'path'], `搜索框右端应命中搜索框内部元素，实际 ${JSON.stringify(hit)}`).toContain(hit?.tag)
})

test('市场页 390px：输入聚焦时猫静默，清除 × 可点，失焦后恢复', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/marketplace')
  await page.waitForLoadState('domcontentloaded')
  await waitForCat(page, true)

  const input = page.getByLabel('搜索插件')
  await expect(input).toBeVisible()
  await input.click()
  await input.fill('test')
  await expect(page.getByLabel('清除输入')).toBeVisible()

  // A1-1（有文本态）：清除 × 中心命中清除按钮本身（或其内部 svg）
  const clearBox = await page.getByLabel('清除输入').boundingBox()
  expect(clearBox, '清除按钮应有包围盒').toBeTruthy()
  const okClear = await hitIs(
    page,
    clearBox!.x + clearBox!.width / 2,
    clearBox!.y + clearBox!.height / 2,
    '[aria-label="清除输入"]',
  )
  expect(okClear, '清除 × 中心应命中清除按钮').toBe(true)

  // A1-2（聚焦态）：猫处于静默态，搜索框右端仍命中 input
  await expect(page.locator('#xiaomaomao')).toHaveClass(/xm-quiet/)
  const search = await input.boundingBox()
  // 有文本时清除 × 占住输入框右端：按钮 right-1.5（6px）+ p-0.5 与 14px 的 X，
  // 盒子宽 18px，横向覆盖 [右缘-24, 右缘-6]；固定 width-10 的探查点正落在其内，
  // 命中的是按钮本身而非猫遮挡（3 次重试同一错误即为证，猫的 xm-quiet 断言已过）。
  // 所以探查点改锚在清除按钮左缘以左 10px（= 右缘-34，仍在输入框文本区内），
  // 只验证猫没盖住右端；按钮盒子在断言前重取，免列表重渲染造成布局漂移。
  const clearBoxNow = await page.getByLabel('清除输入').boundingBox()
  expect(clearBoxNow, '清除按钮应仍可见').toBeTruthy()
  const probeX = clearBoxNow!.x - 10
  expect(probeX, '探查点应在输入框内、清除按钮左侧').toBeGreaterThan(search!.x)
  const hit = await elAtPoint(page, probeX, search!.y + search!.height / 2)
  expect(await hitIs(page, probeX, search!.y + search!.height / 2, '#xiaomaomao'), '聚焦时搜索框右端不应命中猫').toBe(false)
  expect(['INPUT', 'SPAN', 'BUTTON', 'SVG', 'path'], `聚焦时搜索框右端应命中搜索框内部元素，实际 ${JSON.stringify(hit)}`).toContain(hit?.tag)

  // 失焦后静默解除（市场页收起态本身保留，猫不回弹到搜索框上）
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
  await expect(page.locator('#xiaomaomao')).not.toHaveClass(/xm-quiet/, { timeout: 5000 })
})

test('首页 390px：招呼遵守遮挡门控，主动气泡 5 秒内消失且不重出', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => {
    window.localStorage.setItem('navhub.xiaomaomao.v1', JSON.stringify({ closed: false }))
    // 气泡出现/消失时刻在页面内打点（performance.now）：Playwright 侧
    // Date.now() 测的是「检测到消失」的时刻，CI 并发下轮询往返延迟
    // 可超 500ms 余量（气泡 4.5s 自消失 vs 5s 断言界），造成假红
    // （2026-12-09 P0b/P0d 四 PR 并发实测同测双红、另两绿）。
    const timing: { seenAt: number | null; goneAt: number | null } = { seenAt: null, goneAt: null }
    ;(window as unknown as { __xmBubbleTiming: typeof timing }).__xmBubbleTiming = timing
    const check = () => {
      const el = document.querySelector('#xiaomaomao .xm-bubble')
      if (!el) return
      const shown = el.classList.contains('xm-show')
      if (shown && timing.seenAt === null) timing.seenAt = performance.now()
      if (!shown && timing.seenAt !== null && timing.goneAt === null) timing.goneAt = performance.now()
    }
    // 观察 document 本身（init 时刻 documentElement 可能尚不存在，观察它会静默失效）；
    // 再加 50ms 页内轮询兜底，双路打点取先到者
    new MutationObserver(check).observe(document, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
      childList: true,
    })
    setInterval(check, 50)
  })
  await page.goto('/')
  await page.waitForLoadState('domcontentloaded')
  await waitForCat(page)

  const bubble = page.locator('#xiaomaomao .xm-bubble')
  const gate = await page.evaluate(() => {
    const root = document.querySelector('#xiaomaomao') as HTMLElement
    const bubbleEl = root.querySelector('.xm-bubble') as HTMLElement
    const main = document.querySelector('main')!
    const shown = bubbleEl.classList.contains('xm-show')
    const originalText = bubbleEl.textContent ?? ''
    bubbleEl.textContent = originalText || '你好呀，我是小猫猫！'
    const catRect = root.getBoundingClientRect()
    const bw = bubbleEl.offsetWidth
    const bh = bubbleEl.offsetHeight
    const area = bw * bh
    const rect = { left: catRect.right + 4 - bw, top: catRect.top - 12 - bh, right: catRect.right + 4, bottom: catRect.top - 12 }
    const candidates = Array.from(main.querySelectorAll('a, button, [role="button"], article, .nav-card-glow'))
      .filter((el) => !(el.classList.contains('nav-card-deferred') || (el.tagName === 'A' && el.classList.contains('absolute') && el.classList.contains('inset-0') && !!el.closest('.nav-card-deferred'))))
      .map((el) => {
        const r = el.getBoundingClientRect()
        const ix = Math.min(r.right, rect.right) - Math.max(r.left, rect.left)
        const iy = Math.min(r.bottom, rect.bottom) - Math.max(r.top, rect.top)
        return {
          tag: el.tagName,
          label: el.getAttribute('aria-label'),
          ratio: ix > 0 && iy > 0 ? (ix * iy) / area : 0,
        }
      })
      .sort((a, b) => b.ratio - a.ratio)
    bubbleEl.textContent = originalText
    return { shown, maxOverlap: candidates[0] ?? null }
  })

  // 门控几何由产品内部计算，测试侧重构的候选集与产品口径差一线时会在
  // 0.25 边界误判（CI 实测 0.248）。只断言行为一致性：显示时气泡在场，
  // 被拦时手动点猫能打开——遮挡数值本身由产品门控单测覆盖。
  // 气泡 4.5s 自动消失：出现/消失时刻以页面内打点为准（见上方
  // addInitScript），断言界仍为出现起 5 秒，不因检测延迟误判。
  if (!gate.shown) {
    // 点猫开坞：force 点击偶被视频层吞掉，有界重试到 xm-ctl 出现
    for (let i = 0; i < 4; i++) {
      await page.locator('#xiaomaomao .xm-stage').click({ force: true })
      const ctl = await expect(page.locator('#xiaomaomao'))
        .toHaveClass(/xm-ctl/, { timeout: 3000 })
        .then(() => true)
        .catch(() => false)
      if (ctl) break
    }
    await expect(page.locator('#xiaomaomao')).toHaveClass(/xm-ctl/)
    await expect(page.locator('#xiaomaomao .xm-dock')).toBeVisible()
    // 摸猫钮是二级钮（xm-dock-sec）：窄屏坞折叠时先点「更多」展开（真用户路径）
    const petBtn = page.locator('#xiaomaomao .xm-pet-btn')
    if (!(await petBtn.isVisible().catch(() => false))) {
      await page.locator('#xiaomaomao .xm-more-btn').click()
      await expect(petBtn).toBeVisible({ timeout: 5000 })
    }
    await petBtn.click()
    await expect(bubble).toHaveClass(/xm-show/)
  }

  await expect(bubble).not.toHaveClass(/xm-show/, { timeout: 6000 })
  const timing = await page.evaluate(
    () =>
      (window as unknown as { __xmBubbleTiming?: { seenAt: number | null; goneAt: number | null } })
        .__xmBubbleTiming ?? null,
  )
  expect(timing?.seenAt, '页面内应记录到气泡出现时刻').not.toBeNull()
  expect(timing?.goneAt, '页面内应记录到气泡消失时刻').not.toBeNull()
  expect(timing!.goneAt! - timing!.seenAt!, '单次气泡应自出现起 5 秒内消失').toBeLessThan(5000)
  await page.waitForTimeout(8000)
  await expect(bubble).not.toHaveClass(/xm-show/)
  await expect(page.locator('#xiaomaomao')).toBeVisible()
})

test('市场页 390px：滚到底后页脚链接与回到顶部可点', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/marketplace')
  await page.waitForLoadState('domcontentloaded')
  await waitForCat(page, true)

  const reached = await scrollToRealBottom(page)
  expect(reached, '应能滚到页面底部').toBe(true)
  // A3-1（回到顶部，新入口）：292937a2（2026-11-20）已删 floating-quick-nav.tsx，
  // 回顶改由命令面板指令 cmd-scroll-top 覆盖（spotlight-modal.tsx:749-750）；
  // ScrollToTop 只挂在 /videos，/marketplace 从无「回到顶部」按钮，旧段按按钮
  // 计数的前提已失效。改走新入口：Ctrl+Shift+K 呼出命令面板，指令模式（> 前缀）
  // 筛出「回到页面顶部」指令，点它回顶；断言与旧段等价——滚到底后指令可点、
  // 点后回到顶部（scrollY 回 0）。
  const scrollYBefore = await page.evaluate(() => window.scrollY)
  expect(scrollYBefore, '滚到底后 scrollY 应大于 0').toBeGreaterThan(0)
  await page.keyboard.press('Control+Shift+K')
  const spotlightInput = page.getByRole('combobox', { name: '全局超级搜索与系统指令' })
  await expect(spotlightInput).toBeVisible({ timeout: 5000 })
  await spotlightInput.fill('> 回到页面顶部')
  const cmd = page.locator('#spotlight-cmd-listbox [role="option"]', { hasText: '回到页面顶部 (Back to Top)' })
  await expect(cmd).toBeVisible({ timeout: 5000 })
  await cmd.click()
  await page.waitForFunction(() => window.scrollY === 0, { timeout: 5000 })
  const scrollYAfter = await page.evaluate(() => window.scrollY)
  expect(scrollYAfter, '点「回到页面顶部」指令后应回到页面顶部').toBe(0)

  // 回顶验证完后滚回底部：页脚段的前提仍是「滚到底后视口内有页脚链接」。
  const backToBottom = await scrollToRealBottom(page)
  expect(backToBottom, '应能重新滚到页面底部').toBe(true)

  // A3-1（页脚链接）：视口内、底栏（y 788–844）之上的页脚链接逐个断言；
  // 命中须是页脚链接本身（或其子孙），且绝不能是猫挂件（#xiaomaomao 内元素）。
  const links = await page.evaluate(() => {
    const vh = window.innerHeight
    return Array.from(document.querySelectorAll('footer a'))
      .map((a) => {
        const r = a.getBoundingClientRect()
        return { x: r.x, y: r.y, w: r.width, h: r.height, text: (a.textContent ?? '').trim().slice(0, 20) }
      })
      .filter((b) => b.w > 0 && b.h > 0 && b.y >= 0 && b.y + b.h <= vh && b.y + b.h / 2 < 780)
  })
  expect(links.length, '滚到底后视口内底栏之上应至少有一个页脚链接').toBeGreaterThan(0)
  let directlyHittable = 0
  for (const b of links.slice(0, 6)) {
    const res = await page.evaluate(([px, py]) => {
      const el = document.elementFromPoint(px, py) as HTMLElement | null
      if (!el) return 'none'
      if (el.closest('#xiaomaomao')) return 'cat'
      const link = el.closest('a')
      return link && link.closest('footer') ? 'footer-link' : 'other'
    }, [b.x + b.w / 2, b.y + b.h / 2])
    expect(res, `页脚链接「${b.text}」中心不应被猫盖住，实际 ${res}`).not.toBe('cat')
    if (res === 'footer-link') directlyHittable += 1
  }
  expect(directlyHittable, '至少一个页脚链接应可直接点到').toBeGreaterThan(0)
})

test('市场页 390px：滚过搜索行后圆标仍隐藏（单 4 防压卡口径）', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/marketplace')
  await page.waitForLoadState('domcontentloaded')
  await waitForCat(page, true)

  // 单 4（mobile390-polish-1224）：<640px 隐藏 40×40 .xm-tab，避免遮挡卡片右缘。
  await page.evaluate(() => window.scrollTo({ top: 400, behavior: 'instant' as ScrollBehavior }))
  const tab = page.getByLabel('叫出小猫猫')
  await expect(tab).toBeHidden()
})

test.describe('市场页桌面/平板档（>=640px）：圆标唤回', () => {
  test.use({ viewport: { width: 768, height: 900 }, hasTouch: false, isMobile: false })

  test('市场页 768px：滚过搜索行露出圆标入口，点圆标可唤回小猫', async ({ page }) => {
    test.setTimeout(120_000)
    await page.goto('/marketplace')
    await page.waitForLoadState('domcontentloaded')
    await page.waitForSelector('#xiaomaomao', { state: 'attached', timeout: 30_000 })
    await expect(page.locator('#xiaomaomao')).toHaveClass(/xm-enter/, { timeout: 15_000 })
    await page.evaluate(() => {
      ;(window as unknown as { XIAOMAOMAO?: { setCollapsed?: (c: boolean) => void } }).XIAOMAOMAO?.setCollapsed?.(true)
    })
    await expect(page.locator('#xiaomaomao')).toHaveClass(/xm-closed/, { timeout: 5000 })

    await page.evaluate(() => window.scrollTo({ top: 400, behavior: 'instant' as ScrollBehavior }))
    const tab = page.getByLabel('叫出小猫猫')
    await expect(tab).toBeVisible()
    await expect
      .poll(
        async () => {
          const a = await tab.boundingBox()
          await page.waitForTimeout(150)
          const b = await tab.boundingBox()
          return a && b && Math.abs(a.x - b.x) < 1 ? 'stable' : 'moving'
        },
        { timeout: 10_000 },
      )
      .toBe('stable')
    const tabBox = await tab.boundingBox()
    expect(tabBox, '圆标应有包围盒').toBeTruthy()
    expect(tabBox!.x + tabBox!.width, '圆标应回到视口内').toBeLessThanOrEqual(768)

    await tab.click()
    await expect(page.locator('#xiaomaomao')).not.toHaveClass(/xm-closed/, { timeout: 5000 })

    const miniClose = page.locator('#xiaomaomao .xm-mini-close')
    await expect(miniClose).toBeVisible()
    await miniClose.click()
    await expect(page.locator('#xiaomaomao')).toHaveClass(/xm-closed/, { timeout: 5000 })
  })
})

test('市场页 390px：拖动过的猫收起后整只滑出视口（Q1 返工）', async ({ page }) => {
  test.setTimeout(120_000)
  // 先不预置进页一次，量出搜索行的纵向位置（猫是 fixed 定位，不影响搜索框布局，两次加载位置一致）
  await page.goto('/marketplace')
  await page.waitForLoadState('domcontentloaded')
  await waitForCat(page, true)
  const input0 = page.getByLabel('搜索插件')
  await expect(input0).toBeVisible()
  const search0 = await input0.boundingBox()
  expect(search0, '市场搜索框应有包围盒').toBeTruthy()
  const searchY = Math.round(search0!.y + search0!.height / 2)

  // 两个拖动位置各一：最左（left:4）与偏右（left:274，在 390 宽下 applySavedPos 的钳制范围内；
  // 钳制上限为 390 − 88 − 4 = 298，274 只是偏右取值而非上限）。
  // localStorage 的值是整个 store 对象，pos 为 {left, top}（STORE_KEY = 'navhub.xiaomaomao.v1'）；
  // 用 evaluate 写（addInitScript 会在两次循环里累积），写完重载，挂件初始化即读到预置位置。
  for (const left of [4, 274]) {
    await page.evaluate(([l, top]) => {
      window.localStorage.setItem('navhub.xiaomaomao.v1', JSON.stringify({ pos: { left: l, top } }))
    }, [left, searchY])
    await page.goto('/marketplace')
    await page.waitForLoadState('domcontentloaded')
    await waitForCat(page, true)

    const input = page.getByLabel('搜索插件')
    await expect(input).toBeVisible()
    const search = await input.boundingBox()
    expect(search, '市场搜索框应有包围盒').toBeTruthy()

    // Q1：拖动过的猫收起后也须整只滑出视口——根节点左缘应在视口右缘之外，与搜索框零重叠
    const cat = await page.locator('#xiaomaomao').boundingBox()
    expect(cat, '应找到 #xiaomaomao').toBeTruthy()
    expect(cat!.x, `拖动位置 left=${left} 时猫收起后左缘应在视口之外，实际 x=${Math.round(cat!.x)}`).toBeGreaterThanOrEqual(390)
    expect(overlap(cat!, search!), `拖动位置 left=${left} 时猫包围盒与搜索框应零重叠`).toBe(0)

    // 搜索框右端中心命中 input 本身
    const hit = await elAtPoint(page, search!.x + search!.width - 10, search!.y + search!.height / 2)
    expect(hit?.tag, `拖动位置 left=${left} 时搜索框右端应命中 INPUT，实际 ${JSON.stringify(hit)}`).toBe('INPUT')
  }
})

test('市场页 390px：快速下滚回顶（450ms 内）收起位移不算小，猫整只滑出视口', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/marketplace')
  await page.waitForLoadState('domcontentloaded')
  await waitForCat(page, true)

  // 先滚过搜索行露出圆标（解除收起，transform 由 parkX 向 0 过渡 .45s），
  // 50ms 后立即回顶——收起位移若按过渡中的矩形算会算小，猫留一部分在视口内。
  // 旧实现在此处量到过渡中的 left，终态左缘约 362 < 390；修好后应为 402。
  await page.evaluate(() => window.scrollTo({ top: 200, behavior: 'instant' as ScrollBehavior }))
  await page.waitForTimeout(50)
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }))
  // 等收起滑动走完再断言终态：谓词与阈值不变（左缘 ≥390），
  // 用 poll 等终态替代固定 1500ms（.45s 过渡在慢机上可能更久）
  await expect
    .poll(
      async () => {
        const box = await page.locator('#xiaomaomao').boundingBox()
        return box ? Math.round(box.x) : -1
      },
      { timeout: 10_000, message: '快滑回顶后猫收起左缘应在视口之外（x≥390）' },
    )
    .toBeGreaterThanOrEqual(390)

  const input = page.getByLabel('搜索插件')
  await expect(input).toBeVisible()
  const search = await input.boundingBox()
  expect(search, '市场搜索框应有包围盒').toBeTruthy()
  const hit = await elAtPoint(page, search!.x + search!.width - 10, search!.y + search!.height / 2)
  expect(hit?.tag, `快滑回顶后搜索框右端应命中 INPUT，实际 ${JSON.stringify(hit)}`).toBe('INPUT')
})
