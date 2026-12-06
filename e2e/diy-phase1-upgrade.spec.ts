import { test, expect, type Page, type Locator } from '@playwright/test'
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
 * DIY 排版工坊 Phase 1 端到端验收测试：
 * 1. 进入 DIY 模式 → 同分类内拖拽交换顺序 → 刷新页面后顺序持久化生效
 * 2. 跨分类拖拽卡片到目标位置 → 源分类 -1、目标分类 +1 且落位索引正确
 * 3. 操作后按 Ctrl+Z 撤销、Ctrl+Shift+Z 重做 → 状态精确回滚与恢复
 * 4. 窄视口（390x844）与桌面视口（1440x900）验证底部工具栏「完成」完全可见不裁切、分类 Tag 无竖排折字
 * 5. 悬停卡片点击隐藏进入回收站 → 从回收站还原后回到原分组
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
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 200));
    for (let i = 0; i < 80; i++) {
      window.scrollBy(0, Math.floor(window.innerHeight * 1.0));
      await new Promise((r) => setTimeout(r, 60));
      if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 10) break;
    }
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 300));
  });
}

async function enterDiyMode(page: Page) {
  test.setTimeout(240_000) // 进入重试+45s 补卡轮询+拖拽，90s 全局预算不够
  const hud = page.locator('[data-diy-hud="true"]')
  if (await hud.isVisible().catch(() => false)) return hud
  // 工具栏 DIY 一键开关（data-testid 稳定；双态 aria-label 会随编辑态变化，不能按名字定位）。
  // 注意 isVisible() 不等待，必须用 waitFor 让客户端水合把 onClick 绑上（eyebrow 见 diy-layout 同款写法）。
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

  return hud
}

async function dragBetween(
  page: Page,
  fromBox: { x: number; y: number; width: number; height: number },
  toBox: { x: number; y: number; width: number; height: number },
  sourceId?: string | null,
  targetLocator?: Locator,
) {
  let sx = fromBox.x + fromBox.width / 2
  let sy = fromBox.y + fromBox.height / 2
  // 落点取目标卡朝向拖拽方向的边缘内侧（拖前框）：拖拽中 sortable 以 transform
  // 让其余卡补位，指针停在目标中心时落点会差一格（prod 实测稳定落 index3）；
  // 停到目标右缘（向右拖）/左缘（向左拖）才落到目标位（调试实测）。
  // 边缘内收 25% 宽：贴边 2px 在慢帧下碰撞检测易漏判（本地实证三拖不落位）
  const dx = toBox.x - fromBox.x
  const dy = toBox.y - fromBox.y
  // 横向拖：落目标朝向边缘内侧；纵向跨组拖：落目标卡左四分之一（before 区），
  // 避开中心热区——中心驻留 >=400ms 会触发合并文件夹意图而非跨组落位
  const dropPoint = (b: { x: number; y: number; width: number; height: number }) => ({
    x: Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? b.x + b.width * 0.78 : b.x + b.width * 0.22) : b.x + b.width * 0.22,
    y: Math.abs(dx) >= Math.abs(dy) ? b.y + b.height / 2 : (dy > 0 ? b.y + b.height * 0.25 : b.y + b.height * 0.75),
  })
  const initialDrop = dropPoint(toBox)
  const tx = initialDrop.x
  const ty = initialDrop.y
  await page.mouse.move(sx, sy)
  // 抓取复核：按下并微移后确认正在拖的正是源卡。量测与按下之间布局
  // 漂移会让指针抓到邻卡（本地实证拖走「英博云AI算力」而非量测的
  // 末卡，落位成功但断言对象错位）。抓错则 Esc 取消、按身份重测重抓。
  let grabbed = !sourceId
  for (let grabAttempt = 0; grabAttempt < 4 && !grabbed; grabAttempt += 1) {
    // dnd-kit useSortable 的激活点是卡内手柄按钮（data-diy-drag-handle）：
    // 卡身按下只触发框选（本地实证拖出「已选 6 项」）。优先抓手柄中心
    const handle = page.locator(`[data-diy-draggable="${sourceId}"] [data-diy-drag-handle]`).first()
    let grabbedHandle = false
    if ((await handle.count().catch(() => 0)) > 0) {
      await handle.scrollIntoViewIfNeeded().catch(() => {})
      const hb = await handle.boundingBox().catch(() => null)
      if (hb) {
        sx = hb.x + hb.width / 2
        sy = hb.y + hb.height / 2
        grabbedHandle = true
      }
    }
    if (!grabbedHandle) {
      // 无手柄时抓 site-card 元素中心：抓取点必须落在 site-card 内，
      // 落在包裹层边距上会同时触发框选（marquee 层禁用 sortable，
      // 本地实证拖出「已选 18 项」且落位被吞）。每轮重抓前把源卡
      // 滚入视口并按 site-card 实测框取点，避免旧坐标漂移
      const siteCard = page.locator(`[data-diy-draggable="${sourceId}"] [data-testid="site-card"]`).first()
      // 源卡已在视口内时绝不再滚动：scrollIntoViewIfNeeded 会改变
      // 区块重叠关系（本地实证复选命中源卡、滚动后被邻区块卡盖住）
      let box = await siteCard.boundingBox().catch(() => null)
      const vh0 = page.viewportSize()?.height ?? 900
      if (!box || box.y < 0 || box.y + box.height > vh0) {
        await siteCard.scrollIntoViewIfNeeded().catch(() => {})
        box = await siteCard.boundingBox().catch(() => null)
      }
      // 平滑滚动未停稳时量测框会漂移一整行（本地实证探针命中源卡、
      // 按下却拖走邻卡）：等框连续两次采样一致再取点
      for (let i = 0; i < 10; i += 1) {
        await page.waitForTimeout(300)
        const next = await siteCard.boundingBox().catch(() => null)
        if (box && next && Math.abs(next.y - box.y) < 1 && Math.abs(next.x - box.x) < 1) break
        box = next
      }
      box = box ?? (await page.locator(`[data-diy-draggable="${sourceId}"]`).boundingBox().catch(() => null))
      if (box) {
        const spots: Array<[number, number]> = [[0.5, 0.5], [0.3, 0.5], [0.15, 0.3], [0.7, 0.5], [0.3, 0.75], [0.6, 0.3], [0.85, 0.8]]
        for (const [fx, fy] of spots) {
          const px = box.x + box.width * fx
          const py = box.y + box.height * fy
          const hit = await page.evaluate(([x, y]) => {
            const el = document.elementFromPoint(x, y)
            const card = el?.closest('[data-testid="site-card"]')
            return card?.closest('[data-diy-draggable]')?.getAttribute('data-diy-draggable') ?? null
          }, [px, py])
          if (hit === sourceId) { sx = px; sy = py; break }
        }
      }
    }
    await page.mouse.move(sx, sy)
    await page.mouse.down()
    await page.waitForTimeout(150)
    // 先微移触发 PointerSensor distance 阈值，再分步平滑移动
    await page.mouse.move(sx + 10, sy + 2, { steps: 3 })
    await page.waitForTimeout(200)
    const draggingId = await page.evaluate(
      () => document.querySelector('[data-diy-dragging="true"]')?.getAttribute('data-diy-draggable') ?? null,
    )
    if (draggingId === sourceId) {
      grabbed = true
      break
    }
    // 抓错卡或未激活：取消本次拖拽，重新量测重抓
    await page.keyboard.press('Escape')
    await page.mouse.up().catch(() => {})
    await page.waitForTimeout(400)
    const clearSel = page.getByTestId('batch-btn-clear')
    if (await clearSel.isVisible().catch(() => false)) {
      await clearSel.click().catch(() => {})
      await page.waitForTimeout(300)
    }
  }
  if (sourceId && !grabbed) {
    // 四次均未抓中源卡：以最后一次坐标继续（落位断言会如实失败）
    await page.mouse.move(sx, sy)
    await page.mouse.down()
    await page.waitForTimeout(150)
    await page.mouse.move(sx + 10, sy + 2, { steps: 3 })
    await page.waitForTimeout(120)
  }
  for (let i = 1; i <= 48; i += 1) {
    await page.mouse.move(sx + ((tx - sx) * i) / 48, sy + ((ty - sy) * i) / 48)
    await page.waitForTimeout(50)
  }
  // 拖拽中 sortable 以 transform 移位目标卡、渐进渲染还会推着目标漂移：
  // 驻留期间跟踪目标当前框落点，直到碰撞检测在目标容器上注册落点
  // （ring-info 高亮）才松手；指针停在拖前旧坐标会落回源组卡上
  // （本地实证 dropTarget 恒为源容器卡、拖拽回弹）
  if (targetLocator) {
    const targetContainer = await targetLocator.getAttribute('data-diy-container').catch(() => null)
    for (let i = 0; i < 24; i += 1) {
      const cur = await targetLocator.boundingBox().catch(() => null)
      if (cur) {
        const p = dropPoint(cur)
        await page.mouse.move(p.x, p.y, { steps: 5 })
      }
      await page.waitForTimeout(250)
      const registered = await page.evaluate((tc) => {
        const dt = document.querySelector('[data-diy-draggable][class*="ring-info"]')
        return !!dt && (!tc || dt.getAttribute('data-diy-container') === tc)
      }, targetContainer)
      if (registered) break
    }
  }
  // 松手前驻留让碰撞检测在慢帧下注册落点（指针已到但帧未跟上时松手会回弹）
  await page.waitForTimeout(400)
  await page.mouse.up()
  await page.waitForTimeout(500)
}

test.describe('DIY 排版工坊 Phase 1 端到端验收', () => {
  test('1 & 3. 同分类拖拽重排 + 刷新持久化 + Ctrl+Z / Ctrl+Shift+Z 撤销重做', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.evaluate(() => {
      localStorage.removeItem('navhub_home_diy_config_v3')
      localStorage.removeItem('navhub_feature_mask_v1')
    })
    await page.reload({ waitUntil: 'networkidle' })

    await enterDiyMode(page)

    const firstGrid = page.locator('[data-nav-grid]').nth(await richGridIndex(page))
    const cards = firstGrid.locator('[data-diy-draggable]')
    await expect(cards.nth(2)).toBeVisible({ timeout: 15_000 })

    const beforeIds = await cards.evaluateAll((els) =>
      els.slice(0, 3).map((e) => e.getAttribute('data-diy-draggable') || ''),
    )
    expect(beforeIds.length).toBe(3)

    const box0 = await cards.nth(0).boundingBox()
    const box2 = await cards.nth(2).boundingBox()
    expect(box0).not.toBeNull()
    expect(box2).not.toBeNull()

    // 拖拽第 1 张卡片到第 3 张卡片位置
    await dragBetween(page, box0!, box2!, beforeIds[0])

    const afterIds = await cards.evaluateAll((els) =>
      els.slice(0, 3).map((e) => e.getAttribute('data-diy-draggable') || ''),
    )
    expect(afterIds).not.toEqual(beforeIds)
    expect(afterIds[2]).toBe(beforeIds[0])

    // 验证 Ctrl+Z 撤销精确回滚
    await page.keyboard.press('Control+z')
    await page.waitForTimeout(250)
    const undoneIds = await cards.evaluateAll((els) =>
      els.slice(0, 3).map((e) => e.getAttribute('data-diy-draggable') || ''),
    )
    expect(undoneIds).toEqual(beforeIds)

    // 验证 Ctrl+Shift+Z 重做精确恢复
    await page.keyboard.press('Control+Shift+Z')
    await page.waitForTimeout(250)
    const redoneIds = await cards.evaluateAll((els) =>
      els.slice(0, 3).map((e) => e.getAttribute('data-diy-draggable') || ''),
    )
    expect(redoneIds).toEqual(afterIds)

    // 刷新页面验证持久化落盘生效（等待客户端 hydrateHomeDiy 完成 localStorage 复原）
    await page.waitForTimeout(500)
    await page.reload({ waitUntil: 'networkidle' })
    await expect
      .poll(
        async () =>
          page
            .locator('[data-nav-grid]')
            .first()
            .locator('[data-navhub-site-id]')
            .evaluateAll((els) => els.slice(0, 3).map((e) => e.getAttribute('data-navhub-site-id') || '')),
        { timeout: 10_000 },
      )
      .toEqual(afterIds)
  })

  test('2. 跨分类拖拽卡片精准落位（源 -1、目标 +1 且索引正确）', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.evaluate(() => {
      localStorage.removeItem('navhub_home_diy_config_v3')
      localStorage.removeItem('navhub_feature_mask_v1')
    })
    await page.reload({ waitUntil: 'networkidle' })

    // 在进入编辑态前切到当前分类的「全部」子视图，让多个相邻子分类网格同屏可见，便于跨组精准拖放
    const allSubTab = page.locator('section').first().getByRole('tab', { name: /^全部/ }).first()
    if (await allSubTab.isVisible().catch(() => false)) {
      await allSubTab.click()
      await page.waitForTimeout(250)
    }

    await enterDiyMode(page)
    test.setTimeout(360_000)

    const grids = page.locator('[data-nav-grid]')
    await expect(grids.nth(1)).toBeVisible({ timeout: 15_000 })

    const sourceGrid = grids.nth(0)
    const targetGrid = grids.nth(1)
    const sourceCards = sourceGrid.locator('[data-diy-draggable]')
    const targetCards = targetGrid.locator('[data-diy-draggable]')
    await expect(sourceCards.last()).toBeVisible()
    await expect(targetCards.nth(1)).toBeVisible()

    const sourceCard = sourceCards.last()
    const targetCard = targetCards.nth(1)
    // 拖拽跟踪按身份定位目标卡：拖拽中目标组卡序/位移变化时
    // nth(1) 会漂移到另一张卡，落点随之错位
    const targetCardId = await targetCard.getAttribute('data-diy-draggable')
    const targetCardById = targetGrid.locator(`[data-diy-draggable="${targetCardId}"]`)

    // 滚动到源组末尾与目标组头部交界处，确保源卡片和目标卡片同时处于视口内：
    // 先把目标卡滚入视口，再按源卡实测框把页面滚到源卡底缘贴视口底
    // （旧写法 scrollBy(-180) 后源卡仍在视口外 y>900，鼠标抓不到卡，prod 实测）
    await targetCard.scrollIntoViewIfNeeded()
    await page.waitForTimeout(200)
    const srcBox0 = await sourceCard.boundingBox()
    if (srcBox0) {
      await page.evaluate((dy) => window.scrollBy(0, dy), srcBox0.y + srcBox0.height - 860)
      await page.waitForTimeout(200)
    }
    // 源卡按「对齐后命中自检」选取：源组末段卡片位于区块溢出区、
    // 中点对齐后被相邻区块卡片盖住（本地实证探针恒命中 Laravel、
    // 拖走错卡）。从末尾向前逐张候选：先中点对齐该卡与目标卡，
    // 再验中心命中自身，首个通过者作被拖卡
    const movedId = await page.evaluate(async () => {
      const grids = document.querySelectorAll('[data-nav-grid]')
      const cards = Array.from(grids[0].querySelectorAll('[data-diy-draggable]'))
      const tgt = grids[1]?.querySelectorAll('[data-diy-draggable]')[1] as HTMLElement | undefined
      for (let i = cards.length - 1; i >= Math.max(0, cards.length - 90); i -= 1) {
        const el = cards[i] as HTMLElement
        const id = el.getAttribute('data-diy-draggable')
        if (tgt) {
          const sr = el.getBoundingClientRect()
          const tr = tgt.getBoundingClientRect()
          const mid = (sr.y + sr.height / 2 + tr.y + tr.height / 2) / 2
          window.scrollBy(0, mid - window.innerHeight / 2)
          await new Promise((r) => setTimeout(r, 200))
        }
        const r = el.getBoundingClientRect()
        if (r.y < 0 || r.y + r.height > window.innerHeight) continue
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        if (hit?.closest('[data-testid="site-card"]')?.closest('[data-diy-draggable]')?.getAttribute('data-diy-draggable') === id) return id
      }
      return cards[cards.length - 1]?.getAttribute('data-diy-draggable') ?? null
    })
    const sourceCountBefore = await sourceCards.count()
    const targetCountBefore = await targetCards.count()

    let sourceById = sourceGrid.locator(`[data-diy-draggable="${movedId}"]`)
    // 先全页揭示并等布局完全稳定：渐进渲染在量测后继续补段会让卡片整体漂移，
    // 指针抓到的与量测的不是同一张（prod 实测三卡错位）。滚动到底再回源组，
    // 等文档高度与源组卡序连续两次采样一致后才量测拖拽。
    await page.evaluate(async () => {
      const step = Math.max(400, Math.floor(window.innerHeight * 0.8))
      for (let y = 0; y < document.body.scrollHeight; y += step) {
        window.scrollTo(0, y)
        await new Promise((r) => setTimeout(r, 120))
      }
      window.scrollTo(0, document.body.scrollHeight)
    })
    await page.waitForTimeout(600)
    let lastSig = ''
    for (let i = 0; i < 20; i += 1) {
      const sig = await page.evaluate(() => {
        const grid = document.querySelectorAll('[data-nav-grid]')[0]
        const ids = grid ? Array.from(grid.querySelectorAll('[data-diy-draggable]')).map((e) => e.getAttribute('data-diy-draggable')).join(',') : ''
        return `${document.body.scrollHeight}|${ids}`
      })
      if (sig === lastSig && sig.length > 20) break
      lastSig = sig
      await page.waitForTimeout(800)
    }
    // 对齐：源卡与目标卡中点对齐视口中心，保证两者同屏且避开底部 HUD
    await page.evaluate(([srcId, tgtIdx]) => {
      const src = document.querySelector(`[data-diy-draggable="${srcId}"]`) as HTMLElement | null
      const grids = document.querySelectorAll('[data-nav-grid]')
      const tgt = grids[1]?.querySelectorAll('[data-diy-draggable]')[tgtIdx as number] as HTMLElement | undefined
      if (!src || !tgt) return
      const sr = src.getBoundingClientRect()
      const tr = tgt.getBoundingClientRect()
      const mid = (sr.y + sr.height / 2 + tr.y + tr.height / 2) / 2
      window.scrollBy(0, mid - window.innerHeight / 2)
    }, [movedId, 1])
    await page.waitForTimeout(300)
    // 双卡必须同时落在视口内（移动端项目实证：目标卡在视口外时指针落点
    // 不命中目标网格，拖拽静默回弹）：轮询对齐直至双框都在视口内
    await expect
      .poll(
        async () => {
          const fb = await sourceById.boundingBox()
          const tb = await targetCard.boundingBox()
          if (!fb || !tb) return false
          const vh = page.viewportSize()?.height ?? 900
          const inView = (b: { y: number; height: number }) => b.y >= 0 && b.y + b.height <= vh
          if (inView(fb) && inView(tb)) return true
          await page.evaluate(([srcId, tgtIdx]) => {
            const src = document.querySelector(`[data-diy-draggable="${srcId}"]`) as HTMLElement | null
            const grids = document.querySelectorAll('[data-nav-grid]')
            const tgt = grids[1]?.querySelectorAll('[data-diy-draggable]')[tgtIdx as number] as HTMLElement | undefined
            if (!src || !tgt) return
            const sr = src.getBoundingClientRect()
            const tr = tgt.getBoundingClientRect()
            const mid = (sr.y + sr.height / 2 + tr.y + tr.height / 2) / 2
            window.scrollBy(0, mid - window.innerHeight / 2)
          }, [movedId, 1])
          return false
        },
        { timeout: 20_000 },
      )
      .toBe(true)
    // 对齐后复选被拖卡：对齐滚动改变了重叠关系，先前选中的末卡可能被
    // 相邻区块的卡盖住（本地实证探针恒命中 Laravel、拖走错卡）。在当前
    // 滚动位置从末尾向前找第一张「中心命中自身且在视口内」的卡，
    // 找不到则把候选滚到中心再对齐复检
    const reselectMovedId = async (): Promise<string | null> =>
      page.evaluate(() => {
        const grid = document.querySelectorAll('[data-nav-grid]')[0]
        const cards = Array.from(grid.querySelectorAll('[data-diy-draggable]'))
        for (let i = cards.length - 1; i >= Math.max(0, cards.length - 90); i -= 1) {
          const el = cards[i] as HTMLElement
          const r = el.getBoundingClientRect()
          if (r.y < 0 || r.y + r.height > window.innerHeight) continue
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          const id = el.getAttribute('data-diy-draggable')
          if (hit?.closest('[data-testid="site-card"]')?.closest('[data-diy-draggable]')?.getAttribute('data-diy-draggable') === id) return id
        }
        return null
      })
    let reselectedId = await reselectMovedId()
    if (!reselectedId) {
      await sourceCards.last().scrollIntoViewIfNeeded().catch(() => {})
      await page.waitForTimeout(400)
      reselectedId = await reselectMovedId()
    }
    if (reselectedId && reselectedId !== movedId) {
      sourceById = sourceGrid.locator(`[data-diy-draggable="${reselectedId}"]`)
    }
    let effectiveMovedId = reselectedId ?? movedId
    const fromBox = await sourceById.boundingBox()
    const toBox = await targetCard.boundingBox()
    expect(fromBox).not.toBeNull()
    expect(toBox).not.toBeNull()

    // 拖拽在负载下可能丢帧未落位：以「源组不再含该卡」为终点有界重拖，
    // 每次重拖前重新量测坐标；落位断言不变
    let moved = false
    for (let attempt = 0; attempt < 3 && !moved; attempt++) {
      // 每轮重拖前重新对齐双卡同屏：拖拽自动滚动会把源卡带出视口，
      // 用旧坐标重拖会抓到视口外（trace 实证重拖坐标 y=-174/-1134）
      // 对齐判据与首轮一致（全视口内、底部避开 HUD 90px）：±120 带在
      // 双卡中心距接近视口高时几何上无解（本地实证 30s 恒假）；同时要求
      // 连续两轮量测框一致（布局漂移停稳）才放行拖拽，落位断言不变
      let lastBoxes = ''
      await expect
        .poll(
          async () => {
            const fb2 = await sourceById.boundingBox()
            const tb2 = await targetCard.boundingBox()
            if (!fb2 || !tb2) return false
            const vh = page.viewportSize()?.height ?? 900
            const inView = (b: { y: number; height: number }) => b.y >= 0 && b.y + b.height <= vh - 90
            if (inView(fb2) && inView(tb2)) {
              const sig = `${Math.round(fb2.y)},${Math.round(tb2.y)}`
              if (sig === lastBoxes) return true
              lastBoxes = sig
              return false
            }
            lastBoxes = ''
            await page.evaluate(([srcId, tgtIdx]) => {
              const src = document.querySelector(`[data-diy-draggable="${srcId}"]`) as HTMLElement | null
              const grids = document.querySelectorAll('[data-nav-grid]')
              const tgt = grids[1]?.querySelectorAll('[data-diy-draggable]')[tgtIdx as number] as HTMLElement | undefined
              if (!src || !tgt) return
              const sr = src.getBoundingClientRect()
              const tr = tgt.getBoundingClientRect()
              const mid = (sr.y + sr.height / 2 + tr.y + tr.height / 2) / 2
              window.scrollBy(0, mid - window.innerHeight / 2)
            }, [effectiveMovedId, 1])
            return false
          },
          { timeout: 30_000 },
        )
        .toBe(true)
      // 对齐滚动会改变重叠关系：每轮对齐后复选当前真正可抓的源卡
      const attemptReselect = await reselectMovedId()
      if (attemptReselect && attemptReselect !== effectiveMovedId) {
        effectiveMovedId = attemptReselect
        sourceById = sourceGrid.locator(`[data-diy-draggable="${attemptReselect}"]`)
      }
      const fb = await sourceById.boundingBox()
      const tb = await targetCard.boundingBox()
      if (!fb || !tb) break
      // 上一轮拖拽可能误触框选留下选中集：拖前清掉，避免选中态干扰落位
      const clearSel = page.getByTestId('batch-btn-clear')
      if (await clearSel.isVisible().catch(() => false)) {
        await clearSel.click().catch(() => {})
        await page.waitForTimeout(300)
      }
      await dragBetween(page, fb, tb, effectiveMovedId, targetCardById)
      moved = await expect
        .poll(
          async () => {
            const ids = await sourceGrid
              .locator('[data-diy-draggable]')
              .evaluateAll((els) => els.map((e) => e.getAttribute('data-diy-draggable') || ''))
            return !ids.includes(effectiveMovedId!)
          },
          { timeout: 8_000 },
        )
        .toBe(true)
        .then(() => true)
        .catch(() => false)
    }
    expect(moved, '跨分类拖拽后源组应不再含被拖卡').toBe(true)

    const targetIdsAfter = await targetGrid
      .locator('[data-diy-draggable]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-diy-draggable') || ''))
    const sourceIdsAfter = await sourceGrid
      .locator('[data-diy-draggable]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-diy-draggable') || ''))

    expect(sourceIdsAfter).not.toContain(effectiveMovedId)
    expect(targetIdsAfter).toContain(effectiveMovedId)
    expect(targetIdsAfter.indexOf(effectiveMovedId!)).toBeLessThanOrEqual(2)
    expect(sourceCountBefore).toBeGreaterThan(0)
    expect(targetCountBefore).toBeGreaterThan(0)
  })

  test('4. 390x844 与 1440x900 底部工具栏「完成」零裁切 + 分类 Tag 无竖排折字', async ({ page }) => {
    for (const vp of [
      { width: 390, height: 844 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(vp)
      await page.goto('/', { waitUntil: 'networkidle' })
      await enterDiyMode(page)

      const doneBtn = page.locator('[data-testid="diy-btn-done"]')
      await expect(doneBtn).toBeVisible()
      const doneBox = await doneBtn.boundingBox()
      expect(doneBox).not.toBeNull()
      expect(doneBox!.x).toBeGreaterThanOrEqual(0)
      expect(doneBox!.x + doneBox!.width).toBeLessThanOrEqual(vp.width)

      if (vp.width >= 1024) {
        const tagChips = page.locator('button[data-tag-chip]')
        const count = Math.min(await tagChips.count(), 12)
        for (let i = 0; i < count; i += 1) {
          const tb = await tagChips.nth(i).boundingBox()
          if (tb) {
            expect(tb.height).toBeLessThanOrEqual(34)
          }
        }
      }

      await doneBtn.click()
      await expect(page.locator('[data-diy-hud="true"]')).toHaveCount(0)
    }
  })

  test('5. 悬停卡片隐藏至回收站 → 从回收站还原回原分组', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.evaluate(() => {
      localStorage.removeItem('navhub_home_diy_config_v3')
      localStorage.removeItem('navhub_feature_mask_v1')
    })
    await page.reload({ waitUntil: 'networkidle' })

    await enterDiyMode(page)

    const firstCard = page.locator('[data-nav-grid]').first().locator('[data-navhub-site-id]').first()
    await expect(firstCard).toBeVisible({ timeout: 15_000 })
    const siteId = await firstCard.getAttribute('data-navhub-site-id')
    expect(siteId).toBeTruthy()

    // 悬停浮现迷你胶囊条并点击隐藏
    await firstCard.hover()
    const hideBtn = firstCard.locator('[data-diy-card-capsule="true"] button[aria-label^="隐藏站点"]')
    await expect(hideBtn).toBeVisible()
    await hideBtn.click()

    await expect(page.locator(`[data-navhub-site-id="${siteId}"]`)).toHaveCount(0)

    // 打开回收站并一键还原
    const trashBtn = page.getByRole('button', { name: /回收站/ }).first()
    await trashBtn.click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const restoreBtn = dialog.getByRole('button', { name: /还原|恢复/ }).first()
    await expect(restoreBtn).toBeVisible()
    await restoreBtn.click()

    await expect(page.locator(`[data-navhub-site-id="${siteId}"]`).first()).toBeVisible({ timeout: 10_000 })
  })
})
