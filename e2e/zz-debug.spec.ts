import { test, expect, type Page, type Locator } from '@playwright/test';

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:3240';
const MOD_KEY = process.platform === 'darwin' ? 'Meta' : 'Control';
const LAYOUT_STORAGE_KEY = 'navhub_home_diy_config_v3';
const FEATURE_MASK_KEY = 'navhub_feature_mask_v1';
const LOCAL_PACKS_KEY = 'navhub_local_layout_packs_v2';

async function smoothDragTo(page: Page, source: Locator, target: Locator, options?: { targetPosition?: { xRatio?: number; yRatio?: number }; steps?: number; holdMs?: number }) {
  await source.scrollIntoViewIfNeeded();
  const srcBox = await source.boundingBox();
  const dstBox = await target.boundingBox();
  if (!srcBox || !dstBox) throw new Error('boundingBox 为空');
  const startX = srcBox.x + srcBox.width / 2;
  const startY = srcBox.y + srcBox.height / 2;
  const endX = dstBox.x + dstBox.width * (options?.targetPosition?.xRatio ?? 0.5);
  const endY = dstBox.y + dstBox.height * (options?.targetPosition?.yRatio ?? 0.5);
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 10, startY + 2, { steps: 3 });
  await page.waitForTimeout(80);
  await page.mouse.move(endX, endY, { steps: options?.steps ?? 18 });
  await page.waitForTimeout(options?.holdMs ?? 150);
  await page.mouse.up();
  await page.waitForTimeout(250);
}

async function smoothDragByDelta(page: Page, handle: Locator, deltaX: number, deltaY: number, steps = 16) {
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

async function armCleanStorageOnce(page: Page) {
  await page.addInitScript(
    ({ k1, k2, k3 }) => {
      if (!sessionStorage.getItem('__e2e_diy_layout_clean__')) {
        localStorage.removeItem(k1);
        localStorage.removeItem(k2);
        localStorage.removeItem(k3);
        sessionStorage.setItem('__e2e_diy_layout_clean__', '1');
      }
    },
    { k1: LAYOUT_STORAGE_KEY, k2: FEATURE_MASK_KEY, k3: LOCAL_PACKS_KEY },
  );
}

async function enterDiyMode(page: Page) {
  const toolbar = page.getByTestId('diy-toolbar');
  if (await toolbar.isVisible().catch(() => false)) return;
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
    if (winner === 'dialog') await startBtn.click();
    else if (winner === 'none') await page.keyboard.press(`${MOD_KEY}+e`);
  } else {
    await page.locator('body').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press(`${MOD_KEY}+e`);
  }
  await expect(toolbar).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-bento-canvas="rgl"]')).toBeVisible({ timeout: 20_000 });
}

async function getCardIdsInBlock(block: Locator): Promise<string[]> {
  return block.getByTestId('site-card').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-site-id') || el.textContent?.trim() || ''),
  );
}

async function arrangeFirstTwoSideBySide(page: Page) {
  const blockA = page.getByTestId('layout-block').nth(0);
  const blockB = page.getByTestId('layout-block').nth(1);
  await expect(blockA).toBeVisible({ timeout: 15_000 });
  await expect(blockB).toBeVisible({ timeout: 15_000 });
  const initialBoxA = (await blockA.boundingBox())!;
  const halfWidthDelta = -(initialBoxA.width * 0.5);
  await smoothDragByDelta(page, blockA.getByTestId('block-resize-e'), halfWidthDelta, 0);
  await expect.poll(async () => Number(await blockA.getAttribute('data-bento-w')), { timeout: 5_000 }).toBeLessThanOrEqual(7);
  await page.waitForTimeout(350);
  await blockB.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior }));
  await page.waitForTimeout(200);
  await smoothDragByDelta(page, blockB.getByTestId('block-resize-e'), halfWidthDelta, 0);
  await expect.poll(async () => Number(await blockB.getAttribute('data-bento-w')), { timeout: 5_000 }).toBeLessThanOrEqual(7);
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
      await smoothDragByDelta(page, handleB, targetRightX - (hBBox.x + hBBox.width / 2), targetTopY - (hBBox.y + hBBox.height / 2), 20);
      await page.waitForTimeout(250);
    }
    await page.getByTestId('diy-btn-outline').click();
    await expect(page.locator('[data-bento-canvas="rgl"]')).toHaveAttribute('data-bento-outline', 'false');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
    await page.waitForTimeout(450);
  }
}

test.describe('DEBUG drag probe', () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
  });

  test('debug 1.2 probe', async ({ page }) => {
    page.on('console', (msg) => {
      const t = msg.text();
      if (t.startsWith('[DIY-DBG')) console.log('PAGE_CONSOLE ' + t);
    });
    page.on('pageerror', (err) => console.log('PAGE_ERROR ' + String(err)));
    await enterDiyMode(page);
    await arrangeFirstTwoSideBySide(page);
    await page.evaluate(() => {
      (window as unknown as { __DIY_DBG__?: boolean }).__DIY_DBG__ = true;
    });
    const sourceBlock = page.getByTestId('layout-block').nth(0);
    const targetBlock = page.getByTestId('layout-block').nth(1);
    const srcBefore = await getCardIdsInBlock(sourceBlock);
    const dstBefore = await getCardIdsInBlock(targetBlock);
    const draggedSiteId = srcBefore[0];
    const probeBefore = await page.evaluate(() => {
      const blocks = Array.from(document.querySelectorAll('[data-testid="layout-block"]')).slice(0, 2).map((b) => ({
        blockId: b.getAttribute('data-block-id'),
        type: b.getAttribute('data-bento-block-type'),
        w: b.getAttribute('data-bento-w'),
        cards: Array.from(b.querySelectorAll('[data-testid="site-card"]')).map((c) => ({
          id: c.getAttribute('data-site-id'),
          container: (c.closest('[data-diy-container]')?.getAttribute('data-diy-container') ?? (c as HTMLElement).getAttribute('data-diy-container')),
          dndCard: c.getAttribute('data-dnd-card'),
        })),
        toggles: Array.from(b.querySelectorAll('[data-group-toggle]')).map((t) => t.getAttribute('data-group-toggle') + ':' + (t.textContent || '').trim()),
        grids: Array.from(b.querySelectorAll('[data-nav-grid]')).map((g) => (g as HTMLElement).getAttribute('data-grid-cols')),
      }));
      return blocks;
    });
    console.log('PROBE_BEFORE ' + JSON.stringify({ srcBefore, dstBefore, draggedSiteId, probeBefore }, null, 1));

    await smoothDragTo(page, sourceBlock.getByTestId('site-card').nth(0), targetBlock.getByTestId('site-card').nth(0), { targetPosition: { xRatio: 0.2, yRatio: 0.5 }, steps: 24 });

    const srcAfter = await getCardIdsInBlock(sourceBlock);
    const dstAfter = await getCardIdsInBlock(targetBlock);
    const toastVisible = await page.getByText('跨分类精准落位成功').count().catch(() => -1);
    const announcement = await page.locator('[role="status"]').textContent().catch(() => null);
    const probeAfter = await page.evaluate((draggedId) => {
      const raw = localStorage.getItem('navhub_home_diy_config_v3');
      const cfg = raw ? JSON.parse(raw) : null;
      const inDomAnywhere = document.querySelectorAll(`[data-site-id="${draggedId}"]`).length;
      const blocks = Array.from(document.querySelectorAll('[data-testid="layout-block"]')).slice(0, 2).map((b) => ({
        blockId: b.getAttribute('data-block-id'),
        cards: Array.from(b.querySelectorAll('[data-testid="site-card"]')).map((c) => c.getAttribute('data-site-id')),
        toggles: Array.from(b.querySelectorAll('[data-group-toggle]')).map((t) => t.getAttribute('data-group-toggle') + ':' + (t.textContent || '').trim()),
      }));
      return {
        override: cfg?.siteCategoryOverrides?.[draggedId],
        orderKeys: cfg?.siteOrderByCategory ? Object.keys(cfg.siteOrderByCategory) : null,
        siteOrder: cfg?.siteOrderByCategory,
        blockOverrideKeys: cfg?.workspaceLayoutV2?.blockOverrides ? Object.keys(cfg.workspaceLayoutV2.blockOverrides) : null,
        blockOverrides: cfg?.workspaceLayoutV2?.blockOverrides,
        inDomAnywhere,
        blocks,
      };
    }, draggedSiteId);
    console.log('PROBE_AFTER ' + JSON.stringify({ srcAfter, dstAfter, toastVisible, announcement, probeAfter }, null, 1));
    expect(true).toBe(true);
  });
});
