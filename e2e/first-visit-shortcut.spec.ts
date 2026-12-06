import { test, expect, type Page } from '@playwright/test';

/**
 * SPEC-首访信任-2026-11-27（v2）· AC-2.2b 浏览器级断言（W26 新增，只加测试）。
 *
 * 契约（§3.2 语义表，已冻结）：
 *   mode='slash' → mod+K **不命中顶栏**：不聚焦、不 preventDefault（交回浏览器默认）
 *   mode='both' / 'mod+k' → mod+K 仍聚焦顶栏搜索框并 preventDefault
 *
 * 为什么必须在这一层验：`topSearchHotkeyMatches` 的纯函数语义已在
 * apps/web-overlay/test/user-preferences.test.ts 钉住；但「网守真的把
 * shortcutMode 传进去了、真的没调 preventDefault」只有真浏览器能证。
 *
 * 两个断言口径（第一版写错过，已按实测修正，理由留档）：
 *  - `preventDefault` 只能在捕获阶段挂监听、在事件对象上读终态；
 *  - 「是否聚焦」不能读事件时刻的 activeElement：冷启动时顶栏输入框是
 *    ssr:false 的懒挂载组件，网守派发 `navhub:focus-search` 后由 MutationObserver
 *    等它出现再聚焦，聚焦发生在 keydown 之后若干帧。因此「聚焦」要等它自己稳定，
 *    用 `document.activeElement` 的**事后**读数判定。
 */

const USER_SETTINGS_KEY = 'navhub_user_settings';

/** 在页面脚本之前写入偏好（normalizeUserSettings 会补齐其余默认项） */
async function seedShortcutMode(page: Page, mode: 'slash' | 'both' | 'mod+k'): Promise<void> {
  await page.addInitScript(
    ({ key, value }: { key: string; value: string }) => {
      localStorage.setItem(key, JSON.stringify({ spotlightShortcut: value, updatedAt: Date.now() }));
    },
    { key: USER_SETTINGS_KEY, value: mode },
  );
}

/**
 * 等全局网守的 keydown 监听挂上。
 *
 * 网守在 useEffect 里注册（global-spotlight-gateway.tsx:63-84），而顶栏搜索触发器
 * 是 ssr:false 的懒占位：用 React fiber 键是否存在判断已水合
 * （与 e2e/search.spec.ts:65-68 同一判据）。
 */
async function awaitSpotlightGatewayHydrated(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /搜索站点、标签或拼音/ })).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForFunction(() => {
    const trigger = document.querySelector('button[aria-label^="搜索站点、标签或拼音"]');
    return !!trigger && Object.keys(trigger).some((key) => key.startsWith('__reactFiber$'));
  });
}

/** 装一个只记录 mod+K 是否被 preventDefault 的捕获期探针 */
async function installKeydownProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __qaModKPrevented: boolean | null }).__qaModKPrevented = null;
    window.addEventListener(
      'keydown',
      (event) => {
        const e = event as KeyboardEvent;
        if (!(e.metaKey || e.ctrlKey) || String(e.key).toLowerCase() !== 'k') return;
        // 捕获阶段先记下事件对象；冒泡阶段跑完后再读终态
        setTimeout(() => {
          (window as unknown as { __qaModKPrevented: boolean }).__qaModKPrevented = e.defaultPrevented;
        }, 0);
      },
      { capture: true },
    );
  });
}

async function pressModKAndReadPrevented(page: Page): Promise<boolean> {
  await installKeydownProbe(page);
  await page.keyboard.press('ControlOrMeta+k');
  await page.waitForFunction(
    () => (window as unknown as { __qaModKPrevented: boolean | null }).__qaModKPrevented !== null,
  );
  return page.evaluate(
    () => (window as unknown as { __qaModKPrevented: boolean }).__qaModKPrevented,
  );
}

/**
 * both / mod+k 档专用：fiber 判据只证明 React 已接管 DOM，网守的
 * useEffect 监听注册可能再晚一拍（gate1 run 47641309376 实证首按
 * 落空）。有界重按到探针读到 preventDefault，断言口径不变——验的
 * 仍是「网守注册后 mod+K 被 preventDefault」，不是水合速度。
 */
async function pressModKUntilPrevented(page: Page): Promise<boolean> {
  let prevented = false;
  for (let attempt = 0; attempt < 3 && !prevented; attempt++) {
    prevented = await pressModKAndReadPrevented(page);
    if (!prevented) await page.waitForTimeout(500);
  }
  return prevented;
}

/** 顶栏搜索框当前是否是焦点（元素不存在 = 不是焦点） */
async function searchInputIsFocused(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    return !!active?.matches?.('[data-search-input]');
  });
}

test.describe('AC-2.2b · 偏好 slash：mod+K 不聚焦顶栏、不 preventDefault', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('slash 档按 ⌘/Ctrl+K：事件未被 preventDefault，也没有输入框被聚焦', async ({ page }) => {
    await seedShortcutMode(page, 'slash');
    await awaitSpotlightGatewayHydrated(page);

    const prevented = await pressModKAndReadPrevented(page);
    expect(prevented, 'slash 档不得 preventDefault（交回浏览器默认）').toBe(false);

    // 给懒挂载/延迟聚焦留一个观察窗：这段时间里都不该有搜索框成为焦点
    await page.waitForTimeout(1_500);
    expect(await searchInputIsFocused(page), 'slash 档不得把焦点送进顶栏搜索框').toBe(false);
    // 同时不得有任意 textbox 被脚本抢焦（防止别的监听者顶替）
    const activeTag = await page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null;
      return a ? `${a.tagName.toLowerCase()}:${a.getAttribute('data-search-input') !== null}` : 'none';
    });
    expect(activeTag.endsWith(':true'), `activeElement 不应是顶栏搜索框（实际 ${activeTag}）`).toBe(false);
  });
});

test.describe('AC-2.2b · 偏好 both / mod+k：mod+K 仍聚焦顶栏', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const mode of ['both', 'mod+k'] as const) {
    test(`${mode} 档按 ⌘/Ctrl+K：顶栏搜索框聚焦且事件被 preventDefault`, async ({ page }) => {
      await seedShortcutMode(page, mode);
      await awaitSpotlightGatewayHydrated(page);

      const prevented = await pressModKUntilPrevented(page);
      expect(prevented, `${mode} 档必须 preventDefault`).toBe(true);

      const input = page.locator('[data-search-input]');
      // 冷启动兜底：input 可能还没挂载，网守最多等 5s（global-spotlight-gateway.tsx:22-36）
      await expect(input).toBeVisible({ timeout: 10_000 });
      await expect(input).toBeFocused();
      expect(await searchInputIsFocused(page)).toBe(true);
    });
  }
});
