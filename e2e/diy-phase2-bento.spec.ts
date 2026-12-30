import { test, expect, type Page } from '@playwright/test'
import { acquireNavReadLock, ensureBaselineHome } from './helpers';

// 导航读锁：settings 单分类播种 / degrade 降级桩窗口内首页数据被改写，
// 本文件让行等待（写者恢复基线后放行），避免读到中途数据假红
let releaseNavReadLock: (() => void) | undefined;
test.beforeAll(async ({ playwright }) => {
  test.setTimeout(900_000);
  releaseNavReadLock = await acquireNavReadLock();
  const req = await playwright.request.newContext();
  try {
    await ensureBaselineHome(req);
  } finally {
    await req.dispose();
  }
});
test.afterAll(async () => {
  releaseNavReadLock?.();
});

/**
 * DIY 排版工坊 Phase 2 端到端验收测试（12 列 Bento 自由画布 + 双层引擎协同）：
 * 1. V1 → V2 无损迁移：预置 Phase 1 LocalStorage 后加载页面，自动升维 version: 2 并保留顺序与回收站
 * 2. 左右并排与自由缩放：A/B 均设为 6 列宽左右并排（y 对齐且 B.x > A.x），刷新页面后持久化生效
 * 3. 双层拖拽零冲突：
 *    - 并排态拖 A 内部卡片到右侧 B 指定位置 → 卡片跨区落位成功且 A/B 外层坐标未偏移
 *    - 拖 A 标题栏抓手换位 → 区块整体换位成功且内部卡片顺序未误改
 * 4. 紧凑大纲态与防跳变：开启「大纲全景」所有区块折叠为紧凑胶囊，拖动后退出大纲正确恢复展开
 * 5. 撤销 / 重做：区块缩放与换位后 Ctrl+Z 精确还原、Ctrl+Shift+Z 恢复
 * 6. 多断点隔离：1440x900 双列并排 → 切 390x844 自动单列无溢出 → 切回 1440x900 双列完好无损
 */


// 移动端首个 nav-grid 可能只有 1 张可拖卡；选第一个可拖卡 >=3 的网格（桌面端即首网格）。
async function richGridIndex(page: Page): Promise<number> {
  return page.evaluate(() => {
    const grids = [...document.querySelectorAll('[data-nav-grid]')];
    const counts = grids.map((g) => g.querySelectorAll('[data-diy-draggable]').length);
    const rich = counts.findIndex((c) => c >= 3);
    if (rich >= 0) return rich;
    let best = 0;
    counts.forEach((c, i) => { if (c > (counts[best] ?? 0)) best = i; });
    return best;
  });
}


async function scrollRevealAll(page: Page) {
  await page.evaluate(async () => {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    await new Promise((r) => setTimeout(r, 200));
    for (let i = 0; i < 80; i++) {
      window.scrollBy({ top: Math.floor(window.innerHeight * 1.0), behavior: 'instant' as ScrollBehavior });
      await new Promise((r) => setTimeout(r, 60));
      if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 10) break;
    }
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    await new Promise((r) => setTimeout(r, 300));
  });
}

async function enterDiyMode(page: Page) {
  test.setTimeout(240_000) // 进入重试+45s 补卡轮询+拖拽，90s 全局预算不够
  const hud = page.locator('[data-diy-hud="true"]')
  if (await hud.isVisible().catch(() => false)) return hud
  // 工具栏 DIY 一键开关（data-testid 稳定；双态 aria-label 会随编辑态变化，不能按名字定位）。
  // isVisible() 不等待，用 waitFor 等客户端水合把 onClick 绑上。
  const diyToggle = page.getByTestId('diy-toggle-btn').first()
  const ready = await diyToggle
    .waitFor({ state: 'visible', timeout: 15_000 })
    .then(() => true)
    .catch(() => false)
  // 冷启动/负载下首击可能被水合吞掉：有界重试直到 HUD 真实出现，断言不变
  const startBtn = page.getByRole('button', { name: '开启 DIY', exact: true })
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await hud.isVisible().catch(() => false)) break
    if (ready) {
      await diyToggle.click().catch(() => {})
      const winner = await Promise.race([
        startBtn.waitFor({ state: 'visible', timeout: 10_000 }).then(() => 'dialog' as const),
        hud.waitFor({ state: 'visible', timeout: 10_000 }).then(() => 'toolbar' as const),
      ]).catch(() => 'none' as const)
      if (winner === 'dialog') {
        await startBtn.click().catch(() => {})
      } else if (winner === 'none') {
        await page.keyboard.press('Control+e')
      }
    } else {
      await page.locator('body').click({ position: { x: 10, y: 10 } }).catch(() => {})
      await page.keyboard.press('Control+e')
    }
    const ok = await hud
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true)
      .catch(() => false)
    if (ok) break
  }
  await expect(hud).toBeVisible({ timeout: 15_000 })
  // 渐进渲染下首网格卡片逐帧补齐：拖拽/计数断言前等首网格至少 3 张可拖卡落地
  // 同上：补卡由可见性驱动，轮询中滚动首网格触发揭示
  {
    const deadline = Date.now() + 90_000
    let count = 0
    for (;;) {
      count = await page.locator('[data-nav-grid]').nth(await richGridIndex(page)).locator('[data-diy-draggable]').count()
      if (count >= 3 || Date.now() >= deadline) break
      await page.locator('[data-nav-grid]').nth(await richGridIndex(page)).scrollIntoViewIfNeeded().catch(() => {})
      await scrollRevealAll(page);
      await page.waitForTimeout(600)
    }
    expect(count, '首网格 90 秒内仍不足 3 张可拖卡（渐进渲染未补齐）').toBeGreaterThanOrEqual(3)
  }

  // 拖拽前等首网格布局稳定：渐进渲染补卡会让卡片位移，拖拽落点随之漂移
  // （CI 实测重排结果错位）。连续两次采样卡序一致才放行，断言不变。
  {
    const deadline = Date.now() + 30_000;
    let prev = '';
    for (;;) {
      const cur = await page.evaluate(() => {
        const grid = document.querySelector('[data-testid="layout-block"], [data-nav-grid]');
        if (!grid) return '';
        return Array.from(grid.querySelectorAll('[data-testid="site-card"], [data-diy-draggable]'))
          .map((el) => el.getAttribute('data-diy-draggable') || el.getAttribute('data-site-id') || '')
          .join(',');
      });
      if (cur && cur === prev) break;
      prev = cur;
      if (Date.now() > deadline) break;
      await page.waitForTimeout(300);
    }
  }

  await expect(page.locator('[data-bento-canvas="rgl"]')).toBeVisible({ timeout: 15_000 })
  return hud
}

async function dragMouse(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 24,
) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.waitForTimeout(80)
  for (let i = 1; i <= steps; i += 1) {
    await page.mouse.move(
      from.x + ((to.x - from.x) * i) / steps,
      from.y + ((to.y - from.y) * i) / steps,
    )
    await page.waitForTimeout(30)
  }
  await page.waitForTimeout(200)
  await page.mouse.up()
  await page.waitForTimeout(500)
}

test.describe('DIY 排版工坊 Phase 2 端到端验收（12 列 Bento 自由画布）', () => {
  test('1. V1 → V2 无损迁移：预置 Phase 1 LocalStorage 后自动升维 version: 2 并保留顺序与回收站', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })

    // 预置纯 Phase 1 存储数据（不含 workspaceLayoutV2）+ 回收站条目
    await page.evaluate(() => {
      const phase1 = {
        version: 3,
        viewMode: 'hybrid',
        cardDisplayMode: 'standard',
        canvasBackground: 'mesh',
        accentColor: 'default',
        heroDeckCollapsed: false,
        heroDeckWidgets: ['quick-search'],
        enableAdaptiveRanking: false,
        rankingMode: 'default',
        categoryOrder: ['frontend', 'ai-tools'],
        pinnedCategoryIds: [],
        hiddenCategoryIds: [],
        collapsedCategoryIds: [],
        pinnedSiteIdsByCategory: {},
        siteOrderByCategory: { 'ai-chat': ['site-demo-2', 'site-demo-1'] },
        customCategories: [],
        siteCategoryOverrides: {},
        updatedAt: Date.now(),
      }
      localStorage.setItem('navhub_home_diy_config_v3', JSON.stringify(phase1))
      localStorage.setItem(
        'navhub_feature_mask_v1',
        JSON.stringify({
          hiddenModules: [],
          hiddenCategories: [],
          hiddenSubcategories: [],
          hiddenSites: ['site:demo-trash-1'],
          hiddenFeatures: [],
          cardElements: { showDescription: true, showTags: true, showQuickLookBadge: true, showPinnedBadge: true },
          trashBin: [
            {
              id: 'site:demo-trash-1',
              level: 'L3_SITE',
              title: 'Phase1 已删除站点',
              deletedAt: 1700000000000,
            },
          ],
          bypassMaskTemporarily: false,
        }),
      )
    })

    await page.reload({ waitUntil: 'networkidle' })

    // 等待 hydrateHomeDiy 完成无损升维并回写 localStorage
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const raw = localStorage.getItem('navhub_home_diy_config_v3')
            if (!raw) return null
            const parsed = JSON.parse(raw) as {
              workspaceLayoutV2?: {
                version?: number
                breakpoints?: { lg?: Array<{ id: string; w: number; x: number }> }
                blockOverrides?: Record<string, { siteOrder?: string[] }>
                trash?: Array<{ id: string; title: string }>
              }
            }
            return parsed.workspaceLayoutV2 ?? null
          }),
        { timeout: 10_000 },
      )
      .toMatchObject({
        version: 2,
        blockOverrides: { 'ai-chat': { siteOrder: ['site-demo-2', 'site-demo-1'] } },
      })

    const v2 = await page.evaluate(() => {
      const parsed = JSON.parse(localStorage.getItem('navhub_home_diy_config_v3') || '{}')
      return parsed.workspaceLayoutV2
    })
    expect(v2.breakpoints.lg.map((b: { id: string }) => b.id)).toEqual(['frontend', 'ai-tools'])
    expect(v2.trash.some((t: { id: string }) => t.id === 'site:demo-trash-1')).toBe(true)
  })

  test('2 & 5 & 6. 左右并排缩放 + 刷新持久化 + Ctrl+Z/Shift+Z 撤销重做 + 1440/390 多断点隔离', async ({ page }) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.evaluate(() => {
      localStorage.removeItem('navhub_home_diy_config_v3')
      localStorage.removeItem('navhub_feature_mask_v1')
    })
    await page.reload({ waitUntil: 'networkidle' })

    await enterDiyMode(page)

    const blocks = page.locator('[data-bento-block-id]')
    await expect(blocks.nth(1)).toBeVisible({ timeout: 15_000 })
    const blockAId = await blocks.nth(0).getAttribute('data-bento-block-id')
    const blockBId = await blocks.nth(1).getAttribute('data-bento-block-id')
    expect(blockAId).toBeTruthy()
    expect(blockBId).toBeTruthy()

    // 1) 通过属性检查器将区块 A 与区块 B 均缩为 6 列（并排放置）
    await page.locator(`[data-testid="bento-inspect-${blockAId}"]`).click()
    await expect(page.locator('[data-testid="diy-block-inspector"]')).toBeVisible()
    await page.locator('[data-testid="inspector-width-6"]').click()
    // 正向等宽度落到区块属性，不用固定 250ms 猜渲染
    await expect
      .poll(() => blocks.nth(0).getAttribute('data-bento-w'), { timeout: 10_000 })
      .toBe('6')
    // 检查器抽屉会盖住 B 的检查按钮（CI 实测拦截点击）：先关再点 B
    await page.getByRole('button', { name: '关闭属性检查器' }).click()
    await expect(page.getByTestId('diy-block-inspector')).toBeHidden({ timeout: 10_000 })

    await page.locator(`[data-testid="bento-inspect-${blockBId}"]`).click()
    await page.locator('[data-testid="inspector-width-6"]').click()
    await expect
      .poll(() => blocks.nth(1).getAttribute('data-bento-w'), { timeout: 10_000 })
      .toBe('6')

    // 关闭检查器方便拖拽 B 到 A 右侧（若自动吸附已并排则直接校验，否则拖到 A 右侧）
    await page.getByRole('button', { name: '关闭属性检查器' }).click()
    await expect(page.getByTestId('diy-block-inspector')).toBeHidden({ timeout: 10_000 })

    const blockALoc = page.locator(`[data-bento-block-id="${blockAId}"]`)
    const blockBLoc = page.locator(`[data-bento-block-id="${blockBId}"]`)

    let boxA = await blockALoc.boundingBox()
    let boxB = await blockBLoc.boundingBox()
    expect(boxA).not.toBeNull()
    expect(boxB).not.toBeNull()

    if (Math.abs(boxA!.y - boxB!.y) > 20 || boxB!.x <= boxA!.x) {
      // 把区块 B 的标题栏抓手拖到区块 A 右侧并排位
      const handleB = page.locator(`[data-bento-drag-handle="${blockBId}"]`)
      await handleB.scrollIntoViewIfNeeded()
      const hBox = await handleB.boundingBox()
      boxA = await blockALoc.boundingBox()
      expect(hBox).not.toBeNull()
      await dragMouse(
        page,
        { x: hBox!.x + hBox!.width / 2, y: hBox!.y + hBox!.height / 2 },
        { x: boxA!.x + boxA!.width + 120, y: boxA!.y + 24 },
      )
      boxA = await blockALoc.boundingBox()
      boxB = await blockBLoc.boundingBox()
    }

    // 校验左右并排：y 对齐且 B.x > A.x
    expect(Math.abs(boxA!.y - boxB!.y)).toBeLessThan(20)
    expect(boxB!.x).toBeGreaterThan(boxA!.x + 100)
    expect(await blockALoc.getAttribute('data-bento-w')).toBe('6')
    expect(await blockBLoc.getAttribute('data-bento-w')).toBe('6')

    // 2) 验证 Ctrl+Z 撤销（B 宽度/坐标回退）与 Ctrl+Shift+Z 重做恢复
    // 正向轮询属性变化，不用固定 300ms + 单次快照
    await page.keyboard.press('Control+z')
    await expect
      .poll(
        async () => {
          const w = await blockBLoc.getAttribute('data-bento-w')
          const x = await blockBLoc.getAttribute('data-bento-x')
          return w !== '6' || x === '0'
        },
        { timeout: 10_000 },
      )
      .toBe(true)

    await page.keyboard.press('Control+Shift+Z')
    await expect
      .poll(() => blockBLoc.getAttribute('data-bento-w'), { timeout: 10_000 })
      .toBe('6')

    // 3) 退出编辑态并刷新页面，验证静态浏览态（Zero-RGL）持久化保持双列并排
    await page.waitForTimeout(500)
    await page.locator('[data-testid="diy-btn-done"]').click()
    await page.waitForTimeout(450)
    await page.reload({ waitUntil: 'networkidle' })

    await expect
      .poll(async () => page.locator(`[data-bento-block-id="${blockAId}"]`).getAttribute('data-bento-w'), {
        timeout: 10_000,
      })
      .toBe('6')
    await expect(page.locator(`[data-bento-block-id="${blockBId}"]`)).toHaveAttribute('data-bento-w', '6')

    // y 对齐用 poll 等布局落定：断点切换/刷新后网格重排是异步的，一次性读
    // boundingBox 会读到重排中的中间值——main 2bfabb41 同测此处读到 Δy=177
    //（retry1 为 143），而 trace 终态存储布局正确（B x=6,y=0,w=6），属测
    // 试时序问题非产品回归；布局若永不落定，poll 超时仍会如实红灯。
    await expect
      .poll(
        async () => {
          const a = await page.locator(`[data-bento-block-id="${blockAId}"]`).boundingBox()
          const b = await page.locator(`[data-bento-block-id="${blockBId}"]`).boundingBox()
          if (!a || !b) return Number.POSITIVE_INFINITY
          return Math.abs(a.y - b.y)
        },
        { timeout: 10_000 },
      )
      .toBeLessThan(20)
    const staticBoxA = await page.locator(`[data-bento-block-id="${blockAId}"]`).boundingBox()
    const staticBoxB = await page.locator(`[data-bento-block-id="${blockBId}"]`).boundingBox()
    expect(staticBoxA).not.toBeNull()
    expect(staticBoxB).not.toBeNull()
    expect(staticBoxB!.x).toBeGreaterThan(staticBoxA!.x + 100)

    // 4) 多断点隔离：切到 390x844 自动降级为 sm 单列无溢出，切回 1440x900 双列完好无损
    await page.setViewportSize({ width: 390, height: 844 })
    await expect
      .poll(async () => page.locator('[data-bento-canvas="static"]').getAttribute('data-bento-bp'), {
        timeout: 8_000,
      })
      .toBe('sm')
    const mobileBoxA = await page.locator(`[data-bento-block-id="${blockAId}"]`).boundingBox()
    const mobileBoxB = await page.locator(`[data-bento-block-id="${blockBId}"]`).boundingBox()
    expect(mobileBoxA).not.toBeNull()
    expect(mobileBoxB).not.toBeNull()
    expect(mobileBoxA!.x + mobileBoxA!.width).toBeLessThanOrEqual(392)
    expect(mobileBoxB!.y).toBeGreaterThan(mobileBoxA!.y + 40)

    await page.setViewportSize({ width: 1440, height: 900 })
    await expect
      .poll(async () => page.locator('[data-bento-canvas="static"]').getAttribute('data-bento-bp'), {
        timeout: 8_000,
      })
      .toBe('lg')
    // 同上：390→1440 断点切回后用 poll 等 lg 布局落定（main b08ed264
    // 同测此处读到 Δy=177，retry1 为 143；终态存储布局正确）。
    await expect
      .poll(
        async () => {
          const a = await page.locator(`[data-bento-block-id="${blockAId}"]`).boundingBox()
          const b = await page.locator(`[data-bento-block-id="${blockBId}"]`).boundingBox()
          if (!a || !b) return Number.POSITIVE_INFINITY
          return Math.abs(a.y - b.y)
        },
        { timeout: 10_000 },
      )
      .toBeLessThan(20)
    const restoredBoxA = await page.locator(`[data-bento-block-id="${blockAId}"]`).boundingBox()
    const restoredBoxB = await page.locator(`[data-bento-block-id="${blockBId}"]`).boundingBox()
    expect(restoredBoxB!.x).toBeGreaterThan(restoredBoxA!.x + 100)
  })

  test('3. 双层拖拽零冲突：并排跨区块拖卡不偏移外层坐标 + 拖标题栏抓手不误改内部卡序', async ({ page }) => {
    test.setTimeout(240_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.evaluate(() => {
      localStorage.removeItem('navhub_home_diy_config_v3')
      localStorage.removeItem('navhub_feature_mask_v1')
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('[data-bento-block-id]').first()).toBeVisible({ timeout: 20_000 })

    await enterDiyMode(page)

    const blocks = page.locator('[data-bento-block-id]')
    await expect(blocks.nth(1)).toBeVisible({ timeout: 15_000 })
    const blockAId = (await blocks.nth(0).getAttribute('data-bento-block-id'))!
    const blockBId = (await blocks.nth(1).getAttribute('data-bento-block-id'))!

    // 将 A 与 B 均设为 6 列，并把 B 拖到 A 右侧形成真实左右并排
    await page.locator(`[data-testid="bento-inspect-${blockAId}"]`).click()
    await page.locator('[data-testid="inspector-width-6"]').click()
    await page.getByRole('button', { name: '关闭属性检查器' }).click()
    await expect(page.getByTestId('diy-block-inspector')).toBeHidden({ timeout: 10_000 })
    await page.locator(`[data-testid="bento-inspect-${blockBId}"]`).click()
    await page.locator('[data-testid="inspector-width-6"]').click()
    await page.getByRole('button', { name: '关闭属性检查器' }).click()
    await page.waitForTimeout(250)

    const blockALoc = page.locator(`[data-bento-block-id="${blockAId}"]`)
    const blockBLoc = page.locator(`[data-bento-block-id="${blockBId}"]`)

    // 若 B 尚未在 A 右侧，先通过大纲全景把 B 拖至 A 右侧 (x=6, y=0) 再退出大纲态
    const bXNow = await blockBLoc.getAttribute('data-bento-x')
    if (bXNow === '0') {
      const outlineToggle = page.locator('[data-testid="diy-btn-outline"]')
      await outlineToggle.click()
      await expect(page.locator('[data-bento-canvas="rgl"]')).toHaveAttribute('data-bento-outline', 'true')
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }))
      await page.waitForTimeout(250)
      const oA = await page.locator(`[data-bento-outline-card="${blockAId}"]`).boundingBox()
      const oB = await page.locator(`[data-bento-outline-card="${blockBId}"]`).boundingBox()
      expect(oA).not.toBeNull()
      expect(oB).not.toBeNull()
      await dragMouse(
        page,
        { x: oB!.x + 28, y: oB!.y + oB!.height / 2 },
        { x: oA!.x + oA!.width + 80, y: oA!.y + oA!.height / 2 },
      )
      await outlineToggle.click()
      await expect(page.locator('[data-bento-canvas="rgl"]')).toHaveAttribute('data-bento-outline', 'false')
      await page.waitForTimeout(300)
    }

    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }))
    await page.waitForTimeout(200)

    const boxA = await blockALoc.boundingBox()
    const boxB = await blockBLoc.boundingBox()
    expect(boxA).not.toBeNull()
    expect(boxB).not.toBeNull()
    expect(Math.abs(boxA!.y - boxB!.y)).toBeLessThan(20)
    expect(boxB!.x).toBeGreaterThan(boxA!.x + 100)

    const aCoordsBefore = {
      x: await blockALoc.getAttribute('data-bento-x'),
      y: await blockALoc.getAttribute('data-bento-y'),
      w: await blockALoc.getAttribute('data-bento-w'),
    }
    const bCoordsBefore = {
      x: await blockBLoc.getAttribute('data-bento-x'),
      y: await blockBLoc.getAttribute('data-bento-y'),
      w: await blockBLoc.getAttribute('data-bento-w'),
    }

    // 3a. 跨区块拖拽：从左侧区块 A 拖第一张卡片到右侧区块 B 第一张卡片位置
    const cardA0 = blockALoc.locator('[data-dnd-card]').first()
    const cardB0 = blockBLoc.locator('[data-dnd-card]').first()
    await expect(cardA0).toBeVisible()
    await expect(cardB0).toBeVisible()
    const movedCardId = (await cardA0.getAttribute('data-dnd-card'))!

    // 跨区拖拽落点用目标卡右缘（中心驻留会触发合并文件夹意图、sortable
    // 补位也会让中心落点差一格）；拖前自检抓取点命中源卡本身，落位未成
    // 有界重拖一次（真用户也会再拖），断言不变
    const dragCardToB = async () => {
      await cardA0.scrollIntoViewIfNeeded()
      await cardB0.scrollIntoViewIfNeeded()
      await page.waitForTimeout(300)
      const cABox = await cardA0.boundingBox()
      const cBBox = await cardB0.boundingBox()
      expect(cABox).not.toBeNull()
      expect(cBBox).not.toBeNull()
      const sx = cABox!.x + cABox!.width / 2
      const sy = cABox!.y + cABox!.height / 2
      const hitSelf = await page.evaluate(
        ([x, y, id]) =>
          document.elementFromPoint(x, y)?.closest('[data-dnd-card]')?.getAttribute('data-dnd-card') === id,
        [sx, sy, movedCardId] as const,
      )
      expect(hitSelf, '抓取点未命中源卡（被遮挡或布局漂移）').toBe(true)
      await dragMouse(
        page,
        { x: sx, y: sy },
        { x: cBBox!.x + cBBox!.width * 0.85, y: cBBox!.y + cBBox!.height / 2 },
      )
    }
    await dragCardToB()
    const inB = () =>
      blockBLoc
        .locator('[data-dnd-card]')
        .evaluateAll((els) => els.map((e) => e.getAttribute('data-dnd-card') || ''))
    if (!(await inB()).includes(movedCardId)) {
      await page.waitForTimeout(800)
      if (!(await inB()).includes(movedCardId)) await dragCardToB()
    }

    // 校验卡片跨区落位成功，且外层 A/B 坐标零偏移
    await expect.poll(inB, { timeout: 30_000 }).toContain(movedCardId)
    expect(await blockALoc.getAttribute('data-bento-x')).toBe(aCoordsBefore.x)
    expect(await blockALoc.getAttribute('data-bento-y')).toBe(aCoordsBefore.y)
    expect(await blockBLoc.getAttribute('data-bento-x')).toBe(bCoordsBefore.x)
    expect(await blockBLoc.getAttribute('data-bento-y')).toBe(bCoordsBefore.y)

    // 3b. 拖区块 A 标题栏抓手到右侧与 B 互换，验证区块换位成功且 A 内部卡片顺序未变
    const aCardsBeforeMove = await blockALoc
      .locator('[data-dnd-card]')
      .evaluateAll((els) => els.slice(0, 3).map((e) => e.getAttribute('data-dnd-card') || ''))
    const handleA = page.locator(`[data-bento-drag-handle="${blockAId}"]`)
    const handleB = page.locator(`[data-bento-drag-handle="${blockBId}"]`)
    const hABox = await handleA.boundingBox()
    const hBBox = await handleB.boundingBox()
    expect(hABox).not.toBeNull()
    expect(hBBox).not.toBeNull()

    await dragMouse(
      page,
      { x: hABox!.x + hABox!.width / 2, y: hABox!.y + hABox!.height / 2 },
      { x: hBBox!.x + hBBox!.width / 2 + 160, y: hBBox!.y + hBBox!.height / 2 },
    )

    const aCardsAfterMove = await blockALoc
      .locator('[data-dnd-card]')
      .evaluateAll((els) => els.slice(0, 3).map((e) => e.getAttribute('data-dnd-card') || ''))
    expect(aCardsAfterMove).toEqual(aCardsBeforeMove)
    expect(await blockALoc.getAttribute('data-bento-x')).not.toBe(aCoordsBefore.x)
  })

  test('4. 紧凑大纲态与防跳变：开启大纲全景折叠为紧凑胶囊，拖动落位后恢复展开', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.evaluate(() => {
      localStorage.removeItem('navhub_home_diy_config_v3')
      localStorage.removeItem('navhub_feature_mask_v1')
    })
    await page.reload({ waitUntil: 'networkidle' })

    await enterDiyMode(page)

    const outlineToggle = page.locator('[data-testid="diy-btn-outline"]')
    await expect(outlineToggle).toBeVisible()
    await outlineToggle.click()
    await expect(page.locator('[data-bento-canvas="rgl"]')).toHaveAttribute('data-bento-outline', 'true')

    const outlineCards = page.locator('[data-bento-outline-card]')
    await expect(outlineCards.nth(1)).toBeVisible({ timeout: 10_000 })

    const firstId = (await outlineCards.nth(0).getAttribute('data-bento-outline-card'))!
    const box0 = await outlineCards.nth(0).boundingBox()
    const box1 = await outlineCards.nth(1).boundingBox()
    expect(box0).not.toBeNull()
    expect(box1).not.toBeNull()
    // 紧凑胶囊高度应显著压缩（<= 120px）
    expect(box0!.height).toBeLessThanOrEqual(120)
    expect(box1!.height).toBeLessThanOrEqual(120)

    // 大纲态下把第 1 个区块拖到第 2 个区块下方
    await dragMouse(
      page,
      { x: box0!.x + box0!.width / 2, y: box0!.y + box0!.height / 2 },
      { x: box1!.x + box1!.width / 2, y: box1!.y + box1!.height + 30 },
    )

    // 退出大纲全景，恢复正常展开态
    await outlineToggle.click()
    await expect(page.locator('[data-bento-canvas="rgl"]')).toHaveAttribute('data-bento-outline', 'false')

    // 退出大纲后自动高度异步展开：轮询高度而非单次采样（负载下采样到 96px 中间态实证）
    await expect
      .poll(
        async () => (await page.locator(`[data-bento-block-id="${firstId}"]`).boundingBox())?.height ?? 0,
        { timeout: 15_000 },
      )
      .toBeGreaterThan(180)
  })
})
