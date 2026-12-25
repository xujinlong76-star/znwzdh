import { test, expect, type Page, type Locator } from '@playwright/test';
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

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:3000';
// 移动端首页首个 layout-block 可能是只有 1 张卡的置顶/小组件区块；
// 拖拽类用例须选第一个卡数 >=3 的区块（桌面端即首区块，行为不变）。
async function richBlockIndex(page: Page): Promise<number> {
  return page.evaluate(() => {
    const blocks = [...document.querySelectorAll('[data-testid="layout-block"]')];
    const counts = blocks.map((b) => b.querySelectorAll('[data-testid="site-card"]').length);
    const rich = counts.findIndex((c) => c >= 3);
    if (rich >= 0) return rich;
    let best = 0;
    counts.forEach((c, i) => { if (c > (counts[best] ?? 0)) best = i; });
    return best;
  });
}
async function richBlock(page: Page): Promise<Locator> {
  return page.getByTestId('layout-block').nth(await richBlockIndex(page));
}

// 兼容本地 macOS 与 GitHub Actions Linux CI 的快捷键修饰符
const MOD_KEY = process.platform === 'darwin' ? 'Meta' : 'Control';
// 本仓实际 DIY 布局持久化 Key
const LAYOUT_STORAGE_KEY = 'navhub_home_diy_config_v3';
const FEATURE_MASK_KEY = 'navhub_feature_mask_v1';

// ============================================================================
// 通用拖拽与辅助工具（专为 @dnd-kit + react-grid-layout 调优）
// ============================================================================

/**
 * 拟真平滑拖拽到目标元素
 * 解决 @dnd-kit activationConstraint (distance: 6) 与 RGL 指针碰撞丢帧问题
 */
async function smoothDragTo(
  page: Page,
  source: Locator,
  target: Locator,
  options?: {
    targetPosition?: { xRatio?: number; yRatio?: number };
    steps?: number;
    holdMs?: number;
  }
) {
  await source.scrollIntoViewIfNeeded();
  const srcBox = await source.boundingBox();
  const dstBox = await target.boundingBox();
  if (!srcBox || !dstBox) {
    throw new Error('拖拽元素或目标元素未渲染（boundingBox 为空）');
  }

  const startX = srcBox.x + srcBox.width / 2;
  const startY = srcBox.y + srcBox.height / 2;
  const endX = dstBox.x + dstBox.width * (options?.targetPosition?.xRatio ?? 0.5);
  const endY = dstBox.y + dstBox.height * (options?.targetPosition?.yRatio ?? 0.5);

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  // 先微移 10px 稳定触发 PointerSensor 的 distance 阈值
  await page.mouse.move(startX + 10, startY + 2, { steps: 3 });
  await page.waitForTimeout(150);
  // 分步平滑移动至目标点，触发容器碰撞检测与占位槽计算
  await page.mouse.move(endX, endY, { steps: options?.steps ?? 36 });
  // 拖拽中 sortable 以 transform 移位目标卡：驻留期间跟踪目标当前中心，
  // 避免指针停在旧坐标上导致悬停合并计时重置/落点漂移
  for (let i = 0; i < 3; i++) {
    const cur = await target.boundingBox().catch(() => null);
    if (cur) {
      await page.mouse.move(
        cur.x + cur.width * (options?.targetPosition?.xRatio ?? 0.5),
        cur.y + cur.height * (options?.targetPosition?.yRatio ?? 0.5),
        { steps: 4 },
      );
    }
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(options?.holdMs ?? 600);
  await page.mouse.up();
  await page.waitForTimeout(500);
}

/** 按相对像素位移平滑拖拽（适用于 RGL 区块移位与边缘缩放手柄） */
async function smoothDragByDelta(
  page: Page,
  handle: Locator,
  deltaX: number,
  deltaY: number,
  steps = 16
) {
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  if (!box) throw new Error('抓手元素未渲染');

  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 6, startY + 2, { steps: 2 });
  await page.waitForTimeout(60);
  await page.mouse.move(startX + deltaX, startY + deltaY, { steps });
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(500);
}

/**
 * 合成拖拽兜底：RGL v2 的拖拽/缩放监听走 Pointer Events，真实鼠标
 * 拖在高负载下会被漏接（2026-12-09 CI 分片 1/2 实证：resize 三次
 * 全落空、data-bento-w 恒 12）。真实输入同时产生 pointer 与 mouse
 * 两套事件，这里成对派发并在步进间等一帧，让 RGL 状态机逐帧处理。
 * （与 e2e/diy-layout.spec.ts 同款 helper）
 */
async function syntheticDragByDelta(
  page: Page,
  handle: Locator,
  deltaX: number,
  deltaY: number,
) {
  await handle.scrollIntoViewIfNeeded();
  await handle.evaluate(
    async (el, { dx, dy }) => {
      const rect = el.getBoundingClientRect();
      const startX = rect.x + rect.width / 2;
      const startY = rect.y + rect.height / 2;
      const fire = (type: string, x: number, y: number, target: EventTarget) => {
        const up = type.endsWith('up');
        target.dispatchEvent(
          new PointerEvent(type.replace('mouse', 'pointer'), {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: x,
            clientY: y,
            button: 0,
            buttons: up ? 0 : 1,
            pointerId: 1,
            pointerType: 'mouse',
            isPrimary: true,
          }),
        );
        target.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: x,
            clientY: y,
            button: 0,
            buttons: up ? 0 : 1,
          }),
        );
      };
      fire('mousedown', startX, startY, el);
      const steps = 16;
      for (let i = 1; i <= steps; i++) {
        fire('mousemove', startX + (dx * i) / steps, startY + (dy * i) / steps, document);
        await new Promise((r) => requestAnimationFrame(r));
      }
      fire('mouseup', startX + dx, startY + dy, document);
    },
    { dx: deltaX, dy: deltaY },
  );
  await page.waitForTimeout(500);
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
  test.setTimeout(240_000); // 进入重试+45s 补卡轮询+拖拽，90s 全局预算不够
  const toolbar = page.getByTestId('diy-toolbar');
  if (await toolbar.isVisible().catch(() => false)) return;

  // 等待客户端水合完成（避免在 SSR 静态 HTML 上提前点击导致 onClick 尚未绑定）
  const hydratedPill = page.getByText('实时协同就绪').first();
  // 正向锚点：count() 快照有竞态（pill 尚未进 DOM 时误判不存在、
  // 退化成固定 800ms 睡眠）。直接等 pill 可见，超时不致命。
  await hydratedPill.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});

  const toggleBtn = page.getByTestId('diy-toggle-btn').first();
  const startBtn = page.getByRole('button', { name: '开启 DIY', exact: true });
  // 冷启动/负载下首击可能被水合吞掉：有界重试直到工具栏真实出现，断言不变
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await toolbar.isVisible().catch(() => false)) break;
    if (await toggleBtn.isVisible().catch(() => false)) {
      await toggleBtn.click().catch(() => {});
      const winner = await Promise.race([
        startBtn.waitFor({ state: 'visible', timeout: 12_000 }).then(() => 'dialog' as const),
        toolbar.waitFor({ state: 'visible', timeout: 12_000 }).then(() => 'toolbar' as const),
      ]).catch(() => 'none' as const);
      if (winner === 'dialog') {
        await startBtn.click().catch(() => {});
      } else if (winner === 'none') {
        await page.keyboard.press(`${MOD_KEY}+e`);
      }
    } else {
      await page.locator('body').click({ position: { x: 10, y: 10 } }).catch(() => {});
      await page.keyboard.press(`${MOD_KEY}+e`);
    }
    const ok = await toolbar
      .waitFor({ state: 'visible', timeout: 12_000 })
      .then(() => true)
      .catch(() => false);
    if (ok) break;
  }
  await expect(toolbar).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-bento-canvas="rgl"]')).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(() => page.locator('[data-preview-trimmed="true"]').count(), { timeout: 20_000 })
    .toBe(0)
    .catch(() => undefined);
  // 渐进渲染下首区块卡片逐帧补齐：拖拽/计数断言前等首区块至少 3 张卡落地
  // 渐进渲染的补卡由可见性驱动：静态轮询不滚动时首区块卡数恒为 1（CI 实测）。
  // 轮询中把首区块滚入视口触发揭示，直到至少 3 张卡落地。
  {
    const deadline = Date.now() + 90_000;
    let count = 0;
    for (;;) {
      count = await (await richBlock(page)).getByTestId('site-card').count();
      if (count >= 3 || Date.now() >= deadline) break;
      await (await richBlock(page)).scrollIntoViewIfNeeded().catch(() => {});
      // 移动端折叠预览每子组只渲染 2 张：展开子组让可拖卡数达标
      await (await richBlock(page)).getByRole('button', { name: /展开全部/ }).first().click({ noWaitAfter: true }).catch(() => {});
      await scrollRevealAll(page);
      await page.waitForTimeout(600);
    }
    expect(count, '首区块 90 秒内仍不足 3 张卡（渐进渲染未补齐）').toBeGreaterThanOrEqual(3);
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

}

async function getCardIdsInBlock(block: Locator): Promise<string[]> {
  return block.getByTestId('site-card').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-site-id') || el.textContent?.trim() || '')
  );
}

/**
 * 展开区块内全部折叠子分组（“展开全部 N 个”）：编辑态下子分组只渲染窗口内
 * 的卡片（navigation-category-section，data-grid-folded），
 * getCardIdsInBlock 读到的是渲染数不是真实数——跨块拖拽后目标组总数明明
 * 已 +1，渲染数却被窗口顶住不动。计数断言前先全部展开，让 DOM 反映真实
 * 列表；不改断言本身。（与 e2e/diy-layout.spec.ts 同款 helper）
 */
async function expandAllSubgroups(page: Page, block: Locator) {
  for (let round = 0; round < 3; round++) {
    if ((await block.locator('[data-preview-trimmed="true"]').count()) > 0) {
      await expect
        .poll(() => block.locator('[data-preview-trimmed="true"]').count(), { timeout: 20_000 })
        .toBe(0)
        .catch(() => undefined);
    }
    for (let i = 0; i < 24; i++) {
      const btn = block.getByRole('button', { name: /展开全部/ }).first();
      if ((await btn.count()) === 0) break;
      const beforeCount = await block.getByRole('button', { name: /展开全部/ }).count();
      await btn.scrollIntoViewIfNeeded().catch(() => undefined);
      await btn.click({ timeout: 5_000 }).catch(() => undefined);
      await expect
        .poll(() => block.getByRole('button', { name: /展开全部/ }).count(), { timeout: 5_000 })
        .toBeLessThan(beforeCount)
        .catch(() => undefined);
    }
    if ((await block.locator('[data-preview-trimmed="true"]').count()) > 0) {
      await expect
        .poll(() => block.locator('[data-preview-trimmed="true"]').count(), { timeout: 20_000 })
        .toBe(0)
        .catch(() => undefined);
    }
    // 渐进渲染期间按钮文字为「收起（已显示 X/Y）」且网格带 data-grid-folded；
    // 等两者归零后再读卡片数量，避免 1.2 在中途读到 16/174 的半截快照。
    await expect
      .poll(() => block.getByRole('button', { name: /已显示 \d+\/\d+/ }).count(), { timeout: 30_000 })
      .toBe(0)
      .catch(() => undefined);
    await expect
      .poll(() => block.locator('[data-grid-folded]').count(), { timeout: 15_000 })
      .toBe(0)
      .catch(() => undefined);
    if (
      (await block.getByRole('button', { name: /展开全部/ }).count()) === 0 &&
      (await block.locator('[data-preview-trimmed="true"]').count()) === 0
    ) {
      break;
    }
  }
}

/**
 * 等 RGL 布局稳定：连续两次采样（间隔 150ms）两块的外框（x/y/w/h）都纹丝不动才返回。
 * 2.2/2.3/2.5 曾共用一个抖动源——缩放/拖拽后只等固定 350ms 就断言，RGL 回流未完成时
 * data-bento-w、boundingBox 读到的还是中间态；此处以“外框不再变化”为准再放行。
 * （与 e2e/diy-layout.spec.ts 同款 helper）
 */
async function waitForBlocksSettled(page: Page, blockA: Locator, blockB: Locator, timeout = 15_000) {
  const started = Date.now();
  let prev = '';
  while (Date.now() - started < timeout) {
    const [a, b] = await Promise.all([blockA.boundingBox(), blockB.boundingBox()]);
    if (a && b) {
      const cur = [a.x, a.y, a.width, a.height, b.x, b.y, b.width, b.height]
        .map((v) => v.toFixed(1))
        .join(',');
      if (prev === cur) return;
      prev = cur;
    }
    await page.waitForTimeout(150);
  }
}

/**
 * 若批量栏可见（上一次缩放误触拉出了框选），先取消全选：残留选区会把后续
 * “单卡拖拽”变成“批量拖拽”，导致 1.2 的数量断言按 3 张而不是 1 张算。
 * （与 e2e/diy-layout.spec.ts 同款 helper）
 */
async function clearBatchSelectionIfAny(page: Page) {
  const batchBar = page.getByTestId('batch-toolbar');
  if (!(await batchBar.isVisible().catch(() => false))) return;
  const cancelBtn = page.getByRole('button', { name: '取消全选' });
  if ((await cancelBtn.count()) > 0) {
    await cancelBtn.first().click({ timeout: 3_000 }).catch(() => {});
    await page.waitForTimeout(200);
  }
}

/** 手动短轮询 data-bento-w（重试循环内用，避免 expect.poll 抛错打断重试） */
async function blockWidthAtMost(page: Page, block: Locator, maxW: number, timeoutMs: number) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const w = Number(await block.getAttribute('data-bento-w'));
    if (w <= maxW) return true;
    await page.waitForTimeout(200);
  }
  return false;
}

/**
 * 把单个区块缩为 6 列（拖 E 手柄半宽）。
 *
 * 实测抖动源：手柄坐标在布局未稳时读到的是旧位置，mouse.down 落到手柄外、
 * 空白容器上会拉出框选（3 张卡被选中、批量栏弹出），data-bento-w 纹丝不动
 * （1.2/2.3 曾因此在 15s 轮询里一直读到 12）。对策：先等稳定再拖，
 * 失败则清掉误触选区、重测手柄位置再拖，最多 3 次；三次都不成就按原口径报错。
 * （与 e2e/diy-layout.spec.ts 同款 helper）
 */
async function resizeBlockHalf(page: Page, block: Locator, other: Locator) {
  for (let attempt = 0; attempt < 5; attempt++) {
    await clearBatchSelectionIfAny(page);
    await waitForBlocksSettled(page, block, other);
    const box = (await block.boundingBox())!;
    if (attempt < 2) {
      await smoothDragByDelta(page, block.getByTestId('block-resize-e'), -(box.width * 0.5), 0);
    } else {
      await syntheticDragByDelta(page, block.getByTestId('block-resize-e'), -(box.width * 0.5), 0);
    }
    if (await blockWidthAtMost(page, block, 7, 3_000)) return;
  }
  await expect
    .poll(async () => Number(await block.getAttribute('data-bento-w')), { timeout: 15_000 })
    .toBeLessThanOrEqual(7);
}

/** 将前两块设为 6+6 左右并排（优先直接用右侧边缩放手柄 e，再拖块 B 抓手到块 A 右侧） */
async function arrangeFirstTwoSideBySide(page: Page) {
  const blockA = page.getByTestId('layout-block').nth(0);
  const blockB = page.getByTestId('layout-block').nth(1);
  await expect(blockA).toBeVisible({ timeout: 15_000 });
  await expect(blockB).toBeVisible({ timeout: 15_000 });

  const initialBoxA = (await blockA.boundingBox())!;

  // 1) 缩放区块 A 为 6 列，并等待 AutoHeightObserver (120ms debounce) 稳定后再定位区块 B
  await resizeBlockHalf(page, blockA, blockB);
  await page.waitForTimeout(350);
  await waitForBlocksSettled(page, blockA, blockB);

  // 2) 将区块 B 顶部滚到视口上方（避开右中侧边缘 tab 与底部工具栏），再缩放为 6 列
  await blockB.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior }));
  await page.waitForTimeout(200);
  await resizeBlockHalf(page, blockB, blockA);
  await page.waitForTimeout(350);
  await waitForBlocksSettled(page, blockA, blockB);

  const resizedBoxA = (await blockA.boundingBox())!;
  const resizedBoxB = (await blockB.boundingBox())!;
  expect(resizedBoxA.width).toBeLessThan(initialBoxA.width * 0.65);
  expect(resizedBoxB.width).toBeLessThan(initialBoxA.width * 0.65);

  // 2) 若 B 仍在 A 下方，通过大纲态或直接抓手把 B 拖到 A 的右侧空白区实现并排
  if (Math.abs(resizedBoxA.y - resizedBoxB.y) > 20 || resizedBoxB.x <= resizedBoxA.x + 100) {
    // 借用大纲全景避免跨 2000px 长滚动，验证真 RGL 抓手拖至右侧并排
    await page.getByTestId('diy-btn-outline').click();
    await expect(page.locator('[data-bento-canvas="rgl"]')).toHaveAttribute('data-bento-outline', 'true');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(350);

    for (let attempt = 0; attempt < 2; attempt++) {
      const oBoxA = (await blockA.boundingBox())!;
      const oBoxB = (await blockB.boundingBox())!;
      if (Math.abs(oBoxA.y - oBoxB.y) <= 20 && oBoxB.x > oBoxA.x + 100) break;
      const handleB = blockB.getByTestId('block-drag-handle');
      const hBBox = (await handleB.boundingBox())!;
      const targetRightX = oBoxA.x + oBoxA.width + 100;
      const targetTopY = oBoxA.y + oBoxA.height / 2;

      await smoothDragByDelta(
        page,
        handleB,
        targetRightX - (hBBox.x + hBBox.width / 2),
        targetTopY - (hBBox.y + hBBox.height / 2),
        20
      );
      await page.waitForTimeout(250);
    }

    await page.getByTestId('diy-btn-outline').click();
    await expect(page.locator('[data-bento-canvas="rgl"]')).toHaveAttribute('data-bento-outline', 'false');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(450);
  }

  await waitForBlocksSettled(page, blockA, blockB);
  const finalA = (await blockA.boundingBox())!;
  const finalB = (await blockB.boundingBox())!;
  expect(Math.abs(finalA.y - finalB.y)).toBeLessThanOrEqual(20);
  expect(finalB.x).toBeGreaterThan(finalA.x + 100);

  // 计数口径归一化：折叠子分组只渲染窗口卡片，getCardIdsInBlock 读到的是渲染数
  // 不是真实成员数（1.2 曾因此 8→8、3.3 批量落位 8→8）；展开全部子分组后
  // 再放行，后续计数断言读到的才是真实成员数。只改 helper、不动任何断言。
  // 展开必须放在最后的滚回顶部之前：展开点击会把页面滚下去（实测 scrollY=537，
  // 块顶跑到视口上方 y=-308），若滚回顶部先执行，arrange 结束时 scrollY≠0，
  // 后续卡片拖拽起手点落在视口外、拖拽中触发 115px 自动滚动，2.3 因此失败。
  await expandAllSubgroups(page, blockA);
  await expandAllSubgroups(page, blockB);
  await waitForBlocksSettled(page, blockA, blockB);

  // 归一化滚动位置：第 2 步的 scrollIntoView 会把页面滚下去（实测 scrollY≈1181，
  // 两块随之跑到视口上方、boundingBox.y 为负）；后续用例若直接按视口坐标起手
  // （3.3 框选、2.3 卡片拖拽的 scrollIntoView），会落到画布外或触发整页滚动
  // （2.3 曾因此出现 |Δy|=2349 的跳变）。统一起手点：滚回顶部再放行。
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
  await page.waitForTimeout(200);
  await waitForBlocksSettled(page, blockA, blockB);
}

/** 在首跳前清理本地存储（用 sessionStorage 守卫，保证测试内 reload() 时持久化不被清空） */
async function armCleanStorageOnce(page: Page) {
  await page.addInitScript(
    ({ k1, k2 }) => {
      if (!sessionStorage.getItem('__e2e_diy_clean__')) {
        localStorage.removeItem(k1);
        localStorage.removeItem(k2);
        sessionStorage.setItem('__e2e_diy_clean__', '1');
      }
    },
    { k1: LAYOUT_STORAGE_KEY, k2: FEATURE_MASK_KEY }
  );
}

// ============================================================================
// Phase 1：卡片自由排序、跨组精准落位、撤销重做、回收站与 UI 精修验证
// ============================================================================

test.describe('DIY 排版工坊 - Phase 1', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    if (!testInfo.project.name.includes('mobile')) {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
  });

  test('1.1 同分类内自由拖拽排序并持久化生效', async ({ page }) => {
    await enterDiyMode(page);

    const firstBlock = await richBlock(page);
    const initialOrder = await getCardIdsInBlock(firstBlock);
    expect(initialOrder.length).toBeGreaterThanOrEqual(3);

    const card0 = firstBlock.getByTestId('site-card').nth(0);
    const card2 = firstBlock.getByTestId('site-card').nth(2);

    // R7：拖拽前先把目标卡滚入视口（smoothDragTo 不自行滚动）：窄屏下单个
    // 分组 9 张卡高于视口，card2 常在视口外，拖拽中途触发自动滚动会让落点
    // 漂移到下一分类（R4-mobile：ChatGPT 被移至前端开发而非同组重排；
    // R1-chromium 同症，均为 indexOf(initialOrder[0]) === -1）。先滚动再拖，
    // 拖拽本身与断言不变。
    await card2.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);

    // 将第 1 张卡片拖到第 3 张卡片右侧
    await smoothDragTo(page, card0, card2, {
      targetPosition: { xRatio: 0.8, yRatio: 0.5 },
    });

    const reordered = await getCardIdsInBlock(firstBlock);
    expect(reordered[0]).not.toBe(initialOrder[0]);
    expect(reordered.indexOf(initialOrder[0])).toBeGreaterThanOrEqual(2);

    // 等待防抖落盘（300ms）后刷新页面验证持久化
    await page.waitForTimeout(450);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect
      .poll(async () => (await getCardIdsInBlock(await richBlock(page))).slice(0, 3), {
        timeout: 10_000,
      })
      .toEqual(reordered.slice(0, 3));
  });

  test('1.2 跨分类拖拽精准落位（数量变化 + 指定索引插入） @desktop-only', async ({ page }) => {
    test.setTimeout(150_000);
    await enterDiyMode(page);
    // 先将前两块并排，让源分组与目标分组同屏相邻（无需跨 2000px 滚动）
    await arrangeFirstTwoSideBySide(page);

    const sourceBlock = page.getByTestId('layout-block').nth(0);
    const targetBlock = page.getByTestId('layout-block').nth(1);

    // 计数口径归一化（与 e2e/diy-layout.spec.ts 1.2 同款）：折叠子分组只渲染
    // 窗口卡片，拖拽前后都要先展开再计数，否则读到的是渲染数不是真实成员数。
    await expandAllSubgroups(page, sourceBlock);
    await expandAllSubgroups(page, targetBlock);
    await waitForBlocksSettled(page, sourceBlock, targetBlock);

    const srcBefore = await getCardIdsInBlock(sourceBlock);
    const dstBefore = await getCardIdsInBlock(targetBlock);
    const draggedSiteId = srcBefore[0];

    // 将源分组第 1 张卡拖到目标分组第 1 张卡的左侧/前部位置
    await smoothDragTo(
      page,
      sourceBlock.getByTestId('site-card').nth(0),
      targetBlock.getByTestId('site-card').nth(0),
      { targetPosition: { xRatio: 0.2, yRatio: 0.5 }, steps: 24 }
    );

    await expandAllSubgroups(page, sourceBlock);
    await expandAllSubgroups(page, targetBlock);
    await waitForBlocksSettled(page, sourceBlock, targetBlock);

    const srcAfter = await getCardIdsInBlock(sourceBlock);
    const dstAfter = await getCardIdsInBlock(targetBlock);

    expect(srcAfter.length).toBe(srcBefore.length - 1);
    expect(srcAfter).not.toContain(draggedSiteId);
    expect(dstAfter.length).toBe(dstBefore.length + 1);
    // 验证不是简单追加末尾，而是精准落在靠前位置
    expect(dstAfter.indexOf(draggedSiteId)).toBeLessThanOrEqual(1);
  });

  test('1.3 快捷键 Undo / Redo 历史栈精确回滚与恢复', async ({ page }) => {
    await enterDiyMode(page);

    const block = await richBlock(page);
    const before = await getCardIdsInBlock(block);

    await smoothDragTo(
      page,
      block.getByTestId('site-card').nth(0),
      block.getByTestId('site-card').nth(1),
      { targetPosition: { xRatio: 0.85, yRatio: 0.5 } }
    );

    const afterDrag = await getCardIdsInBlock(block);
    expect(afterDrag).not.toEqual(before);

    // 并行分片的导航播种可能在本用例中途把目录从单分类切回基线，
    // 块内卡片集随之变大（2026-12-09 CI 实证：撤销后多出 151 张）。
    // 撤销/重做的精确性断言收敛到「拖拽前那批卡的相对序」：过滤到
    // before/afterDrag 集合后逐位相等，目录增减不掩盖顺序回滚错误。
    const subsetOrder = async (ids: string[]) =>
      (await getCardIdsInBlock(block)).filter((id) => ids.includes(id));

    // 撤销：Cmd/Ctrl + Z
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => subsetOrder(before)).toEqual(before);

    // 重做：Cmd/Ctrl + Shift + Z
    await page.keyboard.press(`${MOD_KEY}+Shift+Z`);
    await expect.poll(() => subsetOrder(afterDrag)).toEqual(afterDrag);
  });

  test('1.4 悬停胶囊隐藏卡片至回收站并支持原位还原', async ({ page }) => {
    // 回收站按钮在产品里 hidden md:inline-flex（移动端不渲染该入口）：
    // 本用例验的是隐藏→回收站→还原流程，与视口无关，切桌面宽再进 DIY
    await page.setViewportSize({ width: 1280, height: 800 });
    await enterDiyMode(page);

    const block = await richBlock(page);
    const initialIds = await getCardIdsInBlock(block);
    const targetId = initialIds[0];

    // 仅悬停触发操作胶囊（验证编辑态无常驻噪音按钮）
    const firstCard = block.getByTestId('site-card').nth(0);
    await firstCard.hover();
    const hideBtn = firstCard.getByTestId('card-action-hide');
    await expect(hideBtn).toBeVisible();
    await hideBtn.click();

    await expect.poll(() => getCardIdsInBlock(block)).not.toContain(targetId);

    // 打开回收站一键还原
    // 定性：窄屏下 diy-btn-trash 按设计隐藏（hidden md:inline-flex），回收站
    // 入口收进「更多」菜单（home-diy-toolbar），是 helper 写法问题不是产品
    // 缺口；桌面仍点直出按钮，窄屏走「更多」→「回收站」。（与
    // e2e/diy-layout.spec.ts 1.4 同款分支）
    const trashBtn = page.getByTestId('diy-btn-trash');
    if (await trashBtn.isVisible().catch(() => false)) {
      await trashBtn.click();
    } else {
      await page.getByTestId('diy-toolbar-more').click();
      await page.getByRole('menuitem', { name: /^回收站/ }).click();
    }
    await page.getByTestId('trash-restore-btn').first().click();

    await expect.poll(() => getCardIdsInBlock(block)).toContain(targetId);
  });

  test('1.5 窄视口（390x844）底部工具栏零溢出 & 分类 Tag 无竖排折字', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 20_000 });
    await enterDiyMode(page);

    // 断言 1：页面无意外横向滚动溢出
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    );
    expect(hasHorizontalOverflow).toBe(false);

    // 断言 2：底部工具栏「完成」按钮完全在 390px 视口内且可点击
    const doneBtn = page.getByTestId('diy-btn-done');
    await expect(doneBtn).toBeVisible();
    const doneBox = await doneBtn.boundingBox();
    expect(doneBox).not.toBeNull();
    expect(doneBox!.x).toBeGreaterThanOrEqual(0);
    expect(doneBox!.x + doneBox!.width).toBeLessThanOrEqual(390);

    // 断言 3：所有可见分类 Tag 禁止被挤压成单字竖排
    const tags = page.getByTestId('category-tag');
    const tagCount = await tags.count();
    for (let i = 0; i < Math.min(tagCount, 10); i++) {
      const tag = tags.nth(i);
      if (await tag.isVisible()) {
        const box = await tag.boundingBox();
        const whiteSpace = await tag.evaluate((el) => getComputedStyle(el).whiteSpace);
        expect(whiteSpace).toBe('nowrap');
        // 单行 Tag 高度应远小于多行竖排高度（防竖排折字硬阈值）
        expect(box!.height).toBeLessThan(36);
      }
    }
  });
});

// ============================================================================
// Phase 2：V1->V2 迁移、12 列自由缩放并排、双层拖拽隔离、大纲态与断点隔离
// ============================================================================

test.describe('DIY 排版工坊 - Phase 2', () => {
  test('2.1 V1 旧版布局数据自动无损迁移至 WorkspaceLayoutV2', async ({ page }) => {
    // 在页面脚本运行前预置 Phase 1 / V1 旧版持久化快照
    const mockV1Layout = {
      version: 1,
      categoryOrder: ['ai-tools', 'dev-resources'],
      hiddenSites: ['legacy-hidden-site-1'],
      customSiteOrders: {
        'ai-tools': ['site-b', 'site-a'],
      },
    };

    await page.addInitScript(
      ({ key, data }) => {
        localStorage.setItem(key, JSON.stringify(data));
      },
      { key: LAYOUT_STORAGE_KEY, data: mockV1Layout }
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });

    // 校验存储已被幂等升维至 V2 Schema 且完整保留旧数据
    await expect
      .poll(
        async () =>
          page.evaluate((key) => {
            const raw = localStorage.getItem(key);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return parsed.workspaceLayoutV2 ?? parsed;
          }, LAYOUT_STORAGE_KEY),
        { timeout: 10_000 }
      )
      .toMatchObject({
        version: 2,
        gridConfig: { columns: 12 },
      });

    const migrated = await page.evaluate((key) => {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed.workspaceLayoutV2 ?? parsed;
    }, LAYOUT_STORAGE_KEY);

    expect(Array.isArray(migrated.breakpoints?.lg)).toBe(true);
    expect(Array.isArray(migrated.breakpoints?.md)).toBe(true);
    expect(Array.isArray(migrated.breakpoints?.sm)).toBe(true);
    // 校验旧版隐藏与排序数据未丢失
    expect(JSON.stringify(migrated)).toContain('legacy-hidden-site-1');
    expect(JSON.stringify(migrated)).toContain('site-b');
  });

  test('2.2 12 列自由缩放 + 左右并排摆放 + 刷新持久化 @desktop-only', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
    await enterDiyMode(page);

    await arrangeFirstTwoSideBySide(page);

    const blockA = page.getByTestId('layout-block').nth(0);
    const blockB = page.getByTestId('layout-block').nth(1);
    const boxA = (await blockA.boundingBox())!;
    const boxB = (await blockB.boundingBox())!;

    // 校验两者处于同一水平行且 B 在 A 右侧
    expect(Math.abs(boxA.y - boxB.y)).toBeLessThan(16);
    expect(boxB.x).toBeGreaterThanOrEqual(boxA.x + boxA.width - 4);

    // 刷新页面确认并排布局持久化
    await page.waitForTimeout(450);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect
      .poll(async () => page.getByTestId('layout-block').nth(0).getAttribute('data-bento-w'), {
        timeout: 10_000,
      })
      .toBe('6');
    const persistedA = (await page.getByTestId('layout-block').nth(0).boundingBox())!;
    const persistedB = (await page.getByTestId('layout-block').nth(1).boundingBox())!;
    expect(Math.abs(persistedA.y - persistedB.y)).toBeLessThan(16);
    expect(persistedB.x).toBeGreaterThanOrEqual(persistedA.x + persistedA.width - 4);
  });

  test('2.3 双层拖拽事件隔离：拖卡片不动区块，拖区块不乱卡片 @desktop-only', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
    await enterDiyMode(page);
    await arrangeFirstTwoSideBySide(page);

    const blockA = page.getByTestId('layout-block').nth(0);
    const blockB = page.getByTestId('layout-block').nth(1);
    const blockAId = await blockA.getAttribute('data-block-id');

    // 记录拖拽前外层区块位置
    // 2349px 跳变定性：boundingBox 是视口相对坐标，页面滚动也会让 y 跳变；
    // 先记 scrollY，拖拽后 scrollY 不变而 y 跳才是 RGL 真把块移走了。
    // （与 e2e/diy-layout.spec.ts 2.3 同款）
    const scrollBefore = await page.evaluate(() => window.scrollY);
    const blockABefore = (await blockA.boundingBox())!;
    const blockBBefore = (await blockB.boundingBox())!;

    // 动作 1：在区块 A 内拖动卡片并跨入右侧区块 B
    await smoothDragTo(
      page,
      blockA.getByTestId('site-card').nth(0),
      blockB.getByTestId('site-card').nth(0),
      { steps: 20 }
    );

    // 断言外层区块 x/y 未被误拖偏移（允许高度随内容微调）
    await waitForBlocksSettled(page, blockA, blockB);
    const blockAAfterCardDrag = (await blockA.boundingBox())!;
    const blockBAfterCardDrag = (await blockB.boundingBox())!;
    expect(Math.abs(blockAAfterCardDrag.x - blockABefore.x)).toBeLessThan(4);
    expect(Math.abs(blockAAfterCardDrag.y - blockABefore.y)).toBeLessThan(4);
    expect(Math.abs(blockBAfterCardDrag.x - blockBBefore.x)).toBeLessThan(4);
    const scrollAfter = await page.evaluate(() => window.scrollY);
    expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThan(4);

    // 动作 2：通过外层标题抓手左右交换区块位置，校验区块内卡片顺序未被篡改
    const cardsInABefore = await getCardIdsInBlock(blockA);
    const handleA = blockA.getByTestId('block-drag-handle');
    await smoothDragByDelta(page, handleA, blockABefore.width + 120, 0, 20);

    // 通过 data-block-id 重新定位原区块 A
    const movedBlockA = page.locator(`[data-testid="layout-block"][data-block-id="${blockAId}"]`);
    const cardsInAAfter = await getCardIdsInBlock(movedBlockA);
    expect(cardsInAAfter).toEqual(cardsInABefore);
  });

  test('2.4 大纲全景模式切换与拖动落位不跳变', async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
    await enterDiyMode(page);

    const firstBlock = page.getByTestId('layout-block').nth(0);
    const firstBlockId = await firstBlock.getAttribute('data-block-id');
    const expandedHeight = (await firstBlock.boundingBox())!.height;

    // 开启大纲全景态，校验所有区块压缩为紧凑胶囊高度
    await page.getByTestId('diy-btn-outline').click();
    await expect
      .poll(async () => (await firstBlock.boundingBox())!.height)
      .toBeLessThan(Math.min(expandedHeight, 140));

    // 在紧凑态下拖动区块换位，再关闭大纲态恢复展开
    const handle0 = firstBlock.getByTestId('block-drag-handle');
    await smoothDragByDelta(page, handle0, 0, 140, 15);
    await page.getByTestId('diy-btn-outline').click();

    const movedBlock = page.locator(`[data-testid="layout-block"][data-block-id="${firstBlockId}"]`);
    await expect
      .poll(async () => (await movedBlock.boundingBox())!.height)
      .toBeGreaterThanOrEqual(expandedHeight * 0.8);
  });

  test('2.5 多断点独立记忆：窄屏自动单列，切回宽屏保留并排坐标 @desktop-only', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
    await enterDiyMode(page);

    await arrangeFirstTwoSideBySide(page);

    const blockA = page.getByTestId('layout-block').nth(0);
    const blockB = page.getByTestId('layout-block').nth(1);

    // 切换至窄屏（sm: 390px），校验自动回退为上下单列、无横向溢出
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(async () => page.locator('[data-bento-canvas]').getAttribute('data-bento-bp'), {
        timeout: 8_000,
      })
      .toBe('sm');

    // 断点属性翻转先于 RGL 回流完成：等两块外框稳定后再读坐标，否则读到
    // 的是 sm 布局动画中间态（与 e2e/diy-layout.spec.ts 2.5 同款）。
    await waitForBlocksSettled(page, blockA, blockB);
    const mobileA = (await blockA.boundingBox())!;
    const mobileB = (await blockB.boundingBox())!;
    expect(mobileB.y).toBeGreaterThanOrEqual(mobileA.y + mobileA.height - 4);

    // 切回宽屏（lg: 1440px），校验原双列并排完好无损
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect
      .poll(async () => page.locator('[data-bento-canvas]').getAttribute('data-bento-bp'), {
        timeout: 8_000,
      })
      .toBe('lg');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);
    await waitForBlocksSettled(page, blockA, blockB);

    const restoredA = (await blockA.boundingBox())!;
    const restoredB = (await blockB.boundingBox())!;
    expect(Math.abs(restoredA.y - restoredB.y)).toBeLessThan(16);
    expect(restoredB.x).toBeGreaterThanOrEqual(restoredA.x + restoredA.width - 4);
  });
});
