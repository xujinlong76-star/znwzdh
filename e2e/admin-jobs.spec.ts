import { test, expect } from '@playwright/test';
import { gotoAdminPage } from './helpers';

test.describe('核心旅程 5：管理端任务调度与 SSE 实时推流', () => {
  test.beforeEach(async ({ page }) => {
    await gotoAdminPage(page, '/admin/jobs', '任务调度与自动化中心');
    // 正向锚点等数据到达：旧写法等「正在装载…」不可见，加载文案尚未
    // 渲染时断言立即通过（假就绪），后续默认 10s 断言与数据到达竞态
    // （admin-jobs SSE 时序 flake 家族）。统计卡片只随数据渲染。
    await expect(page.locator('text=总任务数')).toBeVisible({ timeout: 30_000 });
  });

  test('管理端任务页面正常装载且展示 SSE 状态徽章与统计卡片', async ({ page }) => {
    // 标题断言限定到 heading：页面标题是 <h1>，text= 会同时命中 Next.js 路由播报器
    // #__next-route-announcer__（role=alert，回显标题文本）而 strict mode 报错
    await expect(page.getByRole('heading', { name: '任务调度与自动化中心' })).toBeVisible();
    // 验证 SSE 状态徽章存在（实时推流或轮询检测）
    await expect(page.locator('text=推流已就绪').or(page.locator('text=轮询监测中'))).toBeVisible({ timeout: 30_000 });
    // 验证统计卡片
    await expect(page.locator('text=总任务数')).toBeVisible();
    await expect(page.locator('text=执行中')).toBeVisible();
    await expect(page.locator('text=排队等待')).toBeVisible();
  });

  test('快捷入队：支持一键触发热度重算任务并即时在队列中呈现', async ({ page }) => {
    // 触发热度重算任务
    const recomputeBtn = page.getByRole('button', { name: /热度重算/ });
    await expect(recomputeBtn).toBeVisible();
    await recomputeBtn.click();

    // 验证列表中出现热度重算记录
    await expect(page.locator('tr').filter({ hasText: '热度重算' }).first()).toBeVisible({ timeout: 10_000 });

    // 验证清理历史按钮与操作列表头
    await expect(page.getByRole('button', { name: /清理 7d 历史/ })).toBeVisible();
    await expect(page.locator('th').filter({ hasText: '操作' })).toBeVisible();
  });
});
