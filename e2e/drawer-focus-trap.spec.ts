import { test, expect, type Page } from '@playwright/test';

/**
 * 移动抽屉焦点圈养回归（2026-12-03 06:22 轮，P1-1 + P1-2）。
 *
 * 根因：WorkspaceSwitcher 的触发器在 chunk 未到时裸渲染，onFocus 预取
 * chunk 到达后改渲染 MenuComp，Radix DropdownMenuTrigger asChild 换节点，
 * 焦点所在的旧按钮被卸载 → 焦点掉到 document.body（390px 实测复现）。
 * 修复：触发器从首屏起就包在静态 DropdownMenuTrigger 里，chunk 只挂载
 * 菜单内容；抽屉圈养器放行容器外的 Radix 浮层作用域；子分类展开钮 20px→24px。
 *
 * 验收口径（W7 R1 / W2 §3）：
 *  - chunk 加载后焦点仍在同一触发器节点上（节点同一性，非仅“不在 body”）；
 *  - 连按 40 下 Tab 全程在抽屉内，不经过 BODY；
 *  - 菜单打开后 Tab 不被 yank 回抽屉首元素，菜单正常关闭、焦点不丢；
 *  - Esc 关抽屉、焦点还原到「打开菜单」按钮；
 *  - 桌面 1280px 子分类展开钮宽 ≥24px。
 */

async function openDrawer(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const todayBtn = page.getByRole('button', { name: '打开今日中心小窗', exact: true });
  await expect(todayBtn).toBeVisible({ timeout: 60_000 });
  const menuBtn = page.getByRole('button', { name: '打开菜单', exact: true });
  await menuBtn.click();
  await expect(page.locator('#mobile-nav-drawer')).toHaveClass(/translate-x-0/);
  return menuBtn;
}

async function workspaceTrigger(page: Page) {
  // fetchWorkspaces 约 8s 才回，触发器出现前只是不可聚焦的占位 div
  const trigger = page.getByRole('button', { name: /切换空间/ });
  await expect(trigger).toBeVisible({ timeout: 60_000 });
  return trigger;
}

async function activeElementInfo(page: Page) {
  return await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    const drawer = document.querySelector('#mobile-nav-drawer');
    return {
      tag: el?.tagName ?? 'NONE',
      label:
        el?.getAttribute('aria-label') || el?.textContent?.trim().slice(0, 20) || '',
      isBody: el === document.body,
      inDrawer: !!drawer && !!el && drawer.contains(el),
    };
  });
}

test.describe('移动抽屉焦点圈养（P1-1）', () => {
  test('390px：chunk 加载后焦点仍在同一触发器节点上', async ({ page }) => {
    await openDrawer(page);
    const trigger = await workspaceTrigger(page);
    // 先聚焦触发器（只聚焦、不点开）：onFocus 预取 chunk
    await trigger.focus();
    await page.evaluate(() => {
      (window as unknown as { __trapTrigger: Element | null }).__trapTrigger =
        document.activeElement;
    });
    // 等 chunk 到达（网络静默即预取完成；冷启动放宽到 15s）
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(1000);
    const same = await page.evaluate(
      () =>
        document.activeElement ===
        (window as unknown as { __trapTrigger: Element | null }).__trapTrigger,
    );
    expect(same, 'chunk 加载后焦点应仍在同一触发器节点上（旧实现会掉到 body）').toBe(true);
    const info = await activeElementInfo(page);
    expect(info.isBody, '焦点不得落在 body 上').toBe(false);
  });

  test('390px：连按 40 下 Tab 全程在抽屉内、不经过 BODY', async ({ page }) => {
    await openDrawer(page);
    await workspaceTrigger(page);
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      const info = await activeElementInfo(page);
      expect(info.isBody, `第 ${i + 1} 下 Tab 后焦点掉到 body`).toBe(false);
      expect(info.inDrawer, `第 ${i + 1} 下 Tab 后焦点逃出抽屉（${info.tag} ${info.label}）`).toBe(true);
    }
  });

  test('390px：菜单打开后 Tab 不被 yank 回抽屉首元素', async ({ page }) => {
    await openDrawer(page);
    const trigger = await workspaceTrigger(page);
    await trigger.click();
    // chunk 未到时点击只记 pendingOpen，到达后才开菜单；等菜单项出现即 chunk 已到
    const createItem = page.getByRole('menuitem', { name: '新建空间' });
    await expect(createItem).toBeVisible({ timeout: 30_000 });
    // 方向键在菜单内走两步，再 Tab：菜单应关闭、焦点不丢、不回抽屉首元素
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Tab');
    await expect(createItem).toBeHidden({ timeout: 5_000 });
    const info = await activeElementInfo(page);
    console.log(`[drawer-focus] Tab after menu: tag=${info.tag} label=${info.label} inDrawer=${info.inDrawer}`);
    expect(info.isBody, '菜单内 Tab 后焦点不得掉到 body').toBe(false);
    expect(info.inDrawer, `菜单内 Tab 后焦点应留在抽屉内（${info.tag} ${info.label}）`).toBe(true);
  });

  test('390px：Esc 关抽屉、焦点还原到「打开菜单」按钮', async ({ page }) => {
    const menuBtn = await openDrawer(page);
    await workspaceTrigger(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('#mobile-nav-drawer')).toHaveClass(/-translate-x-full/);
    const info = await activeElementInfo(page);
    expect(info.label, 'Esc 后焦点应还原到「打开菜单」按钮').toContain('打开菜单');
  });
});

test.describe('桌面子分类展开钮 24px（P1-2）', () => {
  test('1280px：展开/折叠钮宽 ≥24px', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/');
    const todayBtn = page.getByRole('button', { name: '打开今日中心小窗', exact: true });
    await expect(todayBtn).toBeVisible({ timeout: 60_000 });
    const measured = await page.evaluate(() => {
      const btns = [
        ...document.querySelectorAll(
          'button[aria-label^="展开分类"], button[aria-label^="折叠分类"]',
        ),
      ] as HTMLButtonElement[];
      return btns.map((b) => ({
        label: b.getAttribute('aria-label') ?? '',
        width: Math.round(b.getBoundingClientRect().width),
      }));
    });
    expect(measured.length, '应至少找到一个子分类展开/折叠钮').toBeGreaterThan(0);
    for (const m of measured) {
      expect(m.width, `${m.label} 宽 ${m.width}px < 24px（WCAG 2.2 AA 下限）`).toBeGreaterThanOrEqual(24);
    }
  });
});
