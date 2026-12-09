import { expect, test, type Page } from '@playwright/test';
import { acquireNavReadLock, ensureBaselineHome } from './helpers';
import { revealHomeSections } from './helpers';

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
 * 站点卡片的键盘模型（2026-10-24 改造后的运行级回归）。
 *
 * 模型：整卡只有一个 Tab 停留点（主链接）。
 *   - Space 打开速览；
 *   - → 进入卡片操作区，←/→ 切换，Esc 回到主链接；
 *   - Tab 从主链接直接到下一张卡（不会陷进 4 个操作按钮）。
 *
 * 源码守卫（apps/web/test/card-single-tab-stop.test.ts）只能证明代码长这样，
 * 这里证明浏览器里真的这样跑。
 */

/** 当前焦点是否在某张卡片的主链接上 */
async function focusedCardLink(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || !el.hasAttribute('data-prefetch-target')) return null;
    const card = el.closest('[data-navhub-site-id]');
    return card ? card.getAttribute('data-navhub-site-id') : null;
  });
}

test.describe('站点卡片：单一 Tab 入口与方向键操作区', () => {
  test('Tab 到卡片 → 方向键进操作区 → Esc 返回 → Tab 到下一张卡', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-navhub-site-id] a[data-prefetch-target]', { timeout: 60_000 });

    /**
     * 先等水合后的一轮重渲染完成再开始键盘序列。
     * 根因：首页水合后会换掉首屏卡片的 DOM 节点，若 Tab 已聚焦旧节点，
     * 焦点会掉到 body 且不再回来，hintOk 断言随后稳定失败（CI 快机器上
     * 几乎总在 :58→:66 之间撞上）：
     * ① SSR 只渲染前 4 个分类（page.tsx homeInitialSsrCategories），
     * 水合后 mounted 翻转才揭示全部分类（navigation-content.tsx
     * renderedCategories）。
     * networkidle 挡不住（揭示与网络无关，实测无效），expect.poll
     * 也救不了（焦点丢了就不再回来），1 秒节点稳定等待也不够（本机实测
     * 揭示晚到 20 秒以上）。揭示有直接的 DOM 信号：占位 section
     * 数量——SSR 为 2 个，揭示后变为 12 个。
     *
     * 注（2026-11-21，U-361）：旧注释曾写“② dnd-kit chunk 挂载后才包
     * 上拖拽 provider，切换瞬间 grid 子树 remount”，并以
     * #diy-drag-instructions 的出现作第二道水合门。P1-6（51412246）后
     * provider 只在 DIY 编辑态挂载（navigation-content.tsx
     * DiyGridDragBoundary enabled={isEditingLayout}），本用例全程不进
     * 编辑态，该元素永不出现，第二道门已死——U-361 将其删除。不要把门 2
     * 加回来：浏览态键盘模型与拖拽 provider 无关。
     */
    await revealHomeSections(page);
    await page.waitForFunction(
      () => document.querySelectorAll('.nav-card-deferred').length > 0,
      undefined,
      { timeout: 60_000 },
    );
    await page.waitForFunction(
      () => !!document.getElementById('navhub-card-keyboard-hint'),
      undefined,
      { timeout: 60_000 },
    );

    /**
     * 从「第一张卡的上一个可聚焦元素」按一次 Tab 到达卡片主链接。
     * 不从文档开头一路 Tab：首页头部有大量分类按钮，逐个 Tab 既慢又脆弱，
     * 而这里要证明的是「Tab 序列会停在卡片主链接上」，而不是「要按多少次」。
     */
    const link = page.locator('[data-navhub-site-id] a[data-prefetch-target]').first();
    // 准备+Tab 序列做有界重试：水合揭示若在 prepare 与 Tab 之间重渲染，
    // 焦点会掉到 body、Tab 落到跳过链接（本地与 CI 均实测）。重试只重做
    // 「聚焦前置元素→Tab」，断言本身（Tab 停在卡片主链接）不变。
    let firstId: string | null = null;
    for (let attempt = 0; attempt < 5 && !firstId; attempt++) {
      const prepared = await page.evaluate(() => {
        const first = document.querySelector('[data-navhub-site-id] a[data-prefetch-target]') as HTMLElement | null;
        if (!first) return false;
        const focusables = Array.from(
          document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]'),
        ).filter(
          (el) =>
            (el as HTMLElement).tabIndex >= 0 &&
            !(el as HTMLButtonElement).disabled &&
            // display:none 的元素 focus() 静默失败（移动端箭头 hidden sm:flex）：
            // 只认真实可见的可聚焦元素，否则 Tab 会从 body 落到跳过链接
            (el as HTMLElement).getClientRects().length > 0,
        );
        const prev = focusables[focusables.indexOf(first) - 1] as HTMLElement | undefined;
        if (prev) prev.focus();
        else first.focus();
        return true;
      });
      expect(prepared).toBe(true);
      await page.keyboard.press('Tab');
      firstId = await expect
        .poll(() => focusedCardLink(page), { timeout: 3_000 })
        .not.toBeNull()
        .then(() => focusedCardLink(page))
        .catch(() => focusedCardLink(page));
    }
    expect(firstId, '按一次 Tab 应到达卡片主链接').toBeTruthy();

    // 卡片内仍可 Tab 到达的元素只能有 1 个（主链接）
    const tabbableCount = await page.evaluate(() => {
      const card = (document.activeElement as HTMLElement).closest('[data-navhub-site-id]')!;
      return Array.from(card.querySelectorAll('a, button')).filter((el) => (el as HTMLElement).tabIndex >= 0)
        .length;
    });
    expect(tabbableCount).toBe(1);

    // 键盘说明必须指向页面里真实存在的元素（否则 aria-describedby 是空头支票）
    const hintOk = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const id = el.getAttribute('aria-describedby');
      return Boolean(id && document.getElementById(id)?.textContent?.includes('右方向键'));
    });
    expect(hintOk).toBe(true);

    // → 进入操作区
    await page.keyboard.press('ArrowRight');
    await expect
      .poll(() => page.evaluate(() => (document.activeElement as HTMLElement)?.hasAttribute('data-card-action')))
      .toBe(true);

    // ← 回到主链接
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => focusedCardLink(page)).toBe(firstId);

    /**
     * Esc 同样回到主链接。这里显式重新聚焦主链接，而不是依赖上一步的
     * ArrowLeft 已把焦点交还——焦点归还是产品行为（由页面代码负责），
     * 本用例要验证的是「从主链接按 → 能进操作区、Esc 能回主链接」，
     * 不该因为上一步的还原时序把两步耦合成一个时序断言。
     */
    await link.focus();
    await page.keyboard.press('ArrowRight');
    await expect
      .poll(() => page.evaluate(() => (document.activeElement as HTMLElement)?.hasAttribute('data-card-action')))
      .toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(() => focusedCardLink(page)).toBe(firstId);

    // Tab 直接到下一张卡（不会停在被 tabIndex=-1 的操作按钮上）。
    // 节点替换竞态同上：Tab 后焦点若掉回 body，有界重试「重聚焦主链接→Tab」。
    let nextId: string | null = null;
    for (let attempt = 0; attempt < 5 && (!nextId || nextId === firstId); attempt++) {
      await link.focus().catch(() => {});
      await page.keyboard.press('Tab');
      nextId = await focusedCardLink(page);
    }
    expect(nextId).toBeTruthy();
    expect(nextId).not.toBe(firstId);
  });

  test('Space 打开速览，Esc 关闭后焦点回到卡片', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-navhub-site-id] a[data-prefetch-target]', { timeout: 60_000 });
    // SSR 先到、水合后到：等键盘提示元素（水合信号）落地再按键，
    // 否则 Space 打在未挂处理器的链接上只会滚动页面（prod 实测）。
    await page.waitForFunction(
      () => !!document.getElementById('navhub-card-keyboard-hint'),
      undefined,
      { timeout: 60_000 },
    );

    const link = page.locator('[data-navhub-site-id] a[data-prefetch-target]').first();
    // 有界重试「聚焦→Space」：揭示重渲染可能在 focus 与按键之间换节点，
    // 焦点掉回 body 时 Space 无效。断言（Space 打开速览）不变。
    let opened = false;
    for (let attempt = 0; attempt < 5 && !opened; attempt++) {
      await link.focus().catch(() => {});
      await page.keyboard.press(' ');
      opened = await page
        .getByRole('dialog')
        .waitFor({ state: 'visible', timeout: 5_000 })
        .then(() => true)
        .catch(() => false);
    }
    expect(opened, 'Space 应打开速览对话框').toBe(true);
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 20_000 });
    await expect.poll(() => focusedCardLink(page)).toBeTruthy();
  });
});
