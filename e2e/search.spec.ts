import { test, expect, type Page } from '@playwright/test';

async function openSearch(page: Page) {
  // 顶栏搜索框是 SSR 真输入框（[data-ssr-search-input]），首帧即在；
  // 首字输入即开始向面板交接（chunk 就绪时挂载，initialQuery 承接已输的词），
  // 不再经过 button 占位点击 + 懒挂载等待。
  const ssrInput = page.locator('[data-ssr-search-input]');
  await expect(ssrInput).toBeVisible();
  await ssrInput.click();
  await ssrInput.pressSequentially('a');
  const input = page.locator('[data-search-input]');
  await expect(input).toBeVisible({ timeout: 10_000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-search-input]');
    return !!el && Object.keys(el).some((key) => key.startsWith('__reactFiber$'));
  });
  return input;
}

test.describe('核心旅程 1：首页检索与 0-RTT 意图微部件', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('页面成功加载且包含导航中枢标题与检索框', async ({ page }) => {
    await expect(page).toHaveTitle(/Nav|导航/i);
    const searchInput = await openSearch(page);
    await expect(searchInput).toBeVisible();
  });

  test('支持快捷键激活检索框并触发 0-RTT 意图卡片 (Speculative Intent)', async ({ page }) => {
    // 聚焦检索框
    const searchInput = await openSearch(page);

    // 输入 JSON 串触发 0-RTT 格式化 / 验证意图微部件
    await searchInput.fill('{"name":"navhub"}');
    // 等待 0-RTT 意图卡片渲染
    await expect(page.locator('text=0-RTT 推测执行').first()).toBeVisible();
  });

  test('输入对比类查询触发技术选型对比矩阵 (Tech Comparison)', async ({ page }) => {
    const searchInput = await openSearch(page);

    // 输入框架对比查询
    await searchInput.fill('react vs vue');
    // 期待选型对比微部件呈现
    const compareCard = page.locator('text=对比').or(page.locator('text=React')).first();
    await expect(compareCard).toBeVisible();
  });

  test('输入架构方案查询触发脚手架决策卡片 (Architecture Recipe)', async ({ page }) => {
    const searchInput = await openSearch(page);

    // 输入全栈架构方案
    await searchInput.fill('nextjs supabase');
    const recipeCard = page.locator('text=Next.js').or(page.locator('text=Supabase')).first();
    await expect(recipeCard).toBeVisible();
  });
});

test.describe('冷启动搜索快捷键：首访第一次 ⌘K 不应静默失灵', () => {
  test('冷启动直接按 ⌘/Ctrl+K，SSR 搜索框首帧即在并直接获得焦点', async ({ page }) => {
    // 刚 goto 完不做任何点击/等待交互：顶栏搜索框此时是 SSR 真输入框，
    // [data-search-input] 还不在 DOM 里——这正是此前静默失灵的触发条件，
    // 现在 ⌘K 直接聚焦 SSR 输入框，不再经过 5 秒 MutationObserver 等待。
    await page.goto('/');
    const ssrInput = page.locator('[data-ssr-search-input]');
    await expect(ssrInput).toBeVisible();
    await page.keyboard.press('ControlOrMeta+k');
    await expect(ssrInput).toBeFocused();
    // 首字输入即向面板交接：chunk 就绪即挂载，查询词完整保留
    await page.keyboard.type('d');
    const input = page.locator('[data-search-input]');
    await expect(input).toBeVisible({ timeout: 10_000 });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('d');
  });

  test('按 Esc 关闭搜索结果面板与 AI 找站面板，不再遮挡下方工作区切换', async ({ page }) => {
    await page.goto('/');
    const searchInput = await openSearch(page);
    await searchInput.fill('deepseek');
    await expect(page.locator('#navhub-search-results-panel')).toBeVisible({ timeout: 10_000 });

    // 输入框聚焦态按 Esc 应立即收起面板
    await page.keyboard.press('Escape');
    await expect(page.locator('#navhub-search-results-panel')).toBeHidden({ timeout: 5_000 });

    // 重新打开后切到「AI 找站」tab 再按 Esc 也应立即收起
    await searchInput.click();
    await expect(page.locator('#navhub-search-results-panel')).toBeVisible({ timeout: 5_000 });
    await page.locator('#navhub-search-results-panel').getByRole('tab', { name: 'AI 找站' }).click();
    await expect(page.locator('#navhub-search-ai-panel')).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press('Escape');
    await expect(page.locator('#navhub-search-ai-panel')).toBeHidden({ timeout: 5_000 });
  });
});
