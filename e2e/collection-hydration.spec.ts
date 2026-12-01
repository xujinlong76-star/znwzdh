import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

/**
 * 合集详情页 hydration mismatch（C-2/C-3/C-4，2026-12-01 22:22 轮）。
 *
 * 根因：collection-detail-view.tsx 里 favoriteSlugs / subscribedSlugs /
 * visitedSiteIds 三处 state 在渲染期初始化器里读 localStorage。SSR 首帧恒为
 * 空值，客户端首帧读到真值（曾收藏该合集 / 订阅过 / 逛过站内链接）即不一致，
 * React 19 判定水合失败、整树客户端重生成。修法（与 /favorites 同款）：
 * 首帧一律空值，挂载后 effect 再读盘。
 *
 * 跑法（e2e-local 起 Web :3200 / API :8900，不占 :3000/:8787）：
 *   修前复现：COLLECTION_EXPECT_HYDRATION=1 node scripts/e2e-local.mjs e2e/collection-hydration.spec.ts --project=desktop-chromium --retries=0
 *   修后复测：COLLECTION_EXPECT_HYDRATION=0 node scripts/e2e-local.mjs e2e/collection-hydration.spec.ts --project=desktop-chromium --retries=0
 *
 * 造数：E2E 每轮空库（写 search.spec.ts 同款中枢造数）。先在中枢建一个类目 +
 * 2 个站点（URL 必须与静态专题 ai-video-toolkit 的 act 站点 URL 一致，否则
 * 按幕列表里匹配不到、渲染不出 ✓ 已逛），再建同 slug 的专题并挂 2 个成员。
 * 种子是隔离 E2E 库里的测试行，不影响线上数据。
 * 种子手法：先干净加载一次取 2 个真实站点 id，再写盘、整页 reload（非客户端
 * 路由跳转），复现“下次整页加载即触发”的真实链路。
 */

const SLUG = 'ai-video-toolkit';
const FAVORITE_KEY = 'navhub_favorite_collections';
const SUBSCRIBED_KEY = 'navhub_subscribed_collections';
const visitedKey = (slug: string) => `navhub_collection_visited:${slug}`;

const SEED_SITES = [
  { url: 'https://runwayml.com', title: 'Runway' },
  { url: 'https://pika.art', title: 'Pika' },
];

const EXPECT_HYDRATION = process.env.COLLECTION_EXPECT_HYDRATION === '1';

async function apiBase(): Promise<string> {
  return `http://localhost:${Number(process.env.NAVHUB_API_PORT || 8787)}`;
}

interface Collected {
  hydrationErrors: string[];
  pageerrors: string[];
}

function attachCollectors(page: Page): Collected {
  const out: Collected = { hydrationErrors: [], pageerrors: [] };
  page.on('pageerror', (err) => {
    const msg = String(err?.message ?? err);
    out.pageerrors.push(msg);
    if (/hydrat/i.test(msg) || /Minified React error #(418|423|425)/.test(msg)) {
      out.hydrationErrors.push(`pageerror: ${msg}`);
    }
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/hydrat/i.test(text) || /Minified React error #(418|423|425)/.test(text)) {
      out.hydrationErrors.push(`console: ${text}`);
    }
  });
  return out;
}

async function collectSiteIds(page: Page): Promise<string[]> {
  const hrefs = await page.$$eval('a[href^="/site/"]', (as) =>
    as.map((a) => a.getAttribute('href') ?? ''),
  );
  const ids = [...new Set(hrefs.map((h) => decodeURIComponent(h.replace(/^\/site\//, ''))).filter(Boolean))];
  return ids;
}

async function seedLocalStorage(
  page: Page,
  ids: string[],
): Promise<void> {
  await page.evaluate(
    ({ favKey, subKey, visKey, slug, seedIds }) => {
      localStorage.setItem(favKey, JSON.stringify([slug]));
      localStorage.setItem(subKey, JSON.stringify([slug]));
      localStorage.setItem(visKey, JSON.stringify(seedIds));
    },
    {
      favKey: FAVORITE_KEY,
      subKey: SUBSCRIBED_KEY,
      visKey: visitedKey(SLUG),
      slug: SLUG,
      seedIds: ids,
    },
  );
}

/** 幂等造数：类目 → 2 站点 → 专题 + 2 成员（多 worker 重复跑也不红）。 */
async function seedCollection(req: APIRequestContext): Promise<void> {
  const base = await apiBase();
  const catsRes = await req.get(`${base}/api/categories`);
  expect(catsRes.status(), `列类目失败: ${await catsRes.text()}`).toBe(200);
  const cats = (await catsRes.json()) as Array<{ id: string; title: string; parentId?: string | null }>;
  // 站点只能挂叶子（一级根只作导航，见 routes/sites.ts）：建根 + 叶两级，站点挂叶上。
  let root = cats.find((c) => c.title === 'E2E合集根' && !c.parentId);
  if (!root) {
    const r = await req.post(`${base}/api/categories`, { data: { title: 'E2E合集根' } });
    expect(r.status(), `建根类目失败: ${await r.text()}`).toBe(201);
    root = (await r.json()) as { id: string; title: string; parentId?: string | null };
  }
  let category = cats.find((c) => c.title === 'E2E合集叶' && c.parentId === root!.id);
  if (!category) {
    const r = await req.post(`${base}/api/categories`, { data: { title: 'E2E合集叶', parentId: root!.id } });
    expect(r.status(), `建叶类目失败: ${await r.text()}`).toBe(201);
    category = (await r.json()) as { id: string; title: string; parentId?: string | null };
  }

  const siteIds: string[] = [];
  for (const seed of SEED_SITES) {
    const create = await req.post(`${base}/api/sites`, {
      data: { url: seed.url, title: seed.title, description: 'E2E 合集水合种子站点', categoryId: category!.id },
    });
    if (create.status() === 201) {
      const created = (await create.json()) as { id: string };
      siteIds.push(created.id);
      continue;
    }
    // 409 网址已存在：用搜索找回 id
    expect([201, 409], `建站点失败: ${await create.text()}`).toContain(create.status());
    const probe = await req.get(`${base}/api/search?q=${encodeURIComponent(seed.url)}&limit=5`);
    expect(probe.ok(), `搜种子站点失败: ${await probe.text()}`).toBeTruthy();
    const found = (await probe.json()) as { items?: Array<{ site?: { id?: string; url?: string }; url?: string; id?: string }> } | Array<{ url?: string; id?: string }>;
    const items = Array.isArray(found) ? found : (found.items ?? []);
    const hit = items.find(
      (i) => (i as { url?: string }).url === seed.url || (i as { site?: { url?: string } }).site?.url === seed.url,
    ) as { id?: string; site?: { id?: string } } | undefined;
    const id = hit?.id ?? hit?.site?.id;
    expect(id, `种子站点 ${seed.url} 已存在但找回 id 失败`).toBeTruthy();
    siteIds.push(id!);
  }

  const detail = await req.get(`${base}/api/collections/${SLUG}`);
  let collectionId: string;
  let existingSiteIds: string[] = [];
  if (detail.ok()) {
    const body = (await detail.json()) as { collection: { id: string }; sites: Array<{ id: string }> };
    collectionId = body.collection.id;
    existingSiteIds = body.sites.map((s) => s.id);
  } else {
    expect(detail.status(), `查专题失败: ${await detail.text()}`).toBe(404);
    const created = await req.post(`${base}/api/collections`, {
      data: { slug: SLUG, title: 'AI 视频创作工具箱', kind: 'topic', enabled: true },
    });
    expect(created.status(), `建专题失败: ${await created.text()}`).toBe(201);
    collectionId = ((await created.json()) as { id: string }).id;
  }
  for (const siteId of siteIds) {
    if (existingSiteIds.includes(siteId)) continue;
    const added = await req.post(`${base}/api/collections/${collectionId}/items`, { data: { siteId } });
    expect(added.status(), `挂专题成员失败: ${await added.text()}`).toBe(200);
  }
}

test.describe('合集详情页水合安全（C-2/C-3/C-4）', () => {
  test.beforeEach(async ({ playwright }) => {
    const req = await playwright.request.newContext();
    try {
      await seedCollection(req);
    } finally {
      await req.dispose();
    }
  });

  test('预置收藏+订阅+逛站 2 站：整页加载零水合报错，挂载后三处态与存储一致', async ({ page }) => {
    const collected = attachCollectors(page);

    // 第 1 次干净加载：取 2 个真实站点 id（逛站种子必须是真实 id 才会渲染 ✓ 已逛）。
    await page.goto(`/collections/${SLUG}`);
    await expect(page.getByRole('button', { name: '收藏合集' })).toBeVisible({ timeout: 60_000 });
    const firstIds = await collectSiteIds(page);
    expect(firstIds.length).toBeGreaterThanOrEqual(2);

    // 写盘后整页 reload：复现“下次整页加载即触发”的真实链路。
    // 收敛处理（E2E 缓存真相）：每轮 globalSetup 会清空重建 E2E 库（站点 id 每轮都
    // 是新的 UUID），而本页经 hubGetProbe（revalidate 60s + HUB_CACHE_TAG）取数；
    // 种子直接调中枢 API、不走 web 的 /api/hub 代理，不触发 revalidateTag，首载
    // 可能拿到上轮库的旧 id（stale-while-revalidate），reload 后才换成新 id。
    // 因此 reload 后按实际渲染的 id 重写一遍 visited 再 reload 一次收敛；两次
    // reload 只隔几秒，缓存状态不会再翻一次（60s 窗口）。
    await seedLocalStorage(page, firstIds.slice(0, 2));
    await page.reload();
    await expect(page.getByRole('button', { name: '收藏合集' })).toBeVisible({ timeout: 60_000 });
    const reloadedIds = await collectSiteIds(page);
    expect(reloadedIds.length).toBeGreaterThanOrEqual(2);
    if (JSON.stringify(reloadedIds) !== JSON.stringify(firstIds)) {
      await seedLocalStorage(page, reloadedIds.slice(0, 2));
      await page.reload();
      await expect(page.getByRole('button', { name: '收藏合集' })).toBeVisible({ timeout: 60_000 });
      const convergedIds = await collectSiteIds(page);
      expect(convergedIds).toEqual(reloadedIds);
    }

    // 挂载后三处态与存储一致（按钮的无障碍名是 aria-label，文案在内容里）。
    const favButton = page.getByRole('button', { name: '收藏合集' });
    const subButton = page.getByRole('button', { name: '订阅更新' });
    await expect(favButton).toHaveAttribute('aria-pressed', 'true');
    await expect(subButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('★ 已收藏合集')).toBeVisible();
    await expect(page.getByText('✓ 已订阅更新')).toBeVisible();
    await expect(page.getByText(/^已逛 2\/\d+ 站$/)).toBeVisible();
    await expect(page.getByText('✓ 已逛')).toHaveCount(2);
    const progressbar = page.getByRole('progressbar', { name: '逛站进度' });
    const now = Number((await progressbar.getAttribute('aria-valuenow')) ?? '0');
    expect(now).toBeGreaterThan(0);

    if (EXPECT_HYDRATION) {
      expect(collected.hydrationErrors.length).toBeGreaterThan(0);
    } else {
      expect(collected.hydrationErrors).toEqual([]);
      expect(collected.pageerrors).toEqual([]);
    }
  });

  test('存储为空：整页加载零水合报错，首帧与现版一致', async ({ page }) => {
    const collected = attachCollectors(page);
    await page.goto(`/collections/${SLUG}`);
    await expect(page.getByRole('button', { name: '收藏合集' })).toBeVisible({ timeout: 60_000 });
    const favButton = page.getByRole('button', { name: '收藏合集' });
    const subButton = page.getByRole('button', { name: '订阅更新' });
    await expect(favButton).toHaveAttribute('aria-pressed', 'false');
    await expect(subButton).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('☆ 收藏合集')).toBeVisible();
    await expect(page.getByText('订阅更新', { exact: true })).toBeVisible();
    await expect(page.getByText(/^已逛 0\/\d+ 站$/)).toBeVisible();
    await expect(page.getByText('✓ 已逛')).toHaveCount(0);
    expect(collected.hydrationErrors).toEqual([]);
    expect(collected.pageerrors).toEqual([]);
  });
});
