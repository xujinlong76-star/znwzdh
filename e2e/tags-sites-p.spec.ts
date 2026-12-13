import { expect, test } from '@playwright/test';

/**
 * 标签与站点目录分页旅程（R3-70/N6）：/tags、/tags/[slug]、/sites/p/[n]
 * 此前无专属 E2E spec。
 *
 * 文案锚点均取自页面源码（2026-12-08，main be564fec）：
 * - /tags：h1「全景技术标签索引云」（TagCloud），面包屑 首页 / 标签云。
 * - /tags/[slug]：h1「「{slug}」相关站点」+「共 N 个站点」/「本页列出 N 个
 *   站点（可能还有更多）」（TagResultsBoard）；0 命中 = 真 404（软 404 消灭战），
 *   中枢取数失败时降级渲染不 404。
 * - /sites/p/[n]：与 /sites 共用 SitesDirectory；n=1 永久重定向到 /sites，
 *   非正整数 404，超末页重定向到归一页；页标题「全部站点目录」，
 *   描述含「当前第 X / Y 页，每页 60 个」。
 * - 404 页（app/not-found.tsx）：「404 NOT FOUND」「页面未找到」。
 * 标签 slug 不写死：先从 /tags 点第一个标签链接取得真实 slug，再直访验证。
 */

test.describe('标签与站点目录分页', () => {
  test('/tags 渲染：标签云标题与至少一个标签入口', async ({ page }) => {
    await page.goto('/tags');
    await expect(page.getByRole('heading', { name: '全景技术标签索引云' })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('a[href^="/tags/"]').first()).toBeVisible({ timeout: 30_000 });
  });

  test('/tags/[slug]：从标签云点入，详情页标题与面包屑正确', async ({ page }) => {
    await page.goto('/tags');
    const firstTag = page.locator('a[href^="/tags/"]').first();
    await expect(firstTag).toBeVisible({ timeout: 30_000 });
    const href = await firstTag.getAttribute('href');
    expect(href).toMatch(/^\/tags\/.+/);
    await firstTag.click();
    await expect(page).toHaveURL(/\/tags\/.+/);
    await expect(page.getByRole('heading', { name: /相关站点/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/共 \d+ 个站点|本页列出 \d+ 个站点/)).toBeVisible();
  });

  test('/tags/[slug]：直访同一标签，服务端直出详情页', async ({ page }) => {
    await page.goto('/tags');
    const href = await page.locator('a[href^="/tags/"]').first().getAttribute('href');
    expect(href).toMatch(/^\/tags\/.+/);
    await page.goto(href!);
    await expect(page.getByRole('heading', { name: /相关站点/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('标签云')).toBeVisible();
  });

  test('/tags/[slug]：不存在的标签走真 404', async ({ page }) => {
    await page.goto('/tags/__e2e-no-such-tag__');
    await expect(page.getByText('页面未找到')).toBeVisible({ timeout: 30_000 });
  });

  test('/sites/p/1 重定向到 /sites，目录标题正常', async ({ page }) => {
    await page.goto('/sites/p/1');
    await expect(page).toHaveURL(/\/sites$/);
    await expect(page.getByRole('heading', { name: '全部站点目录' })).toBeVisible({ timeout: 30_000 });
  });

  test('/sites/p/2 渲染目录分页，描述带当前页码', async ({ page }) => {
    await page.goto('/sites/p/2');
    await expect(page.getByRole('heading', { name: '全部站点目录' })).toBeVisible({ timeout: 30_000 });
    // 总页数=1 时 /sites/p/2 会归一重定向到 /sites（当前第 1 / 1 页），
    // 总页数≥2 时留在第 2 页；两种形态描述都含「当前第 X / Y 页」
    await expect(page.getByText(/当前第 \d+ \/ \d+ 页/)).toBeVisible({ timeout: 30_000 });
  });

  test('/sites/p/abc 非正整数段走 404', async ({ page }) => {
    await page.goto('/sites/p/abc');
    await expect(page.getByText('页面未找到')).toBeVisible({ timeout: 30_000 });
  });

  test('/sites/p/999999 超末页归一到末页或 /sites，不留 200 空页', async ({ page }) => {
    await page.goto('/sites/p/999999');
    await expect(page).toHaveURL(/\/sites(\/p\/\d+)?$/);
    await expect(page.getByRole('heading', { name: '全部站点目录' })).toBeVisible({ timeout: 30_000 });
  });
});
