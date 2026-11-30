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

test.describe('DEBUG mobile drag probe', () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
  });

  test('debug 1.1-mobile probe', async ({ page }) => {
    page.on('console', (msg) => {
      const t = msg.text();
      if (t.startsWith('[DIY-DBG')) console.log('PAGE_CONSOLE ' + t);
    });
    page.on('pageerror', (err) => console.log('PAGE_ERROR ' + String(err)));
    await enterDiyMode(page);
    await page.evaluate(() => {
      (window as unknown as { __DIY_DBG__?: boolean }).__DIY_DBG__ = true;
    });
    const firstBlock = page.getByTestId('layout-block').first();
    const initialOrder = await getCardIdsInBlock(firstBlock);
    const probeBefore = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="layout-block"]');
      return {
        blockId: b?.getAttribute('data-block-id'),
        type: b?.getAttribute('data-bento-block-type'),
        w: b?.getAttribute('data-bento-w'),
        viewport: { w: window.innerWidth, h: window.innerHeight },
        cards: Array.from(b?.querySelectorAll('[data-testid="site-card"]') ?? []).map((c) => ({
          id: c.getAttribute('data-site-id'),
          container: (c.closest('[data-diy-container]')?.getAttribute('data-diy-container') ?? (c as HTMLElement).getAttribute('data-diy-container')),
          rect: (() => { const r = (c as HTMLElement).getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })(),
        })),
        toggles: Array.from(b?.querySelectorAll('[data-group-toggle]') ?? []).map((t) => t.getAttribute('data-group-toggle') + ':' + (t.textContent || '').trim()),
        grids: Array.from(b?.querySelectorAll('[data-nav-grid]') ?? []).map((g) => (g as HTMLElement).getAttribute('data-grid-cols')),
      };
    });
    console.log('PROBE_BEFORE ' + JSON.stringify({ initialOrder, probeBefore }, null, 1));

    const card0 = firstBlock.getByTestId('site-card').nth(0);
    const card2 = firstBlock.getByTestId('site-card').nth(2);
    await smoothDragTo(page, card0, card2, { targetPosition: { xRatio: 0.8, yRatio: 0.5 } });

    const reordered = await getCardIdsInBlock(firstBlock);
    const probeAfter = await page.evaluate((draggedId) => {
      const raw = localStorage.getItem('navhub_home_diy_config_v3');
      const cfg = raw ? JSON.parse(raw) : null;
      return {
        override: cfg?.siteCategoryOverrides?.[draggedId],
        siteOrder: cfg?.siteOrderByCategory,
        blockOverrideKeys: cfg?.workspaceLayoutV2?.blockOverrides ? Object.keys(cfg.workspaceLayoutV2.blockOverrides) : null,
        inDomAnywhere: document.querySelectorAll(`[data-site-id="${draggedId}"]`).length,
      };
    }, initialOrder[0]);
    console.log('PROBE_AFTER ' + JSON.stringify({ initialOrder, reordered, probeAfter }, null, 1));
    expect(true).toBe(true);
  });
});
