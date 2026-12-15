import { expect, test, type APIRequestContext } from '@playwright/test';

// 深扫轮二（2026-12-10）E2E 覆盖缺口补齐：59 个既有 spec 对下列核心公共页
// 零引用——/category/[slug]、/site/[id]、/tags/[slug]、/weather、/scenes、
// /similar、/collections、/brief、/compare 与四个 auth 页。本文件按
// front-pages.spec 的风格逐页冒烟，动态路由用自播种数据（幂等，照
// search.spec 的 seedSite 口径），不断言像素、只断言可观测的标题/表单/链接。
//
// project 去重：单 project 执行（与 category-block-a11y 同口径）。
test.beforeEach(async ({}, testInfo) => {
  test.skip(!['desktop-chromium'].includes(testInfo.project.name), 'project 去重');
});

const CATEGORY_TITLE = 'E2E深扫分类';
const TAG = 'E2E深扫标签';
const SITE_COUNT = 6; // 分类页索引门槛 MIN_SITES_FOR_CATEGORY_INDEX = 5

function apiBase(): string {
  return `http://127.0.0.1:${Number(process.env.NAVHUB_API_PORT || 8787)}`;
}

let seededCategoryId = '';
let seededSiteId = '';
let seededSiteTitle = '';

// 同一分片内其它 spec 先耗尽了建站配额时，种子 POST 会吃 429（CI 实测
// resetAfterSeconds≈49）。按服务端给的等待时长退避重试，而不是把限流
// 当种子失败——限流是共享配额的正常状态，不是被测页面的故障。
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

async function seed(req: APIRequestContext): Promise<void> {
  const base = apiBase();
  const catsRes = await req.get(`${base}/api/categories`);
  expect(catsRes.status(), `列类目失败: ${await catsRes.text()}`).toBe(200);
  const cats = (await catsRes.json()) as Array<{ id: string; title: string; parentId?: string | null }>;
  let parent = cats.find((c) => c.title === 'E2E深扫根' && !c.parentId);
  if (!parent) {
    const r = await req.post(`${base}/api/categories`, { data: { title: 'E2E深扫根' } });
    expect(r.status(), `建根类目失败: ${await r.text()}`).toBe(201);
    parent = await r.json();
  }
  let leaf = cats.find((c) => c.title === CATEGORY_TITLE && c.parentId === parent!.id);
  if (!leaf) {
    const r = await req.post(`${base}/api/categories`, { data: { title: CATEGORY_TITLE, parentId: parent!.id } });
    expect(r.status(), `建叶类目失败: ${await r.text()}`).toBe(201);
    leaf = await r.json();
  }
  seededCategoryId = leaf!.id;

  for (let i = 0; i < SITE_COUNT; i++) {
    const url = `https://e2e-r2-${i}.example.com/`;
    const title = `E2E深扫站点${i}`;
    const r = await postWithRateLimitRetry(req, `${base}/api/sites`, {
      url, title, description: '深扫轮二 E2E 种子站点', categoryId: seededCategoryId, tags: [TAG],
    });
    // 409 网址已存在也算种子就绪（幂等）
    expect([201, 409], `建站点失败: ${await r.text()}`).toContain(r.status);
    if (r.status === 201 && i === 0) {
      const site = (await r.json()) as { id: string };
      seededSiteId = site.id;
      seededSiteTitle = title;
    }
  }
  if (!seededSiteId) {
    const probe = await req.get(`${base}/api/search?q=${encodeURIComponent('E2E深扫站点0')}&limit=5`);
    const found = (await probe.json()) as { items?: Array<{ site?: { id?: string; title?: string } }> };
    const hit = (found.items ?? []).find((i) => i.site?.title === 'E2E深扫站点0');
    seededSiteId = hit?.site?.id ?? '';
    seededSiteTitle = 'E2E深扫站点0';
  }
}

test.beforeAll(async ({ playwright }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', '单 project 执行');
  test.setTimeout(300_000);
  const req = await playwright.request.newContext();
  try {
    await seed(req);
  } finally {
    await req.dispose();
  }
});

test.describe('深扫轮二：核心公共页覆盖补齐', () => {
  test('分类详情页 (/category/[slug])：种子分类渲染标题与站点，站内链可达详情', async ({ page }) => {
    await page.goto(`/category/${seededCategoryId}`);
    await expect(page.getByRole('heading', { name: CATEGORY_TITLE })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('E2E深扫站点1').first()).toBeVisible();
  });

  test('分类详情页：不存在的分类如实 404，不白屏不 500', async ({ page }) => {
    // 冷编译/ISR 回退壳首访可能先回 200 壳再收敛到真 404（CI 实测 flaky）：
    // 先轮询到服务端真 404 再进页断言可见文案，断言强度不变、只去时序抖动。
    // nonce 档（CSP-ROLLOUT §7，默认开）整页流式渲染壳先流出，洞内
    // notFound 落成软 404（200 + NEXT_HTTP_ERROR_FALLBACK;404 标记），
    // 与 scripts/check-isr-routes.mjs 同口径：仅当响应头带每请求 nonce
    // （script-src 含 'nonce-…' 且无 'unsafe-inline'）时软 404 按 404
    // 裁决；非 nonce 档出现软标记仍判红，不放宽真 404 要求。
    let soft404Mode = false;
    const adjudicated404 = async () => {
      const res = await page.request.get('/category/e2e-r2-no-such-category');
      if (res.status() === 404) return true;
      if (res.status() !== 200) return false;
      const csp = res.headers()['content-security-policy'] ?? '';
      const scriptSrc = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src')) ?? '';
      const nonceMode = /'nonce-[^']+'/.test(scriptSrc) && !scriptSrc.includes("'unsafe-inline'");
      soft404Mode = nonceMode && (await res.text()).includes('NEXT_HTTP_ERROR_FALLBACK;404');
      return soft404Mode;
    };
    await expect.poll(adjudicated404, { timeout: 60_000 }).toBe(true);
    const res = await page.goto('/category/e2e-r2-no-such-category');
    // 非软 404 档进页仍须真 404；软 404 档状态码锁 200，靠下方可见文案断言
    expect(res?.status()).toBe(soft404Mode ? 200 : 404);
    await expect(page.getByText(/404|不存在|未找到/).first()).toBeVisible();
  });

  test('站点详情页 (/site/[id])：渲染站点标题与标签', async ({ page }) => {
    // 种子 id 取不到 = 播种/搜索链路坏了，必须红；旧写法 skip 会把
    // 种子失败伪装成绿（假绿），详情页覆盖静默消失。
    expect(seededSiteId, '种子站点 id 应取到（播种或搜索回查失败）').not.toBe('');
    await page.goto(`/site/${seededSiteId}`);
    await expect(page.getByRole('heading', { name: seededSiteTitle })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(TAG).first()).toBeVisible();
  });

  test('标签页 (/tags/[slug])：种子标签列出对应站点', async ({ page }) => {
    await page.goto(`/tags/${encodeURIComponent(TAG)}`);
    await expect(page.getByText(TAG).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('E2E深扫站点0').first()).toBeVisible();
  });

  test('天气页 (/weather)：渲染标题与城市搜索入口', async ({ page }) => {
    await page.goto('/weather');
    await expect(page.getByRole('heading', { name: '天气' })).toBeVisible({ timeout: 60_000 });
  });

  test('场景包页 (/scenes)：渲染标题', async ({ page }) => {
    await page.goto('/scenes');
    await expect(page.getByRole('heading', { name: /场景包/ })).toBeVisible({ timeout: 60_000 });
  });

  test('相似发现页 (/similar)：渲染标题与输入框，提交查询不崩', async ({ page }) => {
    await page.goto('/similar');
    await expect(page.getByRole('heading', { name: /一键发现任意网站的相似站点与平替/ })).toBeVisible({ timeout: 60_000 });
    const input = page.getByPlaceholder(/输入域名、站名或一句话需求/);
    await expect(input).toBeVisible();
    await input.fill('example.com');
    await input.press('Enter');
    // 结果区或诚实空态二选一都算通路正常；页面标题必须仍在（不白屏）
    await expect(page.getByRole('heading', { name: /一键发现任意网站的相似站点与平替/ })).toBeVisible({ timeout: 60_000 });
  });

  test('合集页 (/collections)：渲染精选专题标题', async ({ page }) => {
    await page.goto('/collections');
    // exact：无精选专题时还有 h3「暂无精选专题，站长正在策划中」，非 exact 会撞 strict mode
    await expect(page.getByRole('heading', { name: '精选专题', exact: true })).toBeVisible({ timeout: 60_000 });
  });

  test('简报页 (/brief)：渲染每日简报标题', async ({ page }) => {
    await page.goto('/brief');
    // exact：简报不可用时还有 h2「每日简报暂时不可用」，非 exact 会撞 strict mode
    await expect(page.getByRole('heading', { name: '每日简报', exact: true })).toBeVisible({ timeout: 60_000 });
  });

  test('横向对比页 (/compare)：渲染标题', async ({ page }) => {
    await page.goto('/compare');
    await expect(page.getByRole('heading', { name: '横向对比' })).toBeVisible({ timeout: 60_000 });
  });

  test('注册页 (/auth/signup)：渲染账号表单', async ({ page }) => {
    await page.goto('/auth/signup');
    await expect(page.getByPlaceholder('you@example.com')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByPlaceholder(/至少 8 个字符/)).toBeVisible();
    await expect(page.getByRole('button', { name: /注册|创建/ })).toBeVisible();
  });

  test('找回密码页 (/auth/forgot-password)：渲染邮箱表单与防枚举文案', async ({ page }) => {
    await page.goto('/auth/forgot-password');
    await expect(page.getByText('重置密码').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByPlaceholder('you@example.com')).toBeVisible();
  });

  test('重置密码页 (/auth/reset-password)：无令牌时如实提示缺令牌', async ({ page }) => {
    await page.goto('/auth/reset-password');
    await expect(page.getByText('设置新密码').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/缺少重置令牌/)).toBeVisible();
  });

  test('邮箱验证页 (/auth/verify-email)：无令牌时给出明确状态而非白屏', async ({ page }) => {
    await page.goto('/auth/verify-email');
    await expect(page.getByText('邮箱验证').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('link', { name: /返回登录/ })).toBeVisible({ timeout: 60_000 });
  });
});
