import { expect, test, type Page } from '@playwright/test';

/**
 * 2026-12-02 01:22 进化轮：短剧/漫剧 intake E2E。
 *
 * 口径（W4 纠正后）：/drama 页 26 站（不是 18、不是 22）；本文件不许出现
 * 「/drama 22 站」的断言。
 *
 * E2E 环境限制（本轮 E2E 实测，已钉死，非产品回归）：
 * E2E 用独立空库（data/e2e/navhub-e2e-local.db），跑本轮时 /api/health
 * 实测 sites: 0——基线未把 navigation.json 导入 E2E 库。因此：
 * - /category/short-drama 在 E2E 里返回 404 NOT FOUND（「分类页只对站点数
 *   达标的类目开放」，hub 读不到分类），其「漫剧」子分类与横幅计数断言
 *   无法在 E2E 内成立；
 * - /api/search?q=漫剧 在 E2E 里返回 hits: []（库空），搜索断言无法成立。
 * 上述两组断言已按 W4 §5.4 移交线上验证（§4 步骤 5：写回后 :3000 上实测
 * /category/short-drama 含「漫剧 2 站」且横幅总数 26、/api/search?q=漫剧
 * 前 10 命中含红果漫剧与河马剧场），此处用 test.skip 显式标记、不写假断言。
 * /drama 页直接读 navigation.json 文件，不依赖 hub 库，故可在 E2E 内断言。
 */

const NEW_SITES = ['红果漫剧', '河马剧场', '繁花剧场', '喜番短剧'];

async function openSearch(page: Page) {
  const trigger = page.getByRole('button', { name: /搜索站点、标签或拼音/ });
  await expect(trigger).toBeVisible({ timeout: 60_000 });
  await trigger.click();
  const input = page.locator('[data-search-input]');
  await expect(input).toBeVisible({ timeout: 60_000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-search-input]');
    return !!el && Object.keys(el).some((key) => key.startsWith('__reactFiber$'));
  });
  return input;
}

test.describe('短剧/漫剧 intake：/drama 与分类页、搜索', () => {
  test('/drama 含 4 个新站标题', async ({ page }) => {
    await page.goto('/drama', { waitUntil: 'domcontentloaded' });
    for (const title of NEW_SITES) {
      await expect(page.getByText(title).first()).toBeVisible({ timeout: 60_000 });
    }
  });

  test.skip('/category/short-drama 子分类区出现「漫剧」且横幅计数 2', async ({ page }) => {
    // E2E 环境限制见文件头：hub 库空，分类页 404；断言移交线上验证。
    await page.goto('/category/short-drama', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('漫剧').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/漫剧 2 个/).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/已收录 26 个短剧入口/).first()).toBeVisible({ timeout: 60_000 });
  });

  test.skip('站内搜「漫剧」首屏含红果漫剧与河马剧场', async ({ page }) => {
    // E2E 环境限制见文件头：hub 库空，搜索 0 命中；断言移交线上验证。
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const input = await openSearch(page);
    await input.fill('漫剧');
    const panel = page.locator('#navhub-search-results-panel');
    await expect(panel.getByText('红果漫剧').first()).toBeVisible({ timeout: 60_000 });
    await expect(panel.getByText('河马剧场').first()).toBeVisible({ timeout: 60_000 });
  });
});
