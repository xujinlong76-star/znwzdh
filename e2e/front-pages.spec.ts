import { test, expect } from '@playwright/test';

test.describe('核心旅程 4：前台多维探索与高频核心页面冒烟测试', () => {
  test('榜单页 (/hot)：正常加载并支持热度榜与新品榜标签切换', async ({ page }) => {
    await page.goto('/hot');
    await expect(page.getByRole('heading', { name: '全站精选风向标与趋势榜' })).toBeVisible();

    // 验证 Tab 切换
    const newTab = page.getByRole('tab', { name: /最新入库榜/ });
    await expect(newTab).toBeVisible();
    await newTab.click();
    await expect(newTab).toHaveAttribute('data-state', 'active');
  });

  test('收藏页 (/favorites)：加载默认视图并展示导入导出与安全金库交互', async ({ page }) => {
    await page.goto('/favorites');
    await expect(page.getByRole('heading', { name: /我的收藏与零知识金库/ })).toBeVisible();

    // 验证安全金库交互按钮存在
    // 加密金库入口已收进「备份与导出」弹层，导入走「导入书签」
    await expect(page.getByRole('button', { name: /备份与导出/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /导入书签/ })).toBeVisible();
  });

  test('偏好设置页 (/preferences)：重定向到合并后的设置页，画像面板正常加载', async ({ page }) => {
    // 2026-12-11 双设置面合并：/preferences 已删除并 308 重定向到 /me/settings，
    // 个性化画像分区迁入设置页下方（#profile）。
    await page.goto('/preferences');
    await expect(page).toHaveURL(/\/me\/settings\/?$/);
    await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: '个性化画像' })).toBeVisible();
    await expect(page.getByText('搜索会根据你的浏览与收藏做轻量个性化重排')).toBeVisible();
  });

  test('网站投稿页 (/submit)：呈现规范提案表单与必填项校验', async ({ page }) => {
    await page.goto('/submit');
    await expect(page.getByRole('heading', { name: '投稿收录优质网站' })).toBeVisible();

    // 校验表单核心字段与提交按钮存在
    const nameInput = page.getByPlaceholder(/Cursor/);
    const urlInput = page.getByPlaceholder(/example\.com/);
    const submitBtn = page.getByRole('button', { name: /提交推荐收录/ });
    await expect(nameInput).toBeVisible();
    await expect(urlInput).toBeVisible();
    await expect(submitBtn).toBeVisible();
  });

  test('网站目录推广可关闭，并按 7 天静默期记忆', async ({ page }) => {
    await page.goto('/sites');
    const promo = page.getByRole('note').filter({ hasText: '除了工具网站，还想看技术视频教程？' });
    await expect(promo).toBeVisible();

    await promo.getByRole('button', { name: /关闭此提示，7 天内不再显示/ }).click();
    await expect(promo).toHaveCount(0);
    const storedUntil = await page.evaluate(() => Number(localStorage.getItem('navhub.promo.video-hub.v1')));
    expect(storedUntil).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);
    expect(storedUntil).toBeLessThanOrEqual(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await page.reload();
    await expect(promo).toHaveCount(0);
    await page.evaluate(() => localStorage.setItem('navhub.promo.video-hub.v1', String(Date.now() - 1)));
    await page.reload();
    await expect(promo).toBeVisible();
  });

  // 算法实验室 /algorithms 已于 2026-12-11 随无用功能删除，其 e2e 用例同删。
});
