import fs from 'node:fs';
import { test, expect, type Page, type Locator } from '@playwright/test';

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:3000';
// 兼容本地 macOS 与 GitHub Actions Linux CI 的快捷键修饰符
const MOD_KEY = process.platform === 'darwin' ? 'Meta' : 'Control';
// 本仓实际 DIY 布局持久化 Key
const LAYOUT_STORAGE_KEY = 'navhub_home_diy_config_v3';
const FEATURE_MASK_KEY = 'navhub_feature_mask_v1';
const LOCAL_PACKS_KEY = 'navhub_local_layout_packs_v2';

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
  await page.waitForTimeout(80);
  // 分步平滑移动至目标点，触发容器碰撞检测与占位槽计算
  await page.mouse.move(endX, endY, { steps: options?.steps ?? 18 });
  await page.waitForTimeout(options?.holdMs ?? 150);
  await page.mouse.up();
  await page.waitForTimeout(250);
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
  await page.waitForTimeout(280);
}

async function enterDiyMode(page: Page) {
  const toolbar = page.getByTestId('diy-toolbar');
  if (await toolbar.isVisible().catch(() => false)) return;

  // 等待客户端水合完成（避免在 SSR 静态 HTML 上提前点击导致 onClick 尚未绑定）
  const hydratedPill = page.getByText('实时协同就绪').first();
  if (await hydratedPill.count().catch(() => 0)) {
    await hydratedPill.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  } else {
    await page.waitForTimeout(800);
  }

  const toggleBtn = page.getByTestId('diy-toggle-btn').first();
  if (await toggleBtn.isVisible().catch(() => false)) {
    const startBtn = page.getByRole('button', { name: '开启 DIY', exact: true });
    await toggleBtn.click();
    const winner = await Promise.race([
      startBtn.waitFor({ state: 'visible', timeout: 15_000 }).then(() => 'dialog' as const),
      toolbar.waitFor({ state: 'visible', timeout: 15_000 }).then(() => 'toolbar' as const),
    ]).catch(() => 'none' as const);
    if (winner === 'dialog') {
      await startBtn.click();
    } else if (winner === 'none') {
      await page.keyboard.press(`${MOD_KEY}+e`);
    }
  } else {
    await page.locator('body').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press(`${MOD_KEY}+e`);
  }
  await expect(toolbar).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-bento-canvas="rgl"]')).toBeVisible({ timeout: 20_000 });
}

async function getCardIdsInBlock(block: Locator): Promise<string[]> {
  return block.getByTestId('site-card').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-site-id') || el.textContent?.trim() || '')
  );
}

// ---- 与 e2e/diy-workshop-acceptance.spec.ts 同款加固 helper（从该文件移植）----
// 协调者 layout 轮 29/35 的根因与排版工坊旧 spec 相同：折叠渲染窗口导致
// DOM 计数读不到窗外卡片（1.2/3.3）、缩放手柄一次拖不中（2.5）、窄屏
// 回收站直出按钮按设计隐藏（1.4-mobile）。断言本身一律不动，只加固读数与操作。
async function expandAllSubgroups(page: Page, block: Locator) {
  for (let i = 0; i < 12; i++) {
    const btn = block.getByRole('button', { name: /展开全部/ }).first();
    if ((await btn.count()) === 0) return;
    await btn.click({ timeout: 5_000 }).catch(() => undefined);
    await page.waitForTimeout(250);
  }
}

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

/** 若批量栏可见（上一次缩放误触拉出了框选），先取消全选：残留选区会把后续“单卡拖拽”变成“批量拖拽”。 */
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
 * 把单个区块缩为 6 列（拖 E 手柄半宽），最多 3 次。
 * 抖动源：手柄坐标在布局未稳时读到的是旧位置，mouse.down 落到手柄外、
 * 空白容器上会拉出框选，data-bento-w 纹丝不动（协调者 layout 轮 2.5
 * 正在此处失败：5s 轮询一直读到 12）。对策：先等稳定再拖，失败则清掉
 * 误触选区、重测手柄位置再拖；三次都不成就按原口径报错。
 */
async function resizeBlockHalf(page: Page, block: Locator, other: Locator) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await clearBatchSelectionIfAny(page);
    await waitForBlocksSettled(page, block, other);
    const box = (await block.boundingBox())!;
    await smoothDragByDelta(page, block.getByTestId('block-resize-e'), -(box.width * 0.5), 0);
    if (await blockWidthAtMost(page, block, 7, 5_000)) return;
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
  // （resizeBlockHalf：单次拖拽可能因手柄坐标过期而落空，失败重试最多 3 次）
  await resizeBlockHalf(page, blockA, blockB);
  await page.waitForTimeout(350);

  // 2) 将区块 B 顶部滚到视口上方（避开右中侧边缘 tab 与底部工具栏），再缩放为 6 列
  await blockB.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior }));
  await page.waitForTimeout(200);
  await resizeBlockHalf(page, blockB, blockA);
  await page.waitForTimeout(350);

  const resizedBoxA = (await blockA.boundingBox())!;
  const resizedBoxB = (await blockB.boundingBox())!;
  expect(resizedBoxA.width).toBeLessThan(initialBoxA.width * 0.65);
  expect(resizedBoxB.width).toBeLessThan(initialBoxA.width * 0.65);

  if (Math.abs(resizedBoxA.y - resizedBoxB.y) > 20 || resizedBoxB.x <= resizedBoxA.x + 100) {
    await page.getByTestId('diy-btn-outline').click();
    await expect(page.locator('[data-bento-canvas="rgl"]')).toHaveAttribute('data-bento-outline', 'true');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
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
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
    await page.waitForTimeout(450);
  }

  const finalA = (await blockA.boundingBox())!;
  const finalB = (await blockB.boundingBox())!;
  expect(Math.abs(finalA.y - finalB.y)).toBeLessThanOrEqual(20);
  expect(finalB.x).toBeGreaterThan(finalA.x + 100);
}

/** 在首跳前清理本地存储（用 sessionStorage 守卫，保证测试内 reload() 时持久化不被清空） */
async function armCleanStorageOnce(page: Page, clearLocalPacks = false) {
  await page.addInitScript(
    ({ k1, k2, k3, wipePacks }) => {
      if (!sessionStorage.getItem('__e2e_diy_layout_clean__')) {
        localStorage.removeItem(k1);
        localStorage.removeItem(k2);
        if (wipePacks) localStorage.removeItem(k3);
        sessionStorage.setItem('__e2e_diy_layout_clean__', '1');
      }
    },
    { k1: LAYOUT_STORAGE_KEY, k2: FEATURE_MASK_KEY, k3: LOCAL_PACKS_KEY, wipePacks: clearLocalPacks }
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

    const firstBlock = page.getByTestId('layout-block').first();
    const initialOrder = await getCardIdsInBlock(firstBlock);
    expect(initialOrder.length).toBeGreaterThanOrEqual(3);

    const card0 = firstBlock.getByTestId('site-card').nth(0);
    const card2 = firstBlock.getByTestId('site-card').nth(2);

    // 拖前先把目标卡滚入视口：探针 probe-11trace-r1 实测 card2 盒 y=883..1008，
    // 落点 (296,946) 在 844 高视口外，拖中页面自动滚动幅度决定成败
    // （scrollY 32/37px → 拖拽无操作、77px → 成功），3 次取样 2 败。
    // 与 2-files R4 的 1.1-mobile 同根因同修法（该线修后连过 4 轮）。
    // 断言不动；smoothDragTo 随后重读 fresh 盒坐标。
    await card2.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);

    await smoothDragTo(page, card0, card2, {
      targetPosition: { xRatio: 0.8, yRatio: 0.5 },
    });

    const reordered = await getCardIdsInBlock(firstBlock);
    expect(reordered[0]).not.toBe(initialOrder[0]);
    expect(reordered.indexOf(initialOrder[0])).toBeGreaterThanOrEqual(2);

    await page.waitForTimeout(450);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect
      .poll(async () => (await getCardIdsInBlock(page.getByTestId('layout-block').first())).slice(0, 3), {
        timeout: 10_000,
      })
      .toEqual(reordered.slice(0, 3));
  });

  test('1.2 跨分类拖拽精准落位（数量变化 + 指定索引插入） @desktop-only', async ({ page }) => {
    test.setTimeout(150_000);
    await enterDiyMode(page);
    await arrangeFirstTwoSideBySide(page);

    const sourceBlock = page.getByTestId('layout-block').nth(0);
    const targetBlock = page.getByTestId('layout-block').nth(1);

    // 先展开子分组再计数：折叠渲染窗口只渲染每组前几张卡，DOM 计数会漏掉
    // 窗外的卡（协调者 layout 轮 1.2：目标组读到 8 而不是 9）。断言不动。
    await expandAllSubgroups(page, sourceBlock);
    await expandAllSubgroups(page, targetBlock);
    await waitForBlocksSettled(page, sourceBlock, targetBlock);
    const srcBefore = await getCardIdsInBlock(sourceBlock);
    const dstBefore = await getCardIdsInBlock(targetBlock);
    const draggedSiteId = srcBefore[0];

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
    expect(dstAfter.indexOf(draggedSiteId)).toBeLessThanOrEqual(1);
  });

  test('1.3 快捷键 Undo / Redo 历史栈精确回滚与恢复', async ({ page }) => {
    await enterDiyMode(page);

    const block = page.getByTestId('layout-block').first();
    const before = await getCardIdsInBlock(block);

    await smoothDragTo(
      page,
      block.getByTestId('site-card').nth(0),
      block.getByTestId('site-card').nth(1),
      { targetPosition: { xRatio: 0.85, yRatio: 0.5 } }
    );

    const afterDrag = await getCardIdsInBlock(block);
    expect(afterDrag).not.toEqual(before);

    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => getCardIdsInBlock(block)).toEqual(before);

    await page.keyboard.press(`${MOD_KEY}+Shift+Z`);
    await expect.poll(() => getCardIdsInBlock(block)).toEqual(afterDrag);
  });

  test('1.4 悬停胶囊隐藏卡片至回收站并支持原位还原', async ({ page }) => {
    await enterDiyMode(page);

    const block = page.getByTestId('layout-block').first();
    const initialIds = await getCardIdsInBlock(block);
    const targetId = initialIds[0];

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
    // e2e/diy-workshop-acceptance.spec.ts 1.4 同款分支；协调者 layout 轮
    // 1.4-mobile 正在此处失败：直出按钮 10s 内始终不可见）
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

    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    );
    expect(hasHorizontalOverflow).toBe(false);

    const doneBtn = page.getByTestId('diy-btn-done');
    await expect(doneBtn).toBeVisible();
    const doneBox = await doneBtn.boundingBox();
    expect(doneBox).not.toBeNull();
    expect(doneBox!.x).toBeGreaterThanOrEqual(0);
    expect(doneBox!.x + doneBox!.width).toBeLessThanOrEqual(390);

    const tags = page.getByTestId('category-tag');
    const tagCount = await tags.count();
    for (let i = 0; i < Math.min(tagCount, 10); i++) {
      const tag = tags.nth(i);
      if (await tag.isVisible()) {
        const box = await tag.boundingBox();
        const whiteSpace = await tag.evaluate((el) => getComputedStyle(el).whiteSpace);
        expect(whiteSpace).toBe('nowrap');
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

    expect(Math.abs(boxA.y - boxB.y)).toBeLessThan(16);
    expect(boxB.x).toBeGreaterThanOrEqual(boxA.x + boxA.width - 4);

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

    const blockABefore = (await blockA.boundingBox())!;
    const blockBBefore = (await blockB.boundingBox())!;

    await smoothDragTo(
      page,
      blockA.getByTestId('site-card').nth(0),
      blockB.getByTestId('site-card').nth(0),
      { steps: 20 }
    );

    const blockAAfterCardDrag = (await blockA.boundingBox())!;
    const blockBAfterCardDrag = (await blockB.boundingBox())!;
    expect(Math.abs(blockAAfterCardDrag.x - blockABefore.x)).toBeLessThan(4);
    expect(Math.abs(blockAAfterCardDrag.y - blockABefore.y)).toBeLessThan(4);
    expect(Math.abs(blockBAfterCardDrag.x - blockBBefore.x)).toBeLessThan(4);

    const cardsInABefore = await getCardIdsInBlock(blockA);
    const handleA = blockA.getByTestId('block-drag-handle');
    await smoothDragByDelta(page, handleA, blockABefore.width + 120, 0, 20);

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

    await page.getByTestId('diy-btn-outline').click();
    await expect
      .poll(async () => (await firstBlock.boundingBox())!.height)
      .toBeLessThan(Math.min(expandedHeight, 140));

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

    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(async () => page.locator('[data-bento-canvas]').getAttribute('data-bento-bp'), {
        timeout: 8_000,
      })
      .toBe('sm');

    // bp 翻为 sm 不等于 RGL 落稳：探针 probe-settle-r1 实测 B.y 恒为 853（按 A 高
    // 432 排布），而 A 在翻转后仍在长高（R3 失败时 A 底 874.8、R4 时 936.4），
    // 立即量测会撞上 B 未随之下移的中间态（R3-chromium 与 R4-chrome 同签名 :605）。
    // 等两块盒稳定再量；断言与 -4 容差不动。
    await waitForBlocksSettled(page, blockA, blockB);

    const mobileA = (await blockA.boundingBox())!;
    const mobileB = (await blockB.boundingBox())!;
    expect(mobileB.y).toBeGreaterThanOrEqual(mobileA.y + mobileA.height - 4);

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect
      .poll(async () => page.locator('[data-bento-canvas]').getAttribute('data-bento-bp'), {
        timeout: 8_000,
      })
      .toBe('lg');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);

    const restoredA = (await blockA.boundingBox())!;
    const restoredB = (await blockB.boundingBox())!;
    expect(Math.abs(restoredA.y - restoredB.y)).toBeLessThan(16);
    expect(restoredB.x).toBeGreaterThanOrEqual(restoredA.x + restoredA.width - 4);
  });
});

// ============================================================================
// Phase 3 专属辅助函数
// ============================================================================

/**
 * 拖至目标卡片中心热区并持续悬停，触发合并文件夹意图
 */
async function dragAndHoverToMerge(
  page: Page,
  source: Locator,
  target: Locator,
  holdMs = 520
) {
  await source.scrollIntoViewIfNeeded();
  const srcBox = (await source.boundingBox())!;
  const dstBox = (await target.boundingBox())!;

  const startX = srcBox.x + srcBox.width / 2;
  const startY = srcBox.y + srcBox.height / 2;
  // 严格命中目标卡片中间 50% 热区
  const centerX = dstBox.x + dstBox.width * 0.5;
  const centerY = dstBox.y + dstBox.height * 0.5;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 10, startY + 2, { steps: 3 });
  await page.waitForTimeout(60);
  await page.mouse.move(centerX, centerY, { steps: 16 });
  // 持续悬停超过 400ms 阈值，等待合并意图态激活
  await page.waitForTimeout(holdMs);
  await expect(target).toHaveAttribute('data-merge-intent', 'true');
  await page.mouse.up();
  await page.waitForTimeout(220);
}

// ============================================================================
// Phase 3：Bento 异形卡、悬停合并文件夹、框选批量拖拽与插件包安全闭环
// ============================================================================

test.describe('DIY 排版工坊 - Phase 3', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    if (!testInfo.project.name.includes('mobile')) {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await armCleanStorageOnce(page, true);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
  });

  test('3.1 Bento 2x1 / 2x2 变形、窄容器防溢出降级与持久化 @desktop-only', async ({ page }) => {
    await enterDiyMode(page);

    const block = page.getByTestId('layout-block').first();
    const card0 = block.getByTestId('site-card').nth(0);
    const card1 = block.getByTestId('site-card').nth(1);
    const card0Id = (await card0.getAttribute('data-site-id'))!;

    const baseBox = (await card0.boundingBox())!;

    // 1) 通过 Hover 胶囊切换为 2x2 焦点卡
    await card0.hover();
    await card0.getByTestId('card-span-2x2').click();
    const card0Active = block.locator(`[data-testid="site-card"][data-site-id="${card0Id}"]`);
    await expect(card0Active).toHaveAttribute('data-span', '2x2');

    const bentoBox = (await card0Active.boundingBox())!;
    const siblingBox = (await card1.boundingBox())!;
    // 2x2 宽高均应明显大于普通 1x1 卡片
    expect(bentoBox.width).toBeGreaterThan(siblingBox.width * 1.6);
    expect(bentoBox.height).toBeGreaterThan(baseBox.height * 1.6);

    // 2) 拖拽异形卡调序并验证刷新持久化
    await smoothDragTo(page, card0Active, block.getByTestId('site-card').nth(2), {
      targetPosition: { xRatio: 0.85, yRatio: 0.5 },
    });
    await page.waitForTimeout(450);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const persistedCard = page
      .locator(`[data-testid="site-card"][data-site-id="${card0Id}"]`)
      .first();
    await expect(persistedCard).toHaveAttribute('data-span', '2x2', { timeout: 15_000 });

    // 3) 切换至窄视口（单列容器），验证 2x2 自动降级不撑破所属区块边框
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(350);

    const narrowBlockBox = (await page.getByTestId('layout-block').first().boundingBox())!;
    const narrowCardBox = (await persistedCard.boundingBox())!;
    expect(narrowCardBox.x + narrowCardBox.width).toBeLessThanOrEqual(
      narrowBlockBox.x + narrowBlockBox.width + 2
    );
  });

  test('3.2 450ms 中心悬停合并文件夹、重命名、移出自动解散与撤销', async ({ page }) => {
    await enterDiyMode(page);

    const block = page.getByTestId('layout-block').first();
    const initialIds = await getCardIdsInBlock(block);
    const cardAId = initialIds[0];
    const cardBId = initialIds[1];

    // 1) 将卡片 A 拖到卡片 B 中心悬停 520ms 合并为微型文件夹
    await dragAndHoverToMerge(
      page,
      block.getByTestId('site-card').nth(0),
      block.getByTestId('site-card').nth(1),
      520
    );

    const folder = block.getByTestId('site-folder').first();
    await expect(folder).toBeVisible();

    // 2) 点击打开文件夹浮层，验证内部包含 A 与 B 并完成重命名
    await folder.click();
    const popover = page.getByTestId('folder-popover');
    await expect(popover).toBeVisible();
    await expect(
      popover.locator(`[data-testid="site-card"][data-site-id="${cardAId}"]`)
    ).toBeVisible();
    await expect(
      popover.locator(`[data-testid="site-card"][data-site-id="${cardBId}"]`)
    ).toBeVisible();

    const titleInput = popover.getByTestId('folder-title-input');
    await titleInput.fill('核心AI工具组');
    await titleInput.press('Enter');
    await expect(folder).toContainText('核心AI工具组');

    // 3) 将卡片 A 移出文件夹，剩余 1 张卡时文件夹应自动解散还原为普通卡片
    const innerCardA = popover.locator(
      `[data-testid="site-card"][data-site-id="${cardAId}"]`
    );
    await innerCardA.hover();
    await innerCardA.getByTestId('folder-item-eject').click();

    await expect(block.getByTestId('site-folder')).toHaveCount(0);
    await expect.poll(() => getCardIdsInBlock(block)).toEqual(
      expect.arrayContaining([cardAId, cardBId])
    );

    // 4) 单次 Undo 撤销「移出解散」，文件夹应完整恢复
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect(block.getByTestId('site-folder')).toHaveCount(1);
    await expect(block.getByTestId('site-folder').first()).toContainText('核心AI工具组');
  });

  test('3.3 画布框选、批量拖拽叠层徽章与单次原子撤销 @desktop-only', async ({ page }) => {
    await enterDiyMode(page);
    await arrangeFirstTwoSideBySide(page);

    const srcBlock = page.getByTestId('layout-block').nth(0);
    const dstBlock = page.getByTestId('layout-block').nth(1);

    // 先展开子分组再计数：与 1.2 同因，折叠窗口会让 DOM 计数漏卡
    // （协调者 layout 轮 3.3：目标组读到 8 而不是 10）。断言不动。
    await expandAllSubgroups(page, srcBlock);
    await expandAllSubgroups(page, dstBlock);
    await waitForBlocksSettled(page, srcBlock, dstBlock);
    const srcBefore = await getCardIdsInBlock(srcBlock);
    const dstBefore = await getCardIdsInBlock(dstBlock);
    expect(srcBefore.length).toBeGreaterThanOrEqual(4);

    // 框选前先滚回顶部再读几何：expandAllSubgroups 的 click 会把页面自动滚到
    // 537px（探针 probe-marquee-r1/r2 实测：expand 前 scrollY=0，expand 后=537），
    // 之后 boundingBox（视口相对坐标）读到的框选起点 y=-121 已在视口外，
    // mouse.down 落不到页面上、marquee-box 根本不出现。滚回顶部后起点 (294,416)
    // 落在区块空白 SECTION 上、框选正常出现（探针 r2：marquee-box=1，选中 2 张）。
    // 断言与超时不动；读几何前滚、与批量拖拽前已有的 scrollTo 同款。
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
    await page.waitForTimeout(300);
    // 1) 从源区块左上角内边距空白区拉框覆盖前 2+ 张卡片
    const srcBlockBox = (await srcBlock.boundingBox())!;
    const card0Box = (await srcBlock.getByTestId('site-card').nth(0).boundingBox())!;
    const card1Box = (await srcBlock.getByTestId('site-card').nth(1).boundingBox())!;

    const marqueeStartX = srcBlockBox.x + 6;
    const marqueeStartY = Math.max(srcBlockBox.y + 4, card0Box.y - 6);
    const marqueeEndX = card1Box.x + card1Box.width - 6;
    const marqueeEndY = card1Box.y + card1Box.height - 4;

    await page.mouse.move(marqueeStartX, marqueeStartY);
    await page.mouse.down();
    await page.mouse.move(marqueeEndX, marqueeEndY, { steps: 12 });
    // 校验框选过程中出现半透明选框
    await expect(page.getByTestId('marquee-box')).toBeVisible();
    await page.mouse.up();

    // 若因容器间隙差异未精确命中 >=2 张，则用 Mod+Click 补齐
    const initialSelectedCount = await srcBlock
      .locator('[data-testid="site-card"][data-selected="true"]')
      .count();
    if (initialSelectedCount < 2) {
      await srcBlock.getByTestId('site-card').nth(0).click({ modifiers: [MOD_KEY] });
      await srcBlock.getByTestId('site-card').nth(1).click({ modifiers: [MOD_KEY] });
    }

    const batchBar = page.getByTestId('batch-toolbar');
    await expect(batchBar).toBeVisible();
    const selectedIds = await srcBlock
      .locator('[data-testid="site-card"][data-selected="true"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-site-id')!));
    expect(selectedIds.length).toBeGreaterThanOrEqual(2);

    // 2) 拖动任意一张已选卡片至右侧目标分组，中途校验 DragOverlay 计数徽章
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
    await page.waitForTimeout(200);
    const dragAnchor = srcBlock
      .locator('[data-testid="site-card"][data-selected="true"]')
      .first();
    const targetCard = dstBlock.getByTestId('site-card').first();

    const anchorBox = (await dragAnchor.boundingBox())!;
    const dstBox = (await targetCard.boundingBox())!;

    await page.mouse.move(anchorBox.x + anchorBox.width / 2, anchorBox.y + anchorBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(anchorBox.x + anchorBox.width / 2 + 12, anchorBox.y + 10, { steps: 4 });
    await page.waitForTimeout(80);
    await expect(page.getByTestId('drag-overlay-badge')).toContainText(
      String(selectedIds.length)
    );

    await page.mouse.move(dstBox.x + dstBox.width * 0.25, dstBox.y + dstBox.height * 0.5, {
      steps: 20,
    });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(250);

    // 校验所有选中项一次性移入目标分类且保持相对顺序
    await expandAllSubgroups(page, srcBlock);
    await expandAllSubgroups(page, dstBlock);
    await waitForBlocksSettled(page, srcBlock, dstBlock);
    const srcAfter = await getCardIdsInBlock(srcBlock);
    const dstAfter = await getCardIdsInBlock(dstBlock);
    expect(srcAfter.length).toBe(srcBefore.length - selectedIds.length);
    expect(dstAfter.length).toBe(dstBefore.length + selectedIds.length);
    for (const id of selectedIds) {
      expect(dstAfter).toContain(id);
    }

    // 3) 仅按一次 Cmd/Ctrl + Z，全部批量移动必须原子撤销（不可拆分多步）
    await page.keyboard.press(`${MOD_KEY}+z`);
    // 撤销后按展开态读数再比对（与上面两次计数同一口径）
    await expandAllSubgroups(page, srcBlock);
    await expandAllSubgroups(page, dstBlock);
    await waitForBlocksSettled(page, srcBlock, dstBlock);
    await expect.poll(() => getCardIdsInBlock(srcBlock)).toEqual(srcBefore);
    await expect.poll(() => getCardIdsInBlock(dstBlock)).toEqual(dstBefore);
  });

  test('3.4 插件包导出、XSS 恶意协议拦截、覆盖/追加双模式导入与本地市场联动 @desktop-only', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await enterDiyMode(page);

    const block = page.getByTestId('layout-block').first();

    // 准备一个含 2x2 异形卡 + 微型文件夹的定制画布
    const firstCard = block.getByTestId('site-card').nth(0);
    await firstCard.hover();
    await firstCard.getByTestId('card-span-2x2').click();
    await dragAndHoverToMerge(
      page,
      block.getByTestId('site-card').nth(1),
      block.getByTestId('site-card').nth(2),
      520
    );

    // 1) 打开打包弹窗：保存至本地插件精选 + 导出 JSON 文件
    await page.getByTestId('diy-btn-pack').click();
    await page.getByTestId('pack-save-local-btn').click();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('pack-export-btn').click(),
    ]);
    const downloadPath = await download.path();
    expect(downloadPath).not.toBeNull();

    const exportedRaw = fs.readFileSync(downloadPath!, 'utf-8');
    const exportedPack = JSON.parse(exportedRaw);
    expect(exportedPack.packSchemaVersion).toBe(2);
    expect(exportedPack.meta?.stats?.folderCount).toBeGreaterThanOrEqual(1);
    expect(exportedPack.meta?.stats?.bentoCardCount).toBeGreaterThanOrEqual(1);

    // 2) XSS 安全红线验证：向插件包注入 javascript: 恶意链接，必须拦截拒绝导入
    const maliciousPack = structuredClone(exportedPack);
    maliciousPack.inlineCustomSites = {
      'evil-site': {
        title: 'XSS Probe',
        url: 'javascript:alert(document.cookie)',
      },
    };
    await page.getByTestId('pack-import-textarea').fill(JSON.stringify(maliciousPack));
    await page.getByTestId('pack-import-overwrite').click();

    await expect(page.getByTestId('pack-import-error')).toBeVisible();
    const hasEvilHref = await page.locator('a[href^="javascript:"]').count();
    expect(hasEvilHref).toBe(0);

    // 3) 干净环境下验证「覆盖应用」完整复现异形卡与文件夹（保留本地插件库 Key）
    await page.evaluate((key) => localStorage.removeItem(key), LAYOUT_STORAGE_KEY);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await enterDiyMode(page);

    const blocksBeforeOverwrite = await page.getByTestId('layout-block').count();
    await page.getByTestId('diy-btn-pack').click();
    await page.getByTestId('pack-import-textarea').fill(exportedRaw);
    await page.getByTestId('pack-import-overwrite').click();

    await expect(page.locator('[data-testid="site-card"][data-span="2x2"]')).toHaveCount(1);
    await expect(page.getByTestId('site-folder')).toHaveCount(1);

    // 4) 验证「追加合并」会重映射 ID 并增加区块数量，不破坏现有画布
    const countBeforeAppend = await page.getByTestId('layout-block').count();
    await page.getByTestId('diy-btn-pack').click();
    await page.getByTestId('pack-import-textarea').fill(exportedRaw);
    await page.getByTestId('pack-import-append').click();

    await expect
      .poll(() => page.getByTestId('layout-block').count(), { timeout: 10_000 })
      .toBeGreaterThan(countBeforeAppend);
    expect(blocksBeforeOverwrite).toBeGreaterThan(0);

    // 5) 验证刚才保存的本地创作包已出现在「插件精选」市场列表中
    await page.getByTestId('diy-btn-done').click();
    await expect(page.getByTestId('plugin-market-item').first()).toBeVisible();
  });
});
