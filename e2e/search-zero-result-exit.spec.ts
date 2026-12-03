import { test, expect } from '@playwright/test';

/**
 * 空页常驻出口 E2E（1722 W4 最小切片，分支 fix/empty-page-exit-2026-12-03）：
 * 生僻词搜到真零结果页，EmptyResults 内 ZeroResultActions 之后常驻
 * <nav aria-label="常驻出口">：主按钮「回首页逛逛」→ /，次链接「今日热榜 →」→ /hot。
 *
 * 造数：E2E 每轮空库（globalSetup 清空重建，search 走 DB sites 表），任意词
 * 都是零结果；再用无意义随机串 + nocorrect=1（不走自动纠正），双重保证零结果。
 * 注意：unavailable>0 时 EmptyResults 不渲染（search-results.tsx:1163 守卫，
 * 有意设计，见 1922 W4 笔记）——本 spec 只覆盖纯零结果态，不覆盖巡检打不开态。
 */
test.describe('零结果页常驻出口：回首页 + 今日热榜', () => {
  const GIBBERISH = 'zxqvkjwplmru2026';
  const ZERO_URL = `/search?q=${GIBBERISH}&nocorrect=1`;

  test.beforeEach(async ({ page }) => {
    await page.goto(ZERO_URL);
    await expect(page.getByRole('navigation', { name: '常驻出口' })).toBeVisible({ timeout: 60_000 });
  });

  test('两出口可见、href 分别为 / 与 /hot', async ({ page }) => {
    const nav = page.getByRole('navigation', { name: '常驻出口' });
    const home = nav.getByRole('link', { name: '回首页逛逛' });
    const hot = nav.getByRole('link', { name: /今日热榜/ });
    await expect(home).toBeVisible();
    await expect(home).toHaveAttribute('href', '/');
    await expect(hot).toBeVisible();
    await expect(hot).toHaveAttribute('href', '/hot');
  });

  test('点「回首页逛逛」回到首页', async ({ page }) => {
    await page.getByRole('navigation', { name: '常驻出口' }).getByRole('link', { name: '回首页逛逛' }).click();
    await expect(page).toHaveURL(/\/$/, { timeout: 60_000 });
    await expect(page.getByRole('button', { name: /搜索站点、标签或拼音/ })).toBeVisible({ timeout: 60_000 });
  });

  test('点「今日热榜 →」进入 /hot', async ({ page }) => {
    await page.getByRole('navigation', { name: '常驻出口' }).getByRole('link', { name: /今日热榜/ }).click();
    await expect(page).toHaveURL(/\/hot/, { timeout: 60_000 });
  });
});
