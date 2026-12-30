import { test, expect, type Locator, type Page } from '@playwright/test'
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

type DragBox = { x: number; y: number; width: number; height: number }
type DragPoint = { x: number; y: number }

interface DragBetweenResult {
  grabbed: boolean
  reason: string
  sourcePoint: DragPoint | null
  targetPoint: DragPoint | null
  sourceBox: DragBox | null
  targetBox: DragBox | null
  targetHitId: string | null
  draggingId: string | null
  overlayText: string | null
  announcement: string | null
}

// 容器作用域定位：网格序号（nth）在渐进渲染揭示后会漂移，容器身份不会。
// 跨分类例全程按 data-diy-container 定位，不再用网格序号指代源/目标组。
function containerCards(page: Page, containerId: string): Locator {
  return page.locator(`[data-diy-container=${JSON.stringify(containerId)}][data-diy-draggable]`)
}

function containerCard(page: Page, containerId: string, cardId: string): Locator {
  return page.locator(
    `[data-diy-container=${JSON.stringify(containerId)}][data-diy-draggable=${JSON.stringify(cardId)}]`,
  )
}

interface ContainerSnapshot {
  sourceIds: string[]
  targetIds: string[]
  // 全量成员数（网格 data-reveal-total）：DOM 里只有预览窗口
  // （列数×2，1440 宽为 8 张），移走一张会有下一张补位进窗口、
  // 目标窗口末卡被挤出，窗口计数恒为 8，源 -1/目标 +1 必须按全量验。
  sourceTotal: number | null
  targetTotal: number | null
  toastTexts: string[]
  announcement: string | null
  overlayText: string | null
  draggingId: string | null
  selectionVisible: boolean
}

// 一次 evaluate 原子采样源/目标容器卡序 + toast/播报/overlay/框选状态，
// 供逐轮诊断与结果轮询共用，避免多次往返之间状态已变化、诊断对不上。
async function snapshotContainers(
  page: Page,
  sourceContainerId: string,
  targetContainerId: string,
): Promise<ContainerSnapshot> {
  return page.evaluate(
    ([srcContainer, tgtContainer]) => {
      const idsOf = (container: string) =>
        Array.from(
          document.querySelectorAll(
            `[data-diy-container="${CSS.escape(container)}"][data-diy-draggable]`,
          ),
        ).map((el) => el.getAttribute('data-diy-draggable') || '')
      const toastTexts = Array.from(
        document.querySelectorAll('[data-radix-toast-viewport] > *, [data-state="open"][role="status"]'),
      )
        .map((el) => (el.textContent || '').trim().slice(0, 160))
        .filter(Boolean)
        .slice(0, 5)
      const announcement =
        document
          .querySelector('div[role="status"][aria-live="polite"].sr-only')
          ?.textContent?.trim()
          .slice(0, 160) || null
      const overlayText =
        document
          .querySelector('[data-diy-drag-overlay="true"]')
          ?.textContent?.trim()
          .slice(0, 120) || null
      const draggingId =
        document
          .querySelector('[data-diy-dragging="true"]')
          ?.getAttribute('data-diy-draggable') ?? null
      const selectionVisible = Array.from(document.querySelectorAll('button')).some((b) =>
        (b.textContent || '').includes('取消全选'),
      )
      const totalOf = (container: string) => {
        const card = document.querySelector(
          `[data-diy-container="${CSS.escape(container)}"][data-diy-draggable]`,
        )
        const grid = card?.closest('[data-nav-grid]')
        const total = grid?.getAttribute('data-reveal-total')
        const parsed = total === null || total === undefined ? Number.NaN : Number(total)
        return Number.isFinite(parsed) ? parsed : null
      }
      return {
        sourceIds: idsOf(srcContainer),
        targetIds: idsOf(tgtContainer),
        sourceTotal: totalOf(srcContainer),
        targetTotal: totalOf(tgtContainer),
        toastTexts,
        announcement,
        overlayText,
        draggingId,
        selectionVisible,
      }
    },
    [sourceContainerId, targetContainerId] as const,
  )
}

// 全页揭示 + 布局稳定：渐进渲染在量测后继续补段会让卡片整体漂移、
// 网格序号与卡数都变。滚动到底触发揭示，等文档高度与可拖卡总数
// 连续两次采样一致后才选对/量测。
async function revealAllAndStabilize(page: Page) {
  await page.evaluate(async () => {
    const step = Math.max(400, Math.floor(window.innerHeight * 0.8))
    for (let y = 0; y < document.body.scrollHeight; y += step) {
      window.scrollTo({ top: y, behavior: 'instant' as ScrollBehavior })
      await new Promise((r) => setTimeout(r, 120))
    }
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' as ScrollBehavior })
  })
  await page.waitForTimeout(600)
  let lastSig = ''
  for (let i = 0; i < 20; i += 1) {
    const sig = await page.evaluate(
      () =>
        `${document.body.scrollHeight}|${document.querySelectorAll('[data-diy-draggable]').length}|${document.querySelectorAll('[data-nav-grid]').length}`,
    )
    if (sig === lastSig) break
    lastSig = sig
    await page.waitForTimeout(500)
  }
}

// 把源卡与目标卡中点对齐视口中心，轮询直至双框都落在视口安全带内
// （避开顶部栏与底部 HUD）。对齐失败返回 false 交调用方分类记录，
// 不在 helper 里抛错掩盖逐轮诊断。
async function alignPairInSafeBand(page: Page, sourceCard: Locator, targetCard: Locator): Promise<boolean> {
  return expect
    .poll(
      async () => {
        // boundingBox 等元素稳定，渐进渲染漂移时可超时抛错穿透 poll；
        // 吞错返 false 让 poll 重测（2026-12-13 本地 repeat 实证）。
        const fb = await sourceCard.boundingBox().catch(() => null)
        const tb = await targetCard.boundingBox().catch(() => null)
        if (!fb || !tb) {
          await targetCard.scrollIntoViewIfNeeded().catch(() => {})
          return false
        }
        const vh = page.viewportSize()?.height ?? 900
        const inBand = (b: DragBox) => b.y >= 64 && b.y + b.height <= vh - 64
        if (inBand(fb) && inBand(tb)) return true
        const mid = (fb.y + fb.height / 2 + tb.y + tb.height / 2) / 2
        await page.evaluate((dy) => window.scrollBy({ top: dy, behavior: 'instant' as ScrollBehavior }), mid - vh / 2)
        return false
      },
      { timeout: 10_000 },
    )
    .toBe(true)
    .then(() => true)
    .catch(() => false)
}

async function dragBetween(
  page: Page,
  from: Locator,
  to: Locator,
  sourceId?: string | null,
  targetId?: string | null,
): Promise<DragBetweenResult> {
  const fail = (
    reason: string,
    partial: Partial<DragBetweenResult> = {},
  ): DragBetweenResult => ({
    grabbed: false,
    reason,
    sourcePoint: null,
    targetPoint: null,
    sourceBox: null,
    targetBox: null,
    targetHitId: null,
    draggingId: null,
    overlayText: null,
    announcement: null,
    ...partial,
  })

  let sourceBox = await from.boundingBox().catch(() => null)
  const initialTargetBox = await to.boundingBox().catch(() => null)
  if (!sourceBox || !initialTargetBox) {
    return fail('box-null', { sourceBox, targetBox: initialTargetBox })
  }
  let sx = sourceBox.x + sourceBox.width / 2
  let sy = sourceBox.y + sourceBox.height / 2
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
      const box = await from.boundingBox().catch(() => null)
      if (!box) break
      sourceBox = box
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
        // 抓点全被遮挡时滚动换位再试；注意此滚动会让此前量测的目标
        // 坐标失效——目标框必须在抓点确定后、mouse.down 前重测（见下），
        // 旧写法冻结目标坐标再 wheel 240px，落点整体错位 240px 恒落空。
        await page.mouse.wheel(0, 240)
        await page.waitForTimeout(300)
      }
    }
    // 无可用抓点时不按下：盲按中心会抓到邻卡或落成框选多选，
    // 把局面搅乱后重试更难收敛；返回失败让调用方分类记录后重对齐。
    if (!found) return fail('source-point-miss', { sourceBox, targetBox: initialTargetBox })
  }

  // 抓点确定后重测源/目标框再算落点：抓点试探中的 wheel 滚动与
  // 渐进渲染漂移都可能已移动目标，冻结坐标是首拖落空的已批准根因①。
  sourceBox = (await from.boundingBox().catch(() => null)) ?? sourceBox
  const targetBox = await to.boundingBox().catch(() => null)
  if (!targetBox) return fail('target-box-null', { sourcePoint: { x: sx, y: sy }, sourceBox })

  // 落点取目标卡朝向拖拽方向的边缘（拖前框）：拖拽中 sortable 以 transform
  // 让其余卡补位，指针停在目标中心时落点会差一格（prod 实测稳定落 index3）；
  // 停到目标右缘（向右拖）/左缘（向左拖）才落到目标位（调试实测）。
  // 纵向跨组拖落目标卡左区（ratio<0.25，classifyCardHoverZone）：0.25 恰是
  // 中心合并热区边界，驻留 400ms 会合并成文件夹而非跨组落位
  // （2026-12-13 实测 toast「已合并为微型文件夹」）；取 0.12 明确进左区。
  const dx = targetBox.x - sourceBox.x
  const dy = targetBox.y - sourceBox.y
  const horizontal = Math.abs(dx) >= Math.abs(dy)
  const candidatePoints: DragPoint[] = horizontal
    ? dx > 0
      ? [
          { x: targetBox.x + targetBox.width - 2, y: targetBox.y + targetBox.height / 2 },
          { x: targetBox.x + targetBox.width - 6, y: targetBox.y + targetBox.height / 2 },
          { x: targetBox.x + targetBox.width * 0.92, y: targetBox.y + targetBox.height * 0.35 },
          { x: targetBox.x + targetBox.width * 0.85, y: targetBox.y + targetBox.height * 0.65 },
        ]
      : [
          { x: targetBox.x + 2, y: targetBox.y + targetBox.height / 2 },
          { x: targetBox.x + 6, y: targetBox.y + targetBox.height / 2 },
          { x: targetBox.x + targetBox.width * 0.08, y: targetBox.y + targetBox.height * 0.35 },
          { x: targetBox.x + targetBox.width * 0.15, y: targetBox.y + targetBox.height * 0.65 },
        ]
    : [0.12, 0.08, 0.18, 0.05, 0.22].map((fx) => ({
        x: targetBox.x + targetBox.width * fx,
        y: targetBox.y + targetBox.height / 2,
      }))

  // mouse.down 前用 elementFromPoint 复核落点确在目标卡上（同落位区内
  // 换点不改变落位语义）；全 miss 则不按下，返回分类原因让调用方
  // 重对齐后重试，而不是盲拖一轮再靠源组移除猜成败。
  const viewport = page.viewportSize() ?? { width: 1440, height: 900 }
  let targetPoint: DragPoint | null = null
  let targetHitId: string | null = null
  for (const point of candidatePoints) {
    if (point.x < 0 || point.y < 0 || point.x >= viewport.width || point.y >= viewport.height) {
      continue
    }
    const hit = await page.evaluate(([x, y]) => {
      const el = document.elementFromPoint(x, y)
      return el?.closest('[data-diy-draggable]')?.getAttribute('data-diy-draggable') ?? null
    }, [point.x, point.y])
    targetHitId = hit
    if (!targetId || hit === targetId) {
      targetPoint = point
      break
    }
  }
  if (!targetPoint) {
    return fail('target-point-miss', {
      sourcePoint: { x: sx, y: sy },
      targetPoint: candidatePoints[0] ?? null,
      sourceBox,
      targetBox,
      targetHitId,
    })
  }
  const tx = targetPoint.x
  const ty = targetPoint.y

  await page.mouse.move(sx, sy)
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
  // 松手前采样拖拽是否真启动（overlay/dragging 标记）与播报，
  // 供逐轮诊断区分「拖拽没启动」与「启动了但没落位」。
  const during = await page.evaluate(() => ({
    overlayText:
      document
        .querySelector('[data-diy-drag-overlay="true"]')
        ?.textContent?.trim()
        .slice(0, 120) || null,
    draggingId:
      document.querySelector('[data-diy-dragging="true"]')?.getAttribute('data-diy-draggable') ??
      null,
    announcement:
      document
        .querySelector('div[role="status"][aria-live="polite"].sr-only')
        ?.textContent?.trim()
        .slice(0, 160) || null,
  }))
  await page.mouse.up()
  await page.waitForTimeout(300)
  return {
    grabbed: true,
    reason: 'dropped',
    sourcePoint: { x: sx, y: sy },
    targetPoint,
    sourceBox,
    targetBox,
    targetHitId,
    draggingId: during.draggingId,
    overlayText: during.overlayText,
    announcement: during.announcement,
  }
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

    // 拖拽第 1 张卡片到第 3 张卡片位置：传定位器而非冻结坐标，
    // dragBetween 在 mouse.down 前重测目标框并复核落点命中目标卡。
    const drag = await dragBetween(
      page,
      firstGrid.locator(`[data-diy-draggable="${beforeIds[0]}"]`),
      firstGrid.locator(`[data-diy-draggable="${beforeIds[2]}"]`),
      beforeIds[0],
      beforeIds[2],
    )
    expect(drag.grabbed, `同分类拖拽未抓取/落点复核失败：${JSON.stringify(drag)}`).toBe(true)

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
    const clickAllSubTab = async () => {
      const allSubTab = page.locator('section').first().getByRole('tab', { name: /^全部/ }).first()
      if (await allSubTab.isVisible().catch(() => false)) {
        await allSubTab.click()
        await page.waitForTimeout(250)
      }
    }
    await clickAllSubTab()

    await enterDiyMode(page)

    // 先全页揭示并等布局稳定再选对：渐进渲染未补齐时子分类网格还没
    // 挂载/卡数未落进 3..40，单次采样会误判无小网格对（2026-12-13
    // 本地 repeat 实证 3/6 同此模式）；揭示后网格序号仍可能漂移，
    // 所以选对只认容器身份，之后全程容器作用域定位（根因②）。
    await revealAllAndStabilize(page)

    // 按容器身份选相邻小网格对：两网格各自卡片的 data-diy-container
    // 必须单一且互不相同、卡数 3..40、且该容器在全文档只出现在
    // 这一个网格（容器作用域定位才不会串组）。首网格在「全部」子视图
    // 下是含 175 张卡的直属组、与第二网格并不相邻（2026-12-13 探针
    // 实测 counts=[175,8,8,8]），卡数上限已排除它。无合格对时明确
    // 失败并带网格摘要，绝不回落 [0,1]——同容器拖拽会被合法判为
    // 组内重排、卡留在源组，伪装成跨组失败（吸收 draft #760 选对
    // 校验思路，并扩到容器唯一性与全程容器作用域）。
    interface GridPair {
      sourceContainerId: string
      targetContainerId: string
      sourceCount: number
      targetCount: number
    }
    let pair: GridPair | null = null
    let lastGridSummary: Array<{ index: number; count: number; containers: string[] }> = []
    await expect
      .poll(
        async () => {
          const found = await page.evaluate(() => {
            const grids = Array.from(document.querySelectorAll('[data-nav-grid]'))
            const summary = grids.map((grid, index) => {
              const cards = Array.from(grid.querySelectorAll('[data-diy-draggable]'))
              const containers = [
                ...new Set(cards.map((c) => c.getAttribute('data-diy-container') || '')),
              ]
              return { index, count: cards.length, containers }
            })
            for (let i = 0; i + 1 < summary.length; i += 1) {
              const src = summary[i]
              const tgt = summary[i + 1]
              if (src.count < 3 || src.count > 40 || tgt.count < 3 || tgt.count > 40) continue
              if (src.containers.length !== 1 || tgt.containers.length !== 1) continue
              const sourceContainerId = src.containers[0]
              const targetContainerId = tgt.containers[0]
              if (!sourceContainerId || !targetContainerId) continue
              if (sourceContainerId === targetContainerId) continue
              const totalOf = (container: string) =>
                document.querySelectorAll(
                  `[data-diy-container="${CSS.escape(container)}"][data-diy-draggable]`,
                ).length
              if (totalOf(sourceContainerId) !== src.count) continue
              if (totalOf(targetContainerId) !== tgt.count) continue
              return {
                pair: {
                  sourceContainerId,
                  targetContainerId,
                  sourceCount: src.count,
                  targetCount: tgt.count,
                },
                summary,
              }
            }
            return { pair: null, summary }
          })
          lastGridSummary = found.summary
          if (found.pair) pair = found.pair
          return found.pair !== null
        },
        { timeout: 30_000 },
      )
      .toBe(true)
      .catch(() => {})
    expect(
      pair,
      `30 秒内未找到两个不同 data-diy-container 的相邻小网格对（卡数 3..40、容器单一且全文档唯一），网格摘要=${JSON.stringify(lastGridSummary)}`,
    ).not.toBeNull()
    const { sourceContainerId, targetContainerId } = pair!
    expect(sourceContainerId).not.toBe(targetContainerId)

    const sourceCards = containerCards(page, sourceContainerId)
    const targetCards = containerCards(page, targetContainerId)
    const before = await snapshotContainers(page, sourceContainerId, targetContainerId)
    const sourceIdsBefore = before.sourceIds
    const targetIdsBefore = before.targetIds
    const sourceCountBefore = sourceIdsBefore.length
    const targetCountBefore = targetIdsBefore.length
    expect(sourceCountBefore).toBeGreaterThanOrEqual(3)
    expect(sourceCountBefore).toBeLessThanOrEqual(40)
    expect(targetCountBefore).toBeGreaterThanOrEqual(3)
    expect(targetCountBefore).toBeLessThanOrEqual(40)
    // 全量成员数（data-reveal-total）才是源 -1/目标 +1 的计数口径；
    // 窗口计数移卡后补位恒定（CI 实证 8→8），拿它断言必假红。
    const sourceTotalBefore = before.sourceTotal
    const targetTotalBefore = before.targetTotal
    expect(sourceTotalBefore, '源容器网格缺 data-reveal-total 全量计数').not.toBeNull()
    expect(targetTotalBefore, '目标容器网格缺 data-reveal-total 全量计数').not.toBeNull()
    expect(sourceTotalBefore!).toBeGreaterThanOrEqual(sourceCountBefore)
    expect(targetTotalBefore!).toBeGreaterThanOrEqual(targetCountBefore)

    // 目标卡固定为目标容器首卡：与源组相邻、纵向距离最小——取第二张时
    // 双卡距离可超视口安全带（900-240），对齐轮询恒不收敛
    // （2026-12-09 CI 分片 1/2 实证 20s 超时）。落位索引断言 ≤2 不变。
    const targetId = targetIdsBefore[0]
    expect(targetId).toBeTruthy()
    const targetCard = containerCard(page, targetContainerId, targetId)

    // 先把源容器末卡与目标首卡对齐同屏，再在源容器里选「完整在视口
    // 安全带内 + 中心命中自身且不在按钮/胶囊上 + 距目标最近」的卡作
    // 被拖卡并固定（根因③：旧写法逐轮换卡，逐轮失败被换卡掩盖、
    // 断言对象漂移）。选不到明确失败带候选诊断，不盲拖末卡。
    const alignedForPick = await alignPairInSafeBand(page, sourceCards.last(), targetCard)
    expect(alignedForPick, '选卡前源末卡与目标首卡未能对齐到视口安全带内').toBe(true)
    const pick = await page.evaluate(
      ([srcContainer, tgtContainer, tgtId]) => {
        const tgt = document.querySelector(
          `[data-diy-container="${CSS.escape(tgtContainer)}"][data-diy-draggable="${CSS.escape(tgtId)}"]`,
        )
        if (!tgt) return { movedId: null, inBand: 0, grabbable: 0 }
        const tr = tgt.getBoundingClientRect()
        const tcx = tr.x + tr.width / 2
        const tcy = tr.y + tr.height / 2
        let best: string | null = null
        let bestDist = Number.POSITIVE_INFINITY
        let inBand = 0
        let grabbable = 0
        for (const el of Array.from(
          document.querySelectorAll(
            `[data-diy-container="${CSS.escape(srcContainer)}"][data-diy-draggable]`,
          ),
        )) {
          const r = el.getBoundingClientRect()
          if (r.width === 0 || r.y < 64 || r.y + r.height > window.innerHeight - 64) continue
          inBand += 1
          const cx = r.x + r.width / 2
          const cy = r.y + r.height / 2
          const hit = document.elementFromPoint(cx, cy)
          if (!hit || hit.closest('button, [data-diy-card-capsule="true"]')) continue
          const id = el.getAttribute('data-diy-draggable')
          if (hit.closest('[data-diy-draggable]')?.getAttribute('data-diy-draggable') !== id) continue
          grabbable += 1
          const dist = Math.hypot(cx - tcx, cy - tcy)
          if (dist < bestDist) { bestDist = dist; best = id }
        }
        return { movedId: best, inBand, grabbable }
      },
      [sourceContainerId, targetContainerId, targetId] as const,
    )
    expect(
      pick.movedId,
      `源容器内无可抓被拖卡（安全带内 ${pick.inBand} 张、可抓 ${pick.grabbable} 张，sourceContainer=${sourceContainerId} targetContainer=${targetContainerId}）`,
    ).toBeTruthy()
    const movedId = pick.movedId!
    const sourceCard = containerCard(page, sourceContainerId, movedId)
    console.log(
      `[diy-cross-category] selected sourceContainer=${sourceContainerId} targetContainer=${targetContainerId} movedId=${movedId} targetId=${targetId} sourceCount=${sourceCountBefore}/${sourceTotalBefore} targetCount=${targetCountBefore}/${targetTotalBefore}`,
    )

    // 有界重拖上限 3（旧 8 轮逐轮换卡只看源组移除，失败原因全被
    // 掩盖）：每轮固定同一被拖卡与目标卡，记录完整诊断并分类，
    // 结果轮询事件驱动上限约 3s（落位提交是同步状态更新，3s 未
    // 注册即本轮失败，不再 8s 空等）。断言面不放宽。
    interface AttemptDiag {
      attempt: number
      movedId: string
      sourceContainerId: string
      targetContainerId: string
      classification: string
      grabbed: boolean | null
      dragReason: string | null
      sourcePoint: DragPoint | null
      targetPoint: DragPoint | null
      sourceBox: DragBox | null
      targetBox: DragBox | null
      targetHitId: string | null
      draggingId: string | null
      overlayText: string | null
      announcement: string | null
      toastTexts: string[]
      sourceContainsAfter: boolean | null
      targetContainsAfter: boolean | null
      targetIndexAfter: number | null
      sourceCountAfter: number | null
      targetCountAfter: number | null
      sourceTotalAfter: number | null
      targetTotalAfter: number | null
      selectionVisible: boolean | null
    }
    const diagnostics: AttemptDiag[] = []
    const recordDiag = (
      partial: Partial<AttemptDiag> & { attempt: number; classification: string },
    ) => {
      const diag: AttemptDiag = {
        movedId,
        sourceContainerId,
        targetContainerId,
        grabbed: null,
        dragReason: null,
        sourcePoint: null,
        targetPoint: null,
        sourceBox: null,
        targetBox: null,
        targetHitId: null,
        draggingId: null,
        overlayText: null,
        announcement: null,
        toastTexts: [],
        sourceContainsAfter: null,
        targetContainsAfter: null,
        targetIndexAfter: null,
        sourceCountAfter: null,
        targetCountAfter: null,
        sourceTotalAfter: null,
        targetTotalAfter: null,
        selectionVisible: null,
        ...partial,
      }
      diagnostics.push(diag)
      console.log(`[diy-cross-category] ${JSON.stringify(diag)}`)
      return diag
    }
    const snapFields = (snap: ContainerSnapshot) => ({
      draggingId: snap.draggingId,
      overlayText: snap.overlayText,
      announcement: snap.announcement,
      toastTexts: snap.toastTexts,
      sourceContainsAfter: snap.sourceIds.includes(movedId),
      targetContainsAfter: snap.targetIds.includes(movedId),
      targetIndexAfter: snap.targetIds.includes(movedId) ? snap.targetIds.indexOf(movedId) : null,
      sourceCountAfter: snap.sourceIds.length,
      targetCountAfter: snap.targetIds.length,
      sourceTotalAfter: snap.sourceTotal,
      targetTotalAfter: snap.targetTotal,
      selectionVisible: snap.selectionVisible,
    })
    let moved = false
    for (let attempt = 1; attempt <= 3 && !moved; attempt += 1) {
      // 上一轮拖拽若落成框选多选（CI 实证已选 8 项 + 批量条），
      // 不清选再拖只会拖动选区/继续框选，源卡永远不跨组——先取消全选。
      const clearSelection = page.getByRole('button', { name: /取消全选/ })
      if (await clearSelection.isVisible().catch(() => false)) {
        await clearSelection.click().catch(() => {})
        await page.waitForTimeout(300)
      }
      const pre = await snapshotContainers(page, sourceContainerId, targetContainerId)
      if (!pre.sourceIds.includes(movedId) && pre.targetIds.includes(movedId)) {
        // 上一轮 poll 超时后落位才注册：记为迟到落位，不再重拖已移动的卡。
        recordDiag({ attempt, classification: 'late-drop-registered', ...snapFields(pre) })
        moved = true
        break
      }
      if (!pre.sourceIds.includes(movedId)) {
        recordDiag({
          attempt,
          classification: 'card-missing-from-source-and-target',
          ...snapFields(pre),
        })
        break
      }

      const aligned = await alignPairInSafeBand(page, sourceCard, targetCard)
      if (!aligned) {
        const post = await snapshotContainers(page, sourceContainerId, targetContainerId)
        recordDiag({
          attempt,
          classification: 'align-timeout',
          grabbed: false,
          dragReason: 'align-timeout',
          sourceBox: await sourceCard.boundingBox().catch(() => null),
          targetBox: await targetCard.boundingBox().catch(() => null),
          ...snapFields(post),
        })
        continue
      }

      const drag = await dragBetween(page, sourceCard, targetCard, movedId, targetId)
      let post = await snapshotContainers(page, sourceContainerId, targetContainerId)
      if (drag.grabbed) {
        moved = await expect
          .poll(
            async () => {
              post = await snapshotContainers(page, sourceContainerId, targetContainerId)
              return !post.sourceIds.includes(movedId) && post.targetIds.includes(movedId)
            },
            { timeout: 3_000, intervals: [100, 200, 400, 800] },
          )
          .toBe(true)
          .then(() => true)
          .catch(() => false)
        // poll 成功时 post 即成功采样；失败时 post 为末次采样。
        // toast 在松手后才出现，补采一次让诊断带上最终 toast/播报。
        const settled = await snapshotContainers(page, sourceContainerId, targetContainerId)
        if (settled.toastTexts.length > 0 || settled.announcement) post = settled
        moved = !post.sourceIds.includes(movedId) && post.targetIds.includes(movedId)
      }

      const toastJoined = post.toastTexts.join(' | ')
      const classification = moved
        ? 'moved'
        : !drag.grabbed
          ? `grab-failed:${drag.reason}`
          : /合并为微型文件夹|移入文件夹/.test(toastJoined)
            ? 'folder-merge'
            : post.selectionVisible
              ? 'selection-marquee'
              : !post.sourceIds.includes(movedId) && !post.targetIds.includes(movedId)
                ? 'moved-to-other-container'
                : post.sourceIds.join(',') !== sourceIdsBefore.join(',')
                  ? 'same-container-reorder'
                  : !drag.draggingId && !drag.overlayText
                    ? 'drag-never-started'
                    : 'drop-not-registered'
      recordDiag({
        attempt,
        classification,
        grabbed: drag.grabbed,
        dragReason: drag.reason,
        sourcePoint: drag.sourcePoint,
        targetPoint: drag.targetPoint,
        sourceBox: drag.sourceBox,
        targetBox: drag.targetBox,
        targetHitId: drag.targetHitId,
        ...snapFields(post),
        draggingId: drag.draggingId,
        overlayText: drag.overlayText,
        announcement: post.announcement ?? drag.announcement,
      })
    }
    await test.info().attach('diy-cross-category-diagnostics', {
      body: JSON.stringify(diagnostics, null, 2),
      contentType: 'application/json',
    })
    expect(
      moved,
      `跨分类拖拽 3 轮后源组仍含被拖卡或目标组未含，逐轮诊断=${JSON.stringify(diagnostics)}`,
    ).toBe(true)

    const after = await snapshotContainers(page, sourceContainerId, targetContainerId)
    expect(after.sourceIds).not.toContain(movedId)
    expect(after.targetIds).toContain(movedId)
    expect(after.targetIds.indexOf(movedId)).toBeLessThanOrEqual(2)
    // 计数断言（根因④：旧例只断言 >0，源 -1/目标 +1 从未验过）。
    // 按全量成员数验：窗口计数移卡后补位/挤出恒为 8（CI 实证），
    // 全量 data-reveal-total 才随成员增减。
    expect(after.sourceTotal).toBe(sourceTotalBefore! - 1)
    expect(after.targetTotal).toBe(targetTotalBefore! + 1)
    expect(
      await containerCard(page, targetContainerId, movedId).getAttribute('data-diy-container'),
    ).toBe(targetContainerId)

    // 持久化断言：跨分类落位须把 siteCategoryOverrides[movedId] 写成
    // 目标容器并落盘（防抖 300ms，正向轮询不等固定时长猜时机）。
    await expect
      .poll(
        () =>
          page.evaluate((id) => {
            try {
              const config = JSON.parse(
                localStorage.getItem('navhub_home_diy_config_v3') || '{}',
              ) as { siteCategoryOverrides?: Record<string, string> }
              return config.siteCategoryOverrides?.[id] ?? null
            } catch {
              return null
            }
          }, movedId),
        { timeout: 5_000 },
      )
      .toBe(targetContainerId)

    // 刷新后位置断言：重进「全部」子视图 + DIY 模式、全页揭示后，
    // 被拖卡仍在目标容器（索引 ≤2）、不在源容器，计数仍为源 -1/目标 +1。
    await page.reload({ waitUntil: 'networkidle' })
    await clickAllSubTab()
    await enterDiyMode(page)
    await revealAllAndStabilize(page)
    let lastReloadState: {
      sourceContains: boolean
      targetContains: boolean
      targetIndex: number | null
      sourceCount: number
      targetCount: number
    } | null = null
    const reloadedOk = await expect
      .poll(
        async () => {
          const snap = await snapshotContainers(page, sourceContainerId, targetContainerId)
          lastReloadState = {
            sourceContains: snap.sourceIds.includes(movedId),
            targetContains: snap.targetIds.includes(movedId),
            targetIndex: snap.targetIds.includes(movedId) ? snap.targetIds.indexOf(movedId) : null,
            // 全量口径与拖后断言一致（窗口计数 reload 后同样补位恒定）
            sourceCount: snap.sourceTotal ?? -1,
            targetCount: snap.targetTotal ?? -1,
          }
          const ok =
            !lastReloadState.sourceContains &&
            lastReloadState.targetContains &&
            (lastReloadState.targetIndex ?? Number.POSITIVE_INFINITY) <= 2 &&
            lastReloadState.sourceCount === sourceTotalBefore! - 1 &&
            lastReloadState.targetCount === targetTotalBefore! + 1
          if (!ok) await scrollRevealAll(page).catch(() => {})
          return ok
        },
        { timeout: 30_000 },
      )
      .toBe(true)
      .then(() => true)
      .catch(() => false)
    expect(
      reloadedOk,
      `刷新后被拖卡位置/计数不符，末次采样=${JSON.stringify(lastReloadState)}，期望 sourceTotal=${sourceTotalBefore! - 1} targetTotal=${targetTotalBefore! + 1} targetIndex<=2，逐轮诊断=${JSON.stringify(diagnostics)}`,
    ).toBe(true)
    console.log(
      `[diy-cross-category] verified movedId=${movedId} targetIndex=${after.targetIds.indexOf(movedId)} sourceTotal ${sourceTotalBefore}->${after.sourceTotal} targetTotal ${targetTotalBefore}->${after.targetTotal} reload=${JSON.stringify(lastReloadState)}`,
    )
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
