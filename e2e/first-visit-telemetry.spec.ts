/**
 * 首访埋点行为层验收（SPEC-FIRST-VISIT-WIRING-2026-12-09 · AC-V2/V3/V8 运行期判据）。
 *
 * 源码层已由 apps/web/test/首访埋点守卫.test.ts（20 断言）覆盖；这里补「真的发出去了」。
 * 拦截点：浏览器侧埋点走 hubUrl(/api/events) → /api/hub/events（core.ts:hubUrl 归一化），
 * 再由 Web 的 /api/hub/[...path] 代理转中枢。所以按「双星号 api/hub/events」匹配；
 * 直接按「双星号 api/events」匹配则拦不到 —— 那是 SSR 直连中枢的路径，不经浏览器。
 *
 * 判据（拦不到即红，负向断言）：
 *  - AC-V2 基线：kind=first_visit_navigation、outcome=empty、eventId 以 -base 结尾、无 siteId、无 query；
 *  - AC-V3 成功：outcome=success、eventId 以 -success 结尾、无 siteId；搜索成功带 query；
 *  - AC-V4 红线（运行期复核）：同一 sessionId 的 base 与 success eventId 必须不同；
 *  - 幂等：同 document 内换页不重复发基线（接线岛模块级 Set）；
 *  - AC-V8 SSR：纯服务端请求阶段拦截计数为 0，水合后才出现。
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { acquireNavReadLock, seedFullBaselineNavigation } from './helpers';

test.beforeEach(async ({}, testInfo) => {
  test.skip(!['desktop-chromium', 'mobile-narrow'].includes(testInfo.project.name), 'project 去重');
});

interface CapturedEvent {
  kind?: string;
  outcome?: string;
  eventId?: string;
  sessionId?: string;
  siteId?: unknown;
  query?: string;
  [k: string]: unknown;
}

async function captureFirstVisitEvents(page: Page): Promise<CapturedEvent[]> {
  const captured: CapturedEvent[] = [];
  await page.route('**/api/hub/events', async (route: Route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      try {
        const body = JSON.parse(req.postData() || '{}') as CapturedEvent;
        if (body.kind === 'first_visit_navigation') captured.push(body);
} catch {
        // 非 JSON 体不是本用例的对象，忽略
}
}
    await route.continue();
  });
  return captured;
}

async function gotoHomeReady(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('button', { name: '打开今日中心小窗', exact: true })).toBeVisible({
    timeout: 60_000,
  });
}

test.describe('首访埋点 · 基线事件（AC-V2）', () => {
  test('首页首个客户端渲染发出 1 条 empty 基线，payload 口径正确', async ({ page }) => {
    test.setTimeout(180_000);
    const events = await captureFirstVisitEvents(page);
    await gotoHomeReady(page);
    await expect.poll(() => events.length, { timeout: 60_000 }).toBeGreaterThan(0);
    const baseline = events[0];
    expect(baseline.kind).toBe('first_visit_navigation');
    expect(baseline.outcome).toBe('empty');
    expect(typeof baseline.sessionId).toBe('string');
    expect(baseline.sessionId as string).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(baseline.eventId).toBe('fv-' + baseline.sessionId + '-base');
    expect(baseline.siteId).toBeUndefined();
    expect(baseline.query).toBeUndefined();
  });

  test('同一 document 内换页不重复发基线', async ({ page }) => {
    test.setTimeout(240_000);
    const events = await captureFirstVisitEvents(page);
    await gotoHomeReady(page);
    await expect.poll(() => events.length, { timeout: 60_000 }).toBeGreaterThan(0);
    await page.evaluate(() => {
      window.history.pushState({}, '', '/search');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.waitForTimeout(2_000);
    await page.goBack().catch(() => {});
    await page.waitForTimeout(2_000);
    const empties = events.filter((e) => e.outcome === 'empty');
    expect(empties.length, '基线事件重复上报：' + JSON.stringify(events)).toBe(1);
  });
});

test.describe('首访埋点 · 成功事件（AC-V3）', () => {
  test('打开站点详情发出 1 条 success，与基线 eventId 互异且不带 siteId', async ({ page }) => {
    test.setTimeout(300_000);
    const releaseLock = await acquireNavReadLock();
    try {
      const req = await page.context().request;
      await seedFullBaselineNavigation(req);
      const events = await captureFirstVisitEvents(page);
      await gotoHomeReady(page);
      await expect.poll(() => events.length, { timeout: 60_000 }).toBeGreaterThan(0);
      const firstSiteLink = page.locator('a[href^="/site/"]').first();
      await expect(firstSiteLink).toBeVisible({ timeout: 60_000 });
      const href = await firstSiteLink.getAttribute('href');
      expect(href, '首页没有站点详情链接，无法验证 AC-V3').toBeTruthy();
      await firstSiteLink.click();
      await page.waitForURL('**/site/**', { timeout: 60_000 });
      await expect.poll(() => events.filter((e) => e.outcome === 'success').length, {
        timeout: 60_000,
      }).toBe(1);
      const success = events.find((e) => e.outcome === 'success')!;
      const baseline = events.find((e) => e.outcome === 'empty')!;
      expect(success.kind).toBe('first_visit_navigation');
      expect(success.eventId).toBe('fv-' + success.sessionId + '-success');
      expect(success.siteId, '首访事件不得带 siteId').toBeUndefined();
      expect(success.eventId).not.toBe(baseline.eventId);
      expect(success.sessionId).toBe(baseline.sessionId);
    } finally {
      releaseLock();
}
  });

  test('搜索有结果时发出 success 且带 query', async ({ page }) => {
    test.setTimeout(300_000);
    const releaseLock = await acquireNavReadLock();
    try {
      const req = await page.context().request;
      await seedFullBaselineNavigation(req);
      const events = await captureFirstVisitEvents(page);
      await page.goto('/search?q=github');
      await expect(page.getByRole('button', { name: '打开今日中心小窗', exact: true })).toBeVisible({
        timeout: 60_000,
      });
      await expect.poll(() => events.length, { timeout: 60_000 }).toBeGreaterThan(0);
      await expect.poll(() => events.filter((e) => e.outcome === 'success').length, {
        timeout: 60_000,
      }).toBe(1);
      const success = events.find((e) => e.outcome === 'success')!;
      expect(success.query, '搜索成功的 success 应带 query').toBe('github');
      expect(success.siteId).toBeUndefined();
    } finally {
      releaseLock();
}
  });
});

test.describe('首访埋点 · SSR 边界（AC-V8）', () => {
  test('纯服务端请求不发事件；水合后才出现', async ({ page }) => {
    test.setTimeout(180_000);
    const events = await captureFirstVisitEvents(page);
    const html = await page.request.get('/');
    expect(html.status()).toBe(200);
    expect(events.length, 'SSR 阶段不应发首访事件').toBe(0);
    await gotoHomeReady(page);
    await expect.poll(() => events.length, { timeout: 60_000 }).toBeGreaterThan(0);
  });
});
