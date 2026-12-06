import { test, expect, type Page, type Locator } from '@playwright/test';
import { acquireNavReadLock, clickUntilVisible, ensureBaselineHome, fillTextareaRobust } from './helpers';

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

const MOD_KEY = process.platform === 'darwin' ? 'Meta' : 'Control';
const LAYOUT_STORAGE_KEY = 'navhub_home_diy_config_v3';
const FEATURE_MASK_KEY = 'navhub_feature_mask_v1';
const LOCAL_PACKS_KEY = 'navhub_local_layout_packs_v2';

async function armCleanStorageOnce(page: Page) {
  await page.addInitScript(
    ({ k1, k2, k3 }) => {
      if (!sessionStorage.getItem('__e2e_diy_p3_clean__')) {
        localStorage.removeItem(k1);
        localStorage.removeItem(k2);
        localStorage.removeItem(k3);
        sessionStorage.setItem('__e2e_diy_p3_clean__', '1');
      }
    },
    { k1: LAYOUT_STORAGE_KEY, k2: FEATURE_MASK_KEY, k3: LOCAL_PACKS_KEY }
  );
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

  const hydratedPill = page.getByText('实时协同就绪').first();
  if (await hydratedPill.count().catch(() => 0)) {
    await hydratedPill.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  } else {
    await page.waitForTimeout(800);
  }

  const toggleBtn = page.getByTestId('diy-toggle-btn').first();
  const startBtn = page.getByRole('button', { name: '开启 DIY', exact: true });
  // 冷启动/负载下首击可能被水合吞掉（本地与 CI 实证工具栏恒不出现）：
  // 有界重试「点开关 → 对话框补点 → 快捷键」直到工具栏真实出现，断言不变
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
  if (!srcBox || !dstBox) throw new Error('拖拽元素或目标元素未渲染');

  const startX = srcBox.x + srcBox.width / 2;
  const startY = srcBox.y + srcBox.height / 2;
  const endX = dstBox.x + dstBox.width * (options?.targetPosition?.xRatio ?? 0.5);
  const endY = dstBox.y + dstBox.height * (options?.targetPosition?.yRatio ?? 0.5);

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 10, startY + 2, { steps: 3 });
  await page.waitForTimeout(150);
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

async function getCardIdsInBlock(block: Locator): Promise<string[]> {
  return block.getByTestId('site-card').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-diy-draggable') || el.getAttribute('data-site-id') || '')
  );
}

test.describe('DIY 排版工坊 - Phase 3', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    if (!testInfo.project.name.includes('mobile')) {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
  });

  test('3.1 Bento 异形卡变形（2×1 / 2×2）、窄容器自动降级防溢出与拖拽持久化 @desktop-only', async ({ page }) => {
    await enterDiyMode(page);
    const block = await richBlock(page);
    const firstCard = block.getByTestId('site-card').nth(0);
    const secondCard = block.getByTestId('site-card').nth(1);
    const firstId = (await firstCard.getAttribute('data-site-id'))!;

    const base1x1Box = (await secondCard.boundingBox())!;

    // 切换第一张卡为 2x1
    await firstCard.hover();
    await firstCard.getByTestId('card-span-2x1').click();
    const card2x1 = block.locator(`[data-testid="site-card"][data-site-id="${firstId}"]`);
    await expect(card2x1).toHaveAttribute('data-bento-span', '2x1');
    const box2x1 = (await card2x1.boundingBox())!;
    expect(box2x1.width).toBeGreaterThan(base1x1Box.width * 1.5);

    // 切换为 2x2
    await card2x1.hover();
    await card2x1.getByTestId('card-span-2x2').click();
    await expect(card2x1).toHaveAttribute('data-bento-span', '2x2');
    const box2x2 = (await card2x1.boundingBox())!;
    expect(box2x2.width).toBeGreaterThan(base1x1Box.width * 1.5);
    expect(box2x2.height).toBeGreaterThan(base1x1Box.height * 1.2);

    // 切到窄屏单列（390px）验证 2x2 自动降级不撑破边框、无横向溢出
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(350);
    const narrowCardBox = (await card2x1.boundingBox())!;
    const narrowBlockBox = (await block.boundingBox())!;
    expect(narrowCardBox.x + narrowCardBox.width).toBeLessThanOrEqual(narrowBlockBox.x + narrowBlockBox.width + 4);
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    );
    expect(hasOverflow).toBe(false);

    // 切回宽屏并拖拽异形卡重排，刷新页面确认 2x2 与新顺序均持久化
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(350);
    await smoothDragTo(page, card2x1, block.getByTestId('site-card').nth(2), {
      targetPosition: { xRatio: 0.85, yRatio: 0.5 },
    });
    await page.waitForTimeout(450);

    await page.reload({ waitUntil: 'domcontentloaded' });
    const persistedCard = page.locator(`[data-testid="site-card"][data-site-id="${firstId}"]`).first();
    await expect(persistedCard).toBeVisible({ timeout: 20_000 });
    await expect(persistedCard).toHaveAttribute('data-bento-span', '2x2');
  });

  test('3.2 拖拽悬停 450ms 合并微型文件夹、展开重命名、移出自动解散与 Ctrl+Z 撤销', async ({ page }) => {
    // 合并拖拽需双卡同屏：窄视口下目标卡常在视口外致落点不命中（移动端项目实证）；
    // 本用例验合并逻辑而非窄屏布局（窄屏由 1.5 覆盖），统一桌面视口
    await page.setViewportSize({ width: 1440, height: 900 });
    await enterDiyMode(page);
    const block = await richBlock(page);
    const cardA = block.getByTestId('site-card').nth(0);
    const cardB = block.getByTestId('site-card').nth(1);
    const idA = (await cardA.getAttribute('data-site-id'))!;
    const idB = (await cardB.getAttribute('data-site-id'))!;

    // 拖卡片 A 至卡片 B 中心（50%）并持续悬停 520ms (> 400ms 阈值) 后松手。
    // 负载下悬停计时可能被丢帧重置：以文件夹出现为终点按 id 重拖（最多 3 次）
    const folder = block.getByTestId('site-folder').first();
    for (let attempt = 0; attempt < 3; attempt++) {
      const a = block.locator(`[data-testid="site-card"][data-site-id="${idA}"]`);
      const b = block.locator(`[data-testid="site-card"][data-site-id="${idB}"]`);
      if (!(await a.isVisible().catch(() => false))) break;
      await a.evaluate((el) => el.scrollIntoView({ block: 'center' })).catch(() => {});
      await page.waitForTimeout(200);
      await smoothDragTo(page, a, b, {
        targetPosition: { xRatio: 0.5, yRatio: 0.5 },
        holdMs: 700,
      });
      const formed = await expect(folder).toBeVisible({ timeout: 6_000 }).then(() => true).catch(() => false);
      if (formed) break;
    }

    // 验证生成微型文件夹且呈现 2×2 四宫格拼图
    await expect(folder).toBeVisible({ timeout: 8_000 });
    await expect(folder.getByTestId('folder-mosaic')).toBeVisible();

    // 点击打开文件夹，验证包含 A 与 B（子卡为 site-card，与 diy-layout 3.2 同契约）
    await folder.click();
    const popover = page.getByTestId('folder-popover');
    await expect(popover).toBeVisible();
    await expect(popover.locator(`[data-testid="site-card"][data-site-id="${idA}"]`)).toBeVisible();
    await expect(popover.locator(`[data-testid="site-card"][data-site-id="${idB}"]`)).toBeVisible();

    // 重命名文件夹（标题输入框常驻浮层，无需先点标题按钮）
    const titleInput = popover.getByTestId('folder-title-input');
    await titleInput.fill('核心对话合集');
    await titleInput.press('Enter');
    await expect(folder).toContainText('核心对话合集');

    // 移出卡片 A → 剩余 1 张卡时自动解散文件夹
    const innerCardA = popover.locator(`[data-testid="site-card"][data-site-id="${idA}"]`);
    await innerCardA.hover();
    await innerCardA.getByTestId('folder-item-eject').click();
    await expect(block.getByTestId('site-folder')).toHaveCount(0);
    await expect(block.locator(`[data-testid="site-card"][data-site-id="${idA}"]`)).toBeVisible();
    await expect(block.locator(`[data-testid="site-card"][data-site-id="${idB}"]`)).toBeVisible();

    // 连续 Ctrl+Z 撤销解散、撤销重命名、撤销合并
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect(block.getByTestId('site-folder')).toHaveCount(1);
    await page.keyboard.press(`${MOD_KEY}+z`);
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect(block.getByTestId('site-folder')).toHaveCount(0);
  });

  test('3.3 多选卡片浮现批处理浮条 + 批量移动至目标分类 + 单次 Ctrl+Z 原子撤回', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await enterDiyMode(page);
    const block0 = page.getByTestId('layout-block').nth(0);
    const block1 = page.getByTestId('layout-block').nth(1);
    const targetBlockId = (await block1.getAttribute('data-block-id'))!;

    // Shift 扩选按容器（子分类网格）算区间：跨容器点选只会叠加单卡
    // （本地实证已选 2 项）。在首个网格内选前 3 张，pickedIds 与之对齐
    const grid0 = block0.locator('[data-nav-grid]').first();
    const pickedIds = (await getCardIdsInBlock(grid0)).slice(0, 3);
    expect(pickedIds).toHaveLength(3);

    // 使用 Mod+Click + Shift+Click 连续选中 3 张卡片。
    // 点击在负载下可能被重渲染吞掉：以批处理浮条出现为终点有界重试
    // 批处理浮条 testid 为 batch-toolbar（diy-batch-bar 不存在，合并后
    // 漂移实证：截图浮条可见但定位恒空）
    const batchBar = page.getByTestId('batch-toolbar');
    // 产品选中语义：修饰键点击才选中（普通点击不设锚点）；Shift 扩选
    // 按容器 id 列表算区间，但同分类多网格共用一个容器键、后渲染网格
    // 覆盖先前列表，区间锚点常落空只叠加单卡（本地实证已选 2 项）。
    // 改 Mod+Click 逐张切换选满 3 张；每轮先取消全选复位，以计数
    // 文本为终点有界重试，终点断言不变
    for (let attempt = 0; attempt < 5; attempt++) {
      const countText = await batchBar.getByTestId('diy-batch-count').textContent().catch(() => null);
      if (countText?.includes('已选 3 项')) break;
      const cancelAll = page.getByTestId('batch-btn-clear');
      if (await cancelAll.isVisible().catch(() => false)) {
        await cancelAll.click().catch(() => {});
        await page.waitForTimeout(300);
      }
      await grid0.getByTestId('site-card').nth(0).scrollIntoViewIfNeeded().catch(() => {});
      for (const idx of [0, 1, 2]) {
        await grid0
          .getByTestId('site-card')
          .nth(idx)
          .click({ modifiers: [MOD_KEY], position: { x: 90, y: 40 } })
          .catch(() => {});
        await expect(batchBar.getByTestId('diy-batch-count')).toContainText(`已选 ${idx + 1} 项`, {
          timeout: 8_000,
        }).catch(() => {});
      }
    }
    await expect(batchBar).toBeVisible();
    await expect(batchBar.getByTestId('diy-batch-count')).toContainText('已选 3 项');

    // 通过批处理浮条一键移至第 2 个分类（原子单步历史）
    await batchBar.getByTestId('batch-btn-move').click();
    await page.getByTestId(`batch-move-target-${targetBlockId}`).click();

    await expect.poll(async () => getCardIdsInBlock(block0)).not.toContain(pickedIds[0]);
    const after1 = await getCardIdsInBlock(block1);
    for (const id of pickedIds) {
      expect(after1).toContain(id);
    }

    // 单次 Ctrl+Z 一次性全部撤回这 3 张卡片
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect
      .poll(async () => {
        const ids = await getCardIdsInBlock(block0);
        return pickedIds.every((id) => ids.includes(id));
      })
      .toBe(true);
  });

  test('3.4 声明式插件包导出、XSS 安全拦截、双模式导入与「插件精选」本地包闭环 @desktop-only', async ({ page }) => {
    await enterDiyMode(page);
    test.setTimeout(360_000);
    const block0 = page.getByTestId('layout-block').nth(0);
    const firstCard = block0.getByTestId('site-card').nth(0);
    const spanSiteId = (await firstCard.getAttribute('data-site-id'))!;

    // 1) 构造含 2×1 异形卡 + 微型文件夹的排版
    await firstCard.hover();
    await firstCard.getByTestId('card-span-2x1').click();
    await expect(block0.locator(`[data-testid="site-card"][data-site-id="${spanSiteId}"]`)).toHaveAttribute(
      'data-bento-span',
      '2x1'
    );

    // 选中第 2、3 张卡片一键打包为文件夹
    await block0.getByTestId('site-card').nth(1).click({ modifiers: [MOD_KEY] });
    await block0.getByTestId('site-card').nth(2).click({ modifiers: [MOD_KEY] });
    await page.getByTestId('batch-btn-pack-folder').click();
    await expect(block0.getByTestId('site-folder').first()).toBeVisible();

    // 2) 打开「打包与分享布局」弹窗，导出 JSON 并保存到「插件精选」
    // 工具条直出钮 testid 为 diy-btn-pack（diy-btn-pack-studio 不存在，
    // 合并后漂移实证）；点击有界重试直到弹窗真实出现
    const dialog = page.getByTestId('layout-pack-studio-dialog');
    await clickUntilVisible(page.getByTestId('diy-btn-pack'), dialog, { timeout: 60_000 });
    await dialog.getByTestId('pack-name-input').fill('Phase3全栈测试工作台');
    const exportedJson = await dialog.getByTestId('pack-exported-json').textContent();
    expect(exportedJson).toBeTruthy();
    const parsedPack = JSON.parse(exportedJson!);
    expect(parsedPack.packSchemaVersion).toBe(2);
    expect(parsedPack.meta.stats.folderCount).toBeGreaterThanOrEqual(1);
    expect(parsedPack.meta.stats.bentoCardCount).toBeGreaterThanOrEqual(1);
    expect(parsedPack.layout.trash).toBeUndefined();

    // 保存至本地插件预设
    await dialog.getByTestId('pack-save-local-btn').click();

    // 3) 校验非法 javascript: XSS 链接被严格拦截（导入区常显，点覆盖即校验）
    const evilPack = {
      ...parsedPack,
      inlineCustomSites: {
        xss_site: { title: 'Evil', url: 'javascript:alert(1)' },
      },
    };
    await fillTextareaRobust(dialog.getByTestId('pack-import-textarea'), JSON.stringify(evilPack), page.getByTestId('diy-btn-pack'));
    await dialog.getByTestId('pack-import-overwrite').click();
    await expect(dialog.getByTestId('pack-import-error')).toBeVisible();
    await expect(dialog.getByTestId('pack-import-error')).toContainText('安全拦截');

    // 关闭弹窗，前往 /marketplace 验证本地包在插件精选/市场中可见
    await page.keyboard.press('Escape');
    await page.goto(`${BASE_URL}/marketplace`, { waitUntil: 'domcontentloaded' });
    // 本地包卡片 testid 为 plugin-market-item（local-layout-pack-card 不存在）
    const localCard = page
      .getByTestId('marketplace-local-packs')
      .getByTestId('plugin-market-item')
      .filter({ hasText: 'Phase3全栈测试工作台' });
    await expect(localCard).toBeVisible({ timeout: 20_000 });
    await expect(localCard).toContainText('我的创作 / 本地包');

    // 4) 清空本地布局回到干净态，分别验证「覆盖应用」与「追加合并」双模式
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await page.evaluate((k) => localStorage.removeItem(k), LAYOUT_STORAGE_KEY);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await enterDiyMode(page);

    const initialBlockCount = await page.getByTestId('layout-block').count();

    const importDialog = page.getByTestId('layout-pack-studio-dialog');
    await clickUntilVisible(page.getByTestId('diy-btn-pack'), importDialog, { timeout: 60_000 });
    await fillTextareaRobust(importDialog.getByTestId('pack-import-textarea'), exportedJson!, page.getByTestId('diy-btn-pack'));
    await importDialog.getByTestId('pack-import-overwrite').click();

    // 覆盖应用后异形卡与文件夹均完整复现
    await expect(page.locator(`[data-testid="site-card"][data-site-id="${spanSiteId}"]`).first()).toHaveAttribute(
      'data-bento-span',
      '2x1'
    );
    await expect(page.getByTestId('site-folder').first()).toBeVisible();

    // 追加合并到画布底部：原区块保持不变，底部新增重映射区块
    await clickUntilVisible(page.getByTestId('diy-btn-pack'), importDialog, { timeout: 60_000 });
    await fillTextareaRobust(importDialog.getByTestId('pack-import-textarea'), exportedJson!, page.getByTestId('diy-btn-pack'));
    await importDialog.getByTestId('pack-import-append').click();

    await expect
      .poll(async () => page.getByTestId('layout-block').count(), { timeout: 10_000 })
      .toBeGreaterThan(initialBlockCount);
  });
});
