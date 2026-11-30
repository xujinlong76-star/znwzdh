import { test, expect, type Page } from '@playwright/test';

async function openSearch(page: Page) {
  const trigger = page.getByRole('button', { name: /搜索站点、标签或拼音/ });
  await expect(trigger).toBeVisible();
  await trigger.click();
  const input = page.locator('[data-search-input]');
  await expect(input).toBeVisible();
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

test.describe('搜索下拉「大家都在搜」：空面板热词组 + 换一批 (#4)', () => {
  const MOCK_HOTWORDS = ['E2E热词一', 'E2E热词二', 'E2E热词三', 'E2E热词四', 'E2E热词五', 'E2E热词六', 'E2E热词七', 'E2E热词八'];

  async function mockHotwords(page: Page, hotwords: string[]) {
    let hits = 0;
    await page.route('**/api/hub/search/hotwords', async (route) => {
      hits += 1;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ hotwords }) });
    });
    return () => hits;
  }

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('聚焦空输入框出现「大家都在搜」组，每页 4 条', async ({ page }) => {
    await mockHotwords(page, MOCK_HOTWORDS);
    const searchInput = await openSearch(page);
    const group = page.getByRole('group', { name: '大家都在搜' });
    await expect(group).toBeVisible({ timeout: 10_000 });
    await expect(group.getByRole('option', { name: 'E2E热词一' })).toBeVisible();
    await expect(group.getByRole('option', { name: 'E2E热词四' })).toBeVisible();
    await expect(group.getByRole('option', { name: 'E2E热词五' })).toBeHidden();
    await expect(searchInput).toBeFocused();
  });

  test('点「换一批」显示后 4 条、再点回到前 4 条，换批不发新请求', async ({ page }) => {
    const hotwordHits = await mockHotwords(page, MOCK_HOTWORDS);
    await openSearch(page);
    const group = page.getByRole('group', { name: '大家都在搜' });
    await expect(group).toBeVisible({ timeout: 10_000 });
    const rotateButton = group.getByRole('button', { name: '换一批' });
    await expect(rotateButton).toBeVisible();
    await rotateButton.click();
    await expect(group.getByRole('option', { name: 'E2E热词五' })).toBeVisible();
    await expect(group.getByRole('option', { name: 'E2E热词一' })).toBeHidden();
    await rotateButton.click();
    await expect(group.getByRole('option', { name: 'E2E热词一' })).toBeVisible();
    // 两次换批都是本地轮换：热词接口全程只取一次
    expect(hotwordHits()).toBe(1);
  });

  test('点热词回填输入框并触发检索', async ({ page }) => {
    await mockHotwords(page, MOCK_HOTWORDS);
    const searchInput = await openSearch(page);
    const group = page.getByRole('group', { name: '大家都在搜' });
    await expect(group).toBeVisible({ timeout: 10_000 });
    await group.getByRole('option', { name: 'E2E热词二' }).click();
    await expect(searchInput).toHaveValue('E2E热词二');
    await expect(page.locator('#navhub-search-results-panel')).toBeVisible({ timeout: 10_000 });
  });

  test('↑↓ 走到热词行、回车回填', async ({ page }) => {
    await mockHotwords(page, MOCK_HOTWORDS);
    const searchInput = await openSearch(page);
    const group = page.getByRole('group', { name: '大家都在搜' });
    await expect(group).toBeVisible({ timeout: 10_000 });
    // 新上下文无最近搜索，第一行即第一条热词
    await searchInput.press('ArrowDown');
    await expect(searchInput).toHaveAttribute('aria-activedescendant', 'navhub-search-opt-0');
    await expect(page.locator('#navhub-search-opt-0')).toContainText('E2E热词一');
    await searchInput.press('Enter');
    await expect(searchInput).toHaveValue('E2E热词一');
  });

  test('热词池为空时整组隐藏，不提示', async ({ page }) => {
    await mockHotwords(page, []);
    // 先挂上响应等待再聚焦：取数在聚焦后立即发出，事后等会错过已完成的响应
    const hotwordsResponse = page.waitForResponse('**/api/hub/search/hotwords', { timeout: 10_000 });
    const searchInput = await openSearch(page);
    await expect(page.locator('#navhub-search-suggest-panel')).toBeVisible({ timeout: 10_000 });
    await hotwordsResponse;
    await expect(page.getByRole('group', { name: '大家都在搜' })).toBeHidden();
    await expect(searchInput).toBeVisible();
  });
});

test.describe('冷启动搜索快捷键：首访第一次 ⌘K 不应静默失灵', () => {
  test('冷启动直接按 ⌘/Ctrl+K，懒挂载的顶栏搜索框应出现并获得焦点', async ({ page }) => {
    // 刚 goto 完不做任何点击/等待交互：顶栏搜索框此时是 ssr:false 的懒占位 button，
    // [data-search-input] 还不在 DOM 里——这正是此前静默失灵的触发条件。
    await page.goto('/');
    // 等 React 水合把全局网守的 keydown 监听挂上（网守在 useEffect 里注册）。
    // 仍不点击搜索框，[data-search-input] 保持未挂载——测的正是兜底路径。
    await expect(page.getByRole('button', { name: /搜索站点、标签或拼音/ })).toBeVisible();
    await page.waitForFunction(() => {
      const trigger = document.querySelector('button[aria-label^="搜索站点、标签或拼音"]');
      return !!trigger && Object.keys(trigger).some((key) => key.startsWith('__reactFiber$'));
    });
    await page.keyboard.press('ControlOrMeta+k');
    const input = page.locator('[data-search-input]');
    await expect(input).toBeVisible({ timeout: 10_000 });
    await expect(input).toBeFocused();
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
