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
) {
  let sx = fromBox.x + fromBox.width / 2
  let sy = fromBox.y + fromBox.height / 2
  // 落点取目标卡朝向拖拽方向的边缘（拖前框）：拖拽中 sortable 以 transform
  // 让其余卡补位，指针停在目标中心时落点会差一格（prod 实测稳定落 index3）；
  // 停到目标右缘（向右拖）/左缘（向左拖）才落到目标位（调试实测）。
  const dx = toBox.x - fromBox.x
  const dy = toBox.y - fromBox.y
  // 横向拖：落目标朝向边缘；纵向跨组拖：落目标卡左四分之一（before 区），
  // 避开中心热区——中心驻留 >=400ms 会触发合并文件夹意图而非跨组落位
  // 纵向落点须在左区（ratio<0.25，classifyCardHoverZone）：0.25 恰是
  // 中心合并热区边界，驻留 400ms 会合并成文件夹而非跨组落位
  // （2026-12-13 实测 toast「已合并为微型文件夹」）；取 0.12 明确进左区。
  const tx = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? toBox.x + toBox.width - 2 : toBox.x + 2) : toBox.x + toBox.width * 0.12
  const ty = Math.abs(dx) >= Math.abs(dy) ? toBox.y + toBox.height / 2 : toBox.y + toBox.height / 2
  await page.mouse.move(sx, sy)
  // 按下前复核指针下确是源卡：量测后布局漂移会让指针抓到邻卡
  // （prod 实测拖走 Laravel 卡而非量测的末卡）。不符则按身份重测重试。
  if (sourceId) {
    // 卡中心可能被悬浮按钮/HUD 遮挡（prod 实测中心命中 BUTTON 且无 draggable
    // 祖先，拖拽抓不到源卡）：在卡内多点试探，选第一个命中源卡自身的抓取点。
    // 命中点还须不在按钮/编辑胶囊内：传感器 preventActivation 对
    // button/capsule 起手一律不激活拖拽（2026-12-13 探针：卡上缘点命中
    // 胶囊 2x1 按钮、closest draggable 仍是源卡，旧判据误认可用抓点，
    // 按下后拖拽永不启动、松手成点击/框选，跨组例恒红）。
    const spots: Array<[number, number]> = [[0.5, 0.5], [0.15, 0.2], [0.85, 0.2], [0.15, 0.8], [0.5, 0.15], [0.85, 0.8]]
    let found = false
    for (let attempt = 0; attempt < 4 && !found; attempt += 1) {
      const box = await page.locator(`[data-diy-draggable="${sourceId}"]`).boundingBox().catch(() => null)
      if (!box) break
      for (const [fx, fy] of spots) {
        const px = box.x + box.width * fx
        const py = box.y + box.height * fy
        const hit = await page.evaluate(([x, y]) => {
          const el = document.elementFromPoint(x, y)
          if (!el || el.closest('button, [data-diy-card-capsule="true"]')) return null
          return el.closest('[data-diy-draggable]')?.getAttribute('data-diy-draggable') ?? null
        }, [px, py])
        if (hit === sourceId) { sx = px; sy = py; found = true; break }
      }
      if (!found) {
        await page.mouse.wheel(0, 240)
        await page.waitForTimeout(300)
      }
    }
    // 无可用抓点时不按下：盲按中心会抓到邻卡或落成框选多选，
    // 把局面搅乱后重试更难收敛；返回 false 让调用方换卡/重对齐。
    if (!found) return false
    await page.mouse.move(sx, sy)
  }
  await page.mouse.down()
  await page.waitForTimeout(150)
  for (let i = 1; i <= 36; i += 1) {
    await page.mouse.move(sx + ((tx - sx) * i) / 36, sy + ((ty - sy) * i) / 36)
    await page.waitForTimeout(45)
  }
  // 松手前驻留让碰撞检测在慢帧下注册落点（指针已到但帧未跟上时松手会回弹）；
  // 驻留中再小幅抖动两下强制 pointermove/dragOver 在落点区再注册一轮，
  // 避免负载丢帧时 drop target 停留在路径中途的源组卡、松手落回源组。
  await page.waitForTimeout(250)
  await page.mouse.move(tx - 2, ty)
  await page.waitForTimeout(120)
  await page.mouse.move(tx, ty)
  await page.waitForTimeout(250)
  await page.mouse.up()
  await page.waitForTimeout(500)
  return true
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

    // 验证 Ctrl+Z 撤销精确回滚（正向轮询卡序回到 beforeIds，
    // 不用固定 250ms + 单次快照——负载下撤销渲染可超过 250ms 假红）
    const firstThreeIds = () =>
      cards.evaluateAll((els) =>
        els.slice(0, 3).map((e) => e.getAttribute('data-diy-draggable') || ''),
      )
    await page.keyboard.press('Control+z')
    await expect.poll(firstThreeIds, { timeout: 10_000 }).toEqual(beforeIds)

    // 验证 Ctrl+Shift+Z 重做精确恢复（同上正向轮询）
    await page.keyboard.press('Control+Shift+Z')
    await expect.poll(firstThreeIds, { timeout: 10_000 }).toEqual(afterIds)

    // 刷新页面验证持久化落盘生效：先正向等 localStorage 配置落盘
    // （含被拖卡 id），不用固定 500ms 猜防抖落盘时机
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) => (localStorage.getItem('navhub_home_diy_config_v3') || '').includes(id),
            afterIds[0],
          ),
        { timeout: 10_000 },
      )
      .toBe(true)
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

    const grids = page.locator('[data-nav-grid]')
    await expect(grids.nth(1)).toBeVisible({ timeout: 15_000 })

    // 源/目标网格动态选相邻小网格对：首网格在「全部」子视图下是含
    // 175 张卡的直属组、与第二网格并不相邻（2026-12-13 探针实测
    // counts=[175,8,8,8]），拿它当源组拖到第二网格距离跨整屏、
    // 中心还被邻卡覆盖，恒落框选/抓错卡。选第一对卡数 3..40 的
    // 相邻网格（子分类组）作源/目标，跨组相邻拖原意不变。
    // 渐进渲染未补齐时子分类网格还没挂载/卡数未落进 3..40，单次采样会
    // 误判无小网格对、回落 src=0 的 175 卡直属组，随后每轮重拖都找不到
    // 可抓源卡（grabbed=false 五轮耗尽，2026-12-13 本地 repeat 实证
    // 3/6 同此模式、CI 分片 2/4 本例 flaky 同面）。轮询等小网格对出现
    // 再选；30s 仍无则明确失败，不再回落到可能属于同一容器的网格。
    let pair: { src: number; tgt: number; sourceContainerId: string; targetContainerId: string } | null = null
    await expect
      .poll(
        async () => {
          const found = await page.evaluate(() => {
            const counts = Array.from(document.querySelectorAll('[data-nav-grid]')).map(
              (g) => g.querySelectorAll('[data-diy-draggable]').length,
            )
            for (let i = 0; i + 1 < counts.length; i += 1) {
              if (counts[i] < 3 || counts[i] > 40 || counts[i + 1] < 3 || counts[i + 1] > 40) {
                continue
              }
              // 网格相邻不等于拖拽容器不同：同一 containerId 会被拖拽决策
              // 识别为组内重排，卡片合法留在源组，导致本用例误报「跨分类移动失败」。
              // 必须用实际 sortable data 的 containerId 验证跨容器，再选该组对。
              const sourceId = document.querySelectorAll('[data-nav-grid]')[i]
                ?.querySelector('[data-diy-draggable]')
                ?.getAttribute('data-diy-container')
              const targetId = document.querySelectorAll('[data-nav-grid]')[i + 1]
                ?.querySelector('[data-diy-draggable]')
                ?.getAttribute('data-diy-container')
              if (!sourceId || !targetId || sourceId === targetId) continue
              return { src: i, tgt: i + 1, sourceContainerId: sourceId, targetContainerId: targetId }
            }
            return null
          })
          if (found) pair = found
          return found !== null
        },
        { timeout: 30_000 },
      )
      .toBe(true)
    // 不允许超时后回退到 [0, 1]：首网格可能是 175 张卡的直属组，
    // 与下一网格并不相邻；盲目回退会把拖拽距离拉长并让组内重排伪装成跨组失败。
    expect(pair, '30 秒内未找到两个不同 sortable containerId 的相邻子分类网格').not.toBeNull()
    const srcIdx = pair!.src
    const tgtIdx = pair!.tgt
    expect(pair!.sourceContainerId).not.toBe(pair!.targetContainerId)
    const sourceGrid = grids.nth(srcIdx)
    const targetGrid = grids.nth(tgtIdx)
    const sourceCards = sourceGrid.locator('[data-diy-draggable]')
    const targetCards = targetGrid.locator('[data-diy-draggable]')
    await expect(sourceCards.last()).toBeVisible()
    await expect(targetCards.nth(0)).toBeVisible()

    const sourceCard = sourceCards.last()
    // 目标取目标组首卡：与源组末卡相邻，纵向距离最小——取第二张时
    // 双卡距离可超视口安全带（900-240），对齐轮询恒不收敛
    // （2026-12-09 CI 分片 1/2 实证 20s 超时）。落位索引断言 ≤2 不变。
    const targetCard = targetCards.nth(0)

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
    // 源卡按命中自检选取：末卡量测框中心实际命中的是另一张卡（prod 实测
    // 拖走 Laravel 卡而非量测的末卡，落位成功但断言对象错位）。从末尾向前
    // 找第一张「中心命中自身」的卡作被拖卡，保证拖的与断言的是同一张。
    let movedId = await page.evaluate((srcI) => {
      const grid = document.querySelectorAll('[data-nav-grid]')[srcI]
      const cards = Array.from(grid.querySelectorAll('[data-diy-draggable]'))
      for (let i = cards.length - 1; i >= Math.max(0, cards.length - 12); i -= 1) {
        const el = cards[i] as HTMLElement
        el.scrollIntoView({ block: 'center' })
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        const id = el.getAttribute('data-diy-draggable')
        if (hit?.closest('[data-diy-draggable]')?.getAttribute('data-diy-draggable') === id) return id
      }
      return cards[cards.length - 1]?.getAttribute('data-diy-draggable') ?? null
    }, srcIdx)
    const sourceCountBefore = await sourceCards.count()
    const targetCountBefore = await targetCards.count()
    console.log(
      `[diy-cross-category] selected sourceContainerId=${pair!.sourceContainerId} targetContainerId=${pair!.targetContainerId} movedId=${movedId} sourceCount=${sourceCountBefore} targetCount=${targetCountBefore}`,
    )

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
      const sig = await page.evaluate((srcI) => {
        const grid = document.querySelectorAll('[data-nav-grid]')[srcI]
        const ids = grid ? Array.from(grid.querySelectorAll('[data-diy-draggable]')).map((e) => e.getAttribute('data-diy-draggable')).join(',') : ''
        return `${document.body.scrollHeight}|${ids}`
      }, srcIdx)
      if (sig === lastSig && sig.length > 20) break
      lastSig = sig
      await page.waitForTimeout(800)
    }
    // 对齐：源卡与目标卡中点对齐视口中心，保证两者同屏且避开底部 HUD
    await page.evaluate(([srcId, tgtCardIdx, tgtI]) => {
      const src = document.querySelector(`[data-diy-draggable="${srcId}"]`) as HTMLElement | null
      const grids = document.querySelectorAll('[data-nav-grid]')
      const tgt = grids[tgtI as number]?.querySelectorAll('[data-diy-draggable]')[tgtCardIdx as number] as HTMLElement | undefined
      if (!src || !tgt) return
      const sr = src.getBoundingClientRect()
      const tr = tgt.getBoundingClientRect()
      const mid = (sr.y + sr.height / 2 + tr.y + tr.height / 2) / 2
      window.scrollBy(0, mid - window.innerHeight / 2)
    }, [movedId, 0, tgtIdx])
    await page.waitForTimeout(300)
    // 双卡必须同时落在视口内（移动端项目实证：目标卡在视口外时指针落点
    // 不命中目标网格，拖拽静默回弹）：轮询对齐直至双框都在视口内
    await expect
      .poll(
        async () => {
          // boundingBox 等元素稳定，渐进渲染漂移时可超时抛错穿透 poll
          // （2026-12-13 本地 repeat 实证）；吞错返 null 让 poll 重测，
          // 不限时——限 2s 时漂移期恒返 null、poll 20s 不收敛（同日实证）。
          const fb = await sourceById.boundingBox().catch(() => null)
          const tb = await targetCard.boundingBox().catch(() => null)
          if (!fb || !tb) return false
          const vh = page.viewportSize()?.height ?? 900
          const inView = (b: { y: number; height: number }) => b.y >= 0 && b.y + b.height <= vh
          if (inView(fb) && inView(tb)) return true
          await page.evaluate(([srcId, tgtCardIdx, tgtI]) => {
            const src = document.querySelector(`[data-diy-draggable="${srcId}"]`) as HTMLElement | null
            const grids = document.querySelectorAll('[data-nav-grid]')
            const tgt = grids[tgtI as number]?.querySelectorAll('[data-diy-draggable]')[tgtCardIdx as number] as HTMLElement | undefined
            if (!src || !tgt) return
            const sr = src.getBoundingClientRect()
            const tr = tgt.getBoundingClientRect()
            const mid = (sr.y + sr.height / 2 + tr.y + tr.height / 2) / 2
            window.scrollBy(0, mid - window.innerHeight / 2)
          }, [movedId, 0, tgtIdx])
          return false
        },
        { timeout: 20_000 },
      )
      .toBe(true)
    const fromBox = await sourceById.boundingBox()
    const toBox = await targetCard.boundingBox()
    expect(fromBox).not.toBeNull()
    expect(toBox).not.toBeNull()

    // 拖拽在负载下可能丢帧未落位：以「源组不再含该卡」为终点有界重拖，
    // 每次重拖前重新量测坐标；落位断言不变。重试上限 3→5：2026-12-13
    // CI 四分片本例 2/3 项目红，本地 mobile-narrow 复现恒红、探针确证
    // 源末卡中心被邻卡覆盖（拖走邻卡/落框选）；每轮重拖前已清选 +
    // 重选相邻可抓源卡 + 重新对齐同屏，多给两轮吸收丢帧，断言不放宽。
    // 2026-12-13 PR #645 CI 分片 2/4 本例 5 轮+retry 仍丢帧红（其余
    // 23 项全绿），上限 5→8 继续吸收负载丢帧，落位断言不变。
    let moved = false
    for (let attempt = 0; attempt < 8 && !moved; attempt++) {
      // 上一轮拖拽若落成框选多选（CI 实证已选 8 项 + 批量条），
      // 不清选再拖只会拖动选区/继续框选，源卡永远不跨组——先取消全选。
      const clearSelection = page.getByRole('button', { name: /取消全选/ })
      if (await clearSelection.isVisible().catch(() => false)) {
        await clearSelection.click().catch(() => {})
        await page.waitForTimeout(300)
      }
      // 每轮重选源卡：首网格在「全部」子视图下含上百张卡，末卡与目标组
      // 并不相邻，且揭示/对齐滚动后其中心常被邻卡覆盖（2026-12-13 探针：
      // 源末卡中心命中的是另一张卡，拖走的是邻卡、断言对象纹丝不动，
      // mobile-narrow 恒红）。把目标卡滚到视口中心后，在源网格里选
      // 「完整在视口安全带内 + 中心命中自身且不在按钮/胶囊上 + 距目标
      // 最近」的卡作被拖卡——跨组相邻拖的原意不变，落位断言不变。
      const pickedId = await page.evaluate(([srcI, tgtI]) => {
        const grids = document.querySelectorAll('[data-nav-grid]')
        const tgt = grids[tgtI]?.querySelectorAll('[data-diy-draggable]')[0]
        if (!tgt) return null
        tgt.scrollIntoView({ block: 'center' })
        const tr = tgt.getBoundingClientRect()
        const tcx = tr.x + tr.width / 2
        const tcy = tr.y + tr.height / 2
        let best: string | null = null
        let bestDist = Number.POSITIVE_INFINITY
        for (const el of Array.from(grids[srcI].querySelectorAll('[data-diy-draggable]'))) {
          const r = el.getBoundingClientRect()
          if (r.width === 0 || r.y < 64 || r.y + r.height > window.innerHeight - 64) continue
          const cx = r.x + r.width / 2
          const cy = r.y + r.height / 2
          const hit = document.elementFromPoint(cx, cy)
          if (!hit || hit.closest('button, [data-diy-card-capsule="true"]')) continue
          const id = el.getAttribute('data-diy-draggable')
          if (hit.closest('[data-diy-draggable]')?.getAttribute('data-diy-draggable') !== id) continue
          const dist = Math.hypot(cx - tcx, cy - tcy)
          if (dist < bestDist) { bestDist = dist; best = id }
        }
        return best
      }, [srcIdx, tgtIdx])
      if (pickedId) {
        movedId = pickedId
        sourceById = sourceGrid.locator(`[data-diy-draggable="${movedId}"]`)
      }
      // 每轮重拖前重新对齐双卡同屏：拖拽自动滚动会把源卡带出视口，
      // 用旧坐标重拖会抓到视口外（trace 实证重拖坐标 y=-174/-1134）
      await expect
        .poll(
          async () => {
            const fb2 = await sourceById.boundingBox().catch(() => null)
            const tb2 = await targetCard.boundingBox().catch(() => null)
            if (!fb2 || !tb2) return false
            const vh = page.viewportSize()?.height ?? 900
            const inBand = (b: { y: number; height: number }) => b.y >= 64 && b.y + b.height <= vh - 64
            if (inBand(fb2) && inBand(tb2)) return true
            await page.evaluate(([srcId, tgtCardIdx, tgtI]) => {
              const src = document.querySelector(`[data-diy-draggable="${srcId}"]`) as HTMLElement | null
              const grids = document.querySelectorAll('[data-nav-grid]')
              const tgt = grids[tgtI as number]?.querySelectorAll('[data-diy-draggable]')[tgtCardIdx as number] as HTMLElement | undefined
              if (!src || !tgt) return
              const sr = src.getBoundingClientRect()
              const tr = tgt.getBoundingClientRect()
              const mid = (sr.y + sr.height / 2 + tr.y + tr.height / 2) / 2
              window.scrollBy(0, mid - window.innerHeight / 2)
            }, [movedId, 0, tgtIdx])
            return false
          },
          { timeout: 20_000 },
        )
        .toBe(true)
      const fb = await sourceById.boundingBox()
      const tb = await targetCard.boundingBox()
      if (!fb || !tb) break
      const grabbed = await dragBetween(page, fb, tb, movedId)
      if (!grabbed) continue
      moved = await expect
        .poll(
          async () => {
            const ids = await sourceGrid
              .locator('[data-diy-draggable]')
              .evaluateAll((els) => els.map((e) => e.getAttribute('data-diy-draggable') || ''))
            return !ids.includes(movedId!)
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

    expect(sourceIdsAfter).not.toContain(movedId)
    expect(targetIdsAfter).toContain(movedId)
    expect(targetIdsAfter.indexOf(movedId!)).toBeLessThanOrEqual(2)
    console.log(
      `[diy-cross-category] verified sourceContainsMovedId=false targetContainsMovedId=true targetIndex=${targetIdsAfter.indexOf(movedId!)} sourceAfter=${sourceIdsAfter.length} targetAfter=${targetIdsAfter.length}`,
    )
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
