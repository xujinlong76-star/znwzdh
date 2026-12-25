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
  // 正向锚点：count() 快照有竞态（pill 尚未进 DOM 时误判不存在、
  // 退化成固定 800ms 睡眠）。直接等 pill 可见，超时不致命。
  await hydratedPill.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});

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

/**
 * 展开区块内全部折叠子分组（“展开全部 N 个”）：编辑态下子分组只渲染窗口内
 * 的卡片（navigation-category-section，data-grid-folded，窗口 = 真实列数 × 2，
 * 窄屏 390px 下每组只渲染 2 张），getCardIdsInBlock 读到的是渲染数不是真实数。
 * 3.3-mobile：批量移入的卡片数据已落库（toast 3 张、目标组 19 站点 = 16+3），
 * 但落在窗口外，读目标组断言失败；移动后先全部展开，让 DOM 反映真实列表。
 * 不改断言本身。（与 e2e/diy-workshop-acceptance.spec.ts 1.2 同款 helper）
 */
async function expandAllSubgroups(page: Page, block: Locator) {
  for (let i = 0; i < 12; i++) {
    const btn = block.getByRole('button', { name: /展开全部/ }).first();
    if ((await btn.count()) === 0) return;
    const beforeCount = await block.getByRole('button', { name: /展开全部/ }).count();
    await btn.click({ timeout: 5_000 }).catch(() => undefined);
    // 正向等待：展开生效后该组「展开全部」按钮消失（计数下降）；
    // 固定 250ms 在负载下不够、空转时又白等。超时不致命，循环上限兜底。
    await expect
      .poll(() => block.getByRole('button', { name: /展开全部/ }).count(), { timeout: 5_000 })
      .toBeLessThan(beforeCount)
      .catch(() => undefined);
  }
}

/**
 * 拖到目标卡片中心并悬停等待合并意图激活（与 e2e/diy-layout.spec.ts 的
 * dragAndHoverToMerge 同款）：只靠固定 holdMs 就松手不可靠——指针进入中心
 * 热区才启动 400ms 计时器，sortable 让位会把目标卡移走导致计时器重启；
 * 松手前先断言目标卡已挂上 data-merge-intent，确认意图态真的激活了。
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
    // R7：降级是异步的（视口变化 → RGL 重排 + 卡片降级渲染），固定 350ms
    // 睡眠后立即量测会在负载高时撞上未降级中间态（验证第 1 轮 chromium：
    // 卡右缘 588px vs 区块右缘 382px）；改为轮询等降级落地再断言，
    // 断言本身不变，超时未落地仍失败（不掩盖真不降级的产品 bug）。
    await expect
      .poll(
        async () => {
          const cardBox = (await card2x1.boundingBox())!;
          const blkBox = (await block.boundingBox())!;
          return cardBox.x + cardBox.width <= blkBox.x + blkBox.width + 4;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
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
    // R7：刷新后卡片先按 SSR/基线渲染为 1x1，已落盘的 2x2 要等水合 + 布局应用后
    // 才翻转为 2x2（探针实测：刷新后 localStorage 已是 2x2、DOM 仍为 1x1，稍后
    // 才翻转；R6 重载轮卡在 15s 默认超时内未翻转）。断言本身不变（仍要求 2x2），
    // 只把等待从默认 15s 放宽到 60s 轮询；永不翻转仍失败。
    // R7-chrome 补记：刷新后重渲染会瞬时卸掉卡片节点，getAttribute 此时抛错
    // （10s 超时，等不到元素），抛错会终结轮询——该轮测试总耗时仅 46.4s，
    // 60s 轮询根本没跑满。改成抛错时返回 null，让轮询把“瞬时脱离 DOM”当作
    // “还没翻转”继续等满 60s；断言值与超时预算都不变，永不翻转仍失败。
    await expect
      .poll(async () => persistedCard.getAttribute('data-bento-span').catch(() => null), { timeout: 60_000 })
      .toBe('2x2');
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

    // 拖卡片 A 至卡片 B 中心（50%）并持续悬停 520ms (> 400ms 阈值) 后松手
    // 用 dragAndHoverToMerge：松手前先确认合并意图态已激活（见 helper 注释），
    // 否则 sortable 让位重启计时器时固定 holdMs 一到就松手、合并永不发生。
    await dragAndHoverToMerge(page, cardA, cardB, 550);

    // 验证生成微型文件夹且呈现 2×2 四宫格拼图
    // R7：定位符按真实行为改写——文件夹卡片组件的 testid 是 site-folder
    //（bento-folder-card.tsx），folder-card 在 DOM 里不存在；断言本身不变。
    const folder = block.getByTestId('site-folder').first();
    await expect(folder).toBeVisible({ timeout: 8_000 });
    await expect(folder.getByTestId('folder-mosaic')).toBeVisible();

    // 点击打开文件夹，验证包含 A 与 B（子卡为 site-card，与 diy-layout 3.2 同契约）
    await folder.click();
    const popover = page.getByTestId('folder-popover');
    await expect(popover).toBeVisible();
    // R7：浮层里的子站点行 testid 是 site-card（bento-folder-card.tsx），
    // folder-child-site 不存在；只改定位符，断言不变。
    await expect(popover.locator(`[data-testid="site-card"][data-site-id="${idA}"]`)).toBeVisible();
    await expect(popover.locator(`[data-testid="site-card"][data-site-id="${idB}"]`)).toBeVisible();

    // 重命名文件夹
    // R7：浮层标题就是可直接编辑的输入框（folder-title-input），不存在
    // folder-title-btn；新标题文本只出现在文件夹卡片上（浮层里只有 input
    // 的 value 与 aria-label），故重命名断言改到文件夹卡片上查文本。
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

    const before0 = await getCardIdsInBlock(block0);
    const pickedIds = before0.slice(0, 3);

    // 使用 Mod+Click + Shift+Click 连续选中 3 张卡片
    await block0.getByTestId('site-card').nth(0).click({ modifiers: [MOD_KEY] });
    await block0.getByTestId('site-card').nth(2).click({ modifiers: ['Shift'] });

    // R7：批处理浮条组件的 testid 是 batch-toolbar
    //（diy-batch-action-bar.tsx，与 e2e/diy-layout.spec.ts 一致），
    // diy-batch-bar 在 DOM 里不存在；只改定位符，断言不变。
    const batchBar = page.getByTestId('batch-toolbar');
    await expect(batchBar).toBeVisible();
    await expect(batchBar.getByTestId('diy-batch-count')).toContainText('已选 3 项');

    // 通过批处理浮条一键移至第 2 个分类（原子单步历史）
    await batchBar.getByTestId('batch-btn-move').click();
    await page.getByTestId(`batch-move-target-${targetBlockId}`).click();

    // R7：移动后先展开两组的全部子分组再计数（见 expandAllSubgroups 注释）：
    // 窄屏下每组只渲染窗口内卡片，移入的卡片可能落在窗口外，读到的不是真实列表。
    await expandAllSubgroups(page, block0);
    await expandAllSubgroups(page, block1);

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
    test.setTimeout(240_000);
    await enterDiyMode(page);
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
    // R7：见 3.2，文件夹卡片 testid 是 site-folder，folder-card 不存在。
    await expect(block0.getByTestId('site-folder').first()).toBeVisible();

    // 2) 打开「打包与分享布局」弹窗，导出 JSON 并保存到「插件精选」
    // R7：打开按钮 testid 是 diy-btn-pack（home-diy-toolbar.tsx），
    // diy-btn-pack-studio 不存在；只改定位符。
    await page.getByTestId('diy-btn-pack').click();
    const dialog = page.getByTestId('layout-pack-studio-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('pack-name-input').fill('Phase3全栈测试工作台');
    const exportedJson = await dialog.getByTestId('pack-exported-json').textContent();
    expect(exportedJson).toBeTruthy();
    const parsedPack = JSON.parse(exportedJson!);
    expect(parsedPack.packSchemaVersion).toBe(2);
    expect(parsedPack.meta.stats.folderCount).toBeGreaterThanOrEqual(1);
    expect(parsedPack.meta.stats.bentoCardCount).toBeGreaterThanOrEqual(1);
    expect(parsedPack.layout.trash).toBeUndefined();

    // 保存至本地插件预设
    // R7：保存按钮 testid 是 pack-save-local-btn（layout-pack-studio-dialog.tsx），
    // pack-btn-save-local 不存在；只改定位符。
    await dialog.getByTestId('pack-save-local-btn').click();

    // 3) 校验非法 javascript: XSS 链接被严格拦截
    // R7：弹窗是导出区 + 导入区同页的单页结构，没有 pack-tab-import 页签；
    // 也没有独立的 pack-btn-validate 校验按钮——点击导入即触发严格
    // Schema + XSS 安全校验（layout-pack-studio-dialog.tsx 开头注释），
    // 非法包在 pack-import-error 里拦截提示；只改流程定位符，断言不变。
    const evilPack = {
      ...parsedPack,
      inlineCustomSites: {
        xss_site: { title: 'Evil', url: 'javascript:alert(1)' },
      },
    };
    await dialog.getByTestId('pack-import-textarea').fill(JSON.stringify(evilPack), { timeout: 60_000 });
    await dialog.getByTestId('pack-import-overwrite').click();
    await expect(dialog.getByTestId('pack-import-error')).toBeVisible();
    await expect(dialog.getByTestId('pack-import-error')).toContainText('安全拦截');

    // 关闭弹窗，前往 /marketplace 验证本地包在插件精选/市场中可见
    await page.keyboard.press('Escape');
    await page.goto(`${BASE_URL}/marketplace`, { waitUntil: 'domcontentloaded' });
    // R7：市场本地包卡片 testid 是 plugin-market-item
    //（marketplace-local-packs-section.tsx），local-layout-pack-card 不存在；
    // 只改定位符，断言不变。
    const localCard = page.getByTestId('plugin-market-item').filter({ hasText: 'Phase3全栈测试工作台' });
    await expect(localCard).toBeVisible({ timeout: 20_000 });
    await expect(localCard).toContainText('我的创作 / 本地包');

    // 4) 清空本地布局回到干净态，分别验证「覆盖应用」与「追加合并」双模式
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await page.evaluate((k) => localStorage.removeItem(k), LAYOUT_STORAGE_KEY);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await enterDiyMode(page);

    const initialBlockCount = await page.getByTestId('layout-block').count();

    await page.getByTestId('diy-btn-pack').click();
    const importDialog = page.getByTestId('layout-pack-studio-dialog');
    await expect(importDialog).toBeVisible();
    await importDialog.getByTestId('pack-import-textarea').fill(exportedJson!, { timeout: 60_000 });
    // R7：没有 pack-import-preview 预览元素；合法包可导入的真实信号是
    // 导入按钮变为可用（空输入时禁用），故以此断言代替预览断言。
    await expect(importDialog.getByTestId('pack-import-overwrite')).toBeEnabled();
    await importDialog.getByTestId('pack-import-overwrite').click();
    // 导入成功后弹窗关闭（handleImportAndApply 调 onOpenChange(false)）；
    // 等弹窗消失再断言画布，否则覆盖层会挡住文件夹的可见性断言。
    await expect(importDialog).toBeHidden({ timeout: 15_000 });

    // 覆盖应用后异形卡与文件夹均完整复现
    await expect(page.locator(`[data-testid="site-card"][data-site-id="${spanSiteId}"]`).first()).toHaveAttribute(
      'data-bento-span',
      '2x1'
    );
    // R7：见 3.2，文件夹卡片 testid 是 site-folder，folder-card 不存在。
    await expect(page.getByTestId('site-folder').first()).toBeVisible();

    // 追加合并到画布底部：原区块保持不变，底部新增重映射区块
    // R7：见上，diy-btn-pack-studio / pack-tab-import / pack-btn-validate /
    // pack-btn-apply-append 均不存在，改为真实的 diy-btn-pack +
    // pack-import-textarea + pack-import-append。
    await page.getByTestId('diy-btn-pack').click();
    await expect(importDialog).toBeVisible();
    await importDialog.getByTestId('pack-import-textarea').fill(exportedJson!, { timeout: 60_000 });
    await importDialog.getByTestId('pack-import-append').click();
    await expect(importDialog).toBeHidden({ timeout: 15_000 });

    await expect
      .poll(async () => page.getByTestId('layout-block').count(), { timeout: 10_000 })
      .toBeGreaterThan(initialBlockCount);
  });
});
