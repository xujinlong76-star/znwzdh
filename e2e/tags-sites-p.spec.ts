import { expect, test, type APIRequestContext } from '@playwright/test';

// 自播种（2026-12-13 补）：CI 全新库无现成标签，/tags 默认档只展示
// count>=2 的核心标签且 1 站标签渲染为不可点 span——不播种则标签链接
// 断言必然落空（#556 变基后 CI 实测）。照 public-pages-coverage 口径
// 幂等播种：自有分类 + 同标签 2 站。
const SEED_CATEGORY = 'E2E标签云分类';
const SEED_TAG = 'E2E标签云标签';

function apiBase(): string {
  return `http://127.0.0.1:${Number(process.env.NAVHUB_API_PORT || 8787)}`;
}

async function postWithRateLimitRetry(
  req: APIRequestContext,
  url: string,
  data: Record<string, unknown>,
): Promise<{ status: number; json: () => Promise<unknown>; text: () => Promise<string> }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await req.post(url, { data });
    if (r.status() !== 429) {
      return { status: r.status(), json: () => r.json(), text: () => r.text() };
    }
    const body = (await r.json().catch(() => null)) as {
      quota?: { retryAfterSeconds?: number; resetAfterSeconds?: number };
    } | null;
    const waitSec = Math.min(
      70,
      Math.max(5, body?.quota?.retryAfterSeconds ?? body?.quota?.resetAfterSeconds ?? 30),
    );
    await new Promise((resolve) => setTimeout(resolve, waitSec * 1000 + 1000));
  }
  const last = await req.post(url, { data });
  return { status: last.status(), json: () => last.json(), text: () => last.text() };
}

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(300_000);
  const req = await playwright.request.newContext();
  try {
    const base = apiBase();
    const catsRes = await req.get(`${base}/api/categories`);
    expect(catsRes.status(), `列类目失败: ${await catsRes.text()}`).toBe(200);
    const cats = (await catsRes.json()) as Array<{ id: string; title: string; parentId?: string | null }>;
    let parent = cats.find((c) => c.title === 'E2E标签云根' && !c.parentId);
    if (!parent) {
      const r = await req.post(`${base}/api/categories`, { data: { title: 'E2E标签云根' } });
      expect(r.status(), `建根类目失败: ${await r.text()}`).toBe(201);
      parent = await r.json();
    }
    let leaf = cats.find((c) => c.title === SEED_CATEGORY && c.parentId === parent!.id);
    if (!leaf) {
      const r = await req.post(`${base}/api/categories`, { data: { title: SEED_CATEGORY, parentId: parent!.id } });
      expect(r.status(), `建叶类目失败: ${await r.text()}`).toBe(201);
      leaf = await r.json();
    }
    for (let i = 0; i < 2; i++) {
      const r = await postWithRateLimitRetry(req, `${base}/api/sites`, {
        url: `https://e2e-tagcloud-${i}.example.com/`,
        title: `E2E标签云站点${i}`,
        description: '标签云 E2E 种子站点',
        categoryId: leaf!.id,
        tags: [SEED_TAG],
      });
      expect([201, 409], `建站点失败: ${await r.text()}`).toContain(r.status);
    }
  } finally {
    await req.dispose();
  }
});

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


// /tags 服务端取数走 60s Data Cache：播种后首访可能仍是旧缓存（无种子
// 标签链接），轮询重载到链接出现为止，断言强度不变、只去缓存时序抖动。
async function gotoTagsUntilSeedLink(page: import('@playwright/test').Page) {
  await page.goto('/tags');
  await expect
    .poll(
      async () => {
        const count = await page.locator('a[href^="/tags/"]').count();
        if (count === 0) await page.reload();
        return count;
      },
      { timeout: 120_000, intervals: [2_000, 5_000, 10_000] },
    )
    .toBeGreaterThan(0);
}

test.describe('标签与站点目录分页', () => {
  test('/tags 渲染：标签云标题与至少一个标签入口', async ({ page }) => {
    await gotoTagsUntilSeedLink(page);
    await expect(page.getByRole('heading', { name: '全景技术标签索引云' })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('a[href^="/tags/"]').first()).toBeVisible({ timeout: 30_000 });
  });

  test('/tags/[slug]：从标签云点入，详情页标题与面包屑正确', async ({ page }) => {
    await gotoTagsUntilSeedLink(page);
    const firstTag = page.locator('a[href^="/tags/"]').first();
    await expect(firstTag).toBeVisible({ timeout: 30_000 });
    const href = await firstTag.getAttribute('href');
    expect(href).toMatch(/^\/tags\/.+/);
    await firstTag.click();
    await expect(page).toHaveURL(/\/tags\/.+/);
    await expect(page.getByRole('heading', { name: /相关站点/ })).toBeVisible({ timeout: 30_000 });
    // 计数 span 在标题内，Next 路由播报器 #__next-route-announcer__ 会回显标题文本，
    // 全页 getByText 会双命中 strict mode；限定到 heading 内（同 admin-jobs.spec.ts 先例）
    await expect(
      page.getByRole('heading', { name: /相关站点/ }).getByText(/共 \d+ 个站点|本页列出 \d+ 个站点/),
    ).toBeVisible();
  });

  test('/tags/[slug]：直访同一标签，服务端直出详情页', async ({ page }) => {
    await gotoTagsUntilSeedLink(page);
    const href = await page.locator('a[href^="/tags/"]').first().getAttribute('href');
    expect(href).toMatch(/^\/tags\/.+/);
    await page.goto(href!);
    await expect(page.getByRole('heading', { name: /相关站点/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('navigation', { name: '面包屑' }).getByRole('link', { name: '标签云', exact: true })).toBeVisible();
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
