import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { clickUntilVisible, postWithRateLimitRetry, pressUntilVisible } from './helpers';

async function openSearch(page: Page) {
  // 移动端（<640）搜索收为图标钮：真实用户先点「打开搜索」展开搜索行，
  // placeholder 触发钮才进无障碍树；桌面端图标钮 sm:hidden 不在树里。
  // 两入口互斥，等任一可见再分流（isVisible 即时查会撞水合竞态）。
  const mobileEntry = page.getByRole('button', { name: '打开搜索' });
  const trigger = page.getByRole('searchbox', { name: /搜索站点、标签或拼音/ });
  const entry = await Promise.race([
    mobileEntry.waitFor({ state: 'visible', timeout: 15_000 }).then(() => 'mobile' as const),
    trigger.waitFor({ state: 'visible', timeout: 15_000 }).then(() => 'desktop' as const),
  ]);
  const input = page.locator('[data-search-input]');
  if (entry === 'mobile') {
    // 首点可能丢在未水合的图标钮上（round9 CI 实证）：轮询点按直到
    // 触发钮或输入框出现，探针二选一取并集定位
    await clickUntilVisible(mobileEntry, trigger.or(input));
  }
  // 点图标会连发 focus-search，面板可能直接挂载（触发钮一闪而过甚至不出现）；
  // 触发钮与输入框任一可见即可继续，输入框已在就不必再点触发钮。
  const mounted = await Promise.race([
    trigger.waitFor({ state: 'visible', timeout: 15_000 }).then(() => 'trigger' as const),
    input.waitFor({ state: 'visible', timeout: 15_000 }).then(() => 'input' as const),
  ]);
  if (mounted === 'trigger') {
    // 触发钮首点同样可能丢在未水合节点上：轮询点按直到输入框出现
    await clickUntilVisible(trigger, input);
  }
  await expect(input).toBeVisible();
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-search-input]');
    return !!el && Object.keys(el).some((key) => key.startsWith('__reactFiber$'));
  });
  return input;
}

test.describe('核心旅程 1：首页检索与即输即算意图微部件', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('页面成功加载且包含导航中枢标题与检索框', async ({ page }) => {
    await expect(page).toHaveTitle(/Nav|导航/i);
    const searchInput = await openSearch(page);
    await expect(searchInput).toBeVisible();
  });

  test('支持快捷键激活检索框并触发即输即算意图卡片 (Speculative Intent)', async ({ page }) => {
    // 聚焦检索框
    const searchInput = await openSearch(page);

    // 输入 JSON 串触发即输即算格式化 / 验证意图微部件
    await searchInput.fill('{"name":"navhub"}');
    // 等待即输即算意图卡片渲染（2026-11-30 改名：0-RTT 推测执行 → 即输即算，断言按新文案改写）
    await expect(page.locator('text=即输即算').first()).toBeVisible();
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

test.describe('冷启动搜索快捷键：首访第一次 ⌘K 不应静默失灵', () => {
  test('冷启动直接按 ⌘/Ctrl+K，懒挂载的顶栏搜索框应出现并获得焦点', async ({ page }) => {
    // 刚 goto 完不做任何点击/等待交互：顶栏搜索框此时是 ssr:false 的懒占位 button，
    // [data-search-input] 还不在 DOM 里——这正是此前静默失灵的触发条件。
    await page.goto('/');
    // 等 React 水合把全局网守的 keydown 监听挂上（网守在 useEffect 里注册）。
    // 仍不点击搜索框，[data-search-input] 保持未挂载——测的正是兜底路径。
    // 入口形态随视口：桌面是 placeholder 触发钮，移动端是「打开搜索」图标钮，
    // 两者互斥（另一方 display:none 不进无障碍树），等任一可见 + 水合即可。
    await expect(page.getByRole('button', { name: '打开搜索' }).or(page.getByRole('searchbox', { name: /搜索站点、标签或拼音/ })).first()).toBeVisible();
    await page.waitForFunction(() => {
      const trigger = document.querySelector('input[aria-label^="搜索站点、标签或拼音"], button[aria-label="打开搜索"]');
      return !!trigger && Object.keys(trigger).some((key) => key.startsWith('__reactFiber$'));
    });
    const input = page.locator('[data-search-input]');
    // fiber 挂上不等于网守 keydown 监听已注册（效应晚于水合渲染）：
    // 首按可能静默失灵，轮询重按直到输入框出现（探针未现才重按）
    await pressUntilVisible(page, 'ControlOrMeta+k', input);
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

    // 重新打开后切到「AI 找站」tab 再按 Esc 也应立即收起。
    // Esc 分级口径（search-command-panel-1130）：有内容时首按 Esc 先清空
    // 查询（结果面板随之收起、建议面板接替），故重开后须重新输入才有结果面板
    await searchInput.fill('deepseek');
    await expect(page.locator('#navhub-search-results-panel')).toBeVisible({ timeout: 10_000 });
    await clickUntilVisible(
      page.locator('#navhub-search-results-panel').getByRole('tab', { name: 'AI 找站' }),
      page.locator('#navhub-search-ai-panel'),
    );
    await expect(page.locator('#navhub-search-ai-panel')).toBeVisible({ timeout: 5_000 });
    // Esc 分级：有查询时首按先清空、再按才关面板；连按到收起为止，
    // 终局断言不变（AI 面板必须收起、不再遮挡下方工作区切换）
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.keyboard.press('Escape');
      const hidden = await expect(page.locator('#navhub-search-ai-panel'))
        .toBeHidden({ timeout: 2_000 })
        .then(() => true)
        .catch(() => false);
      if (hidden) break;
    }
    await expect(page.locator('#navhub-search-ai-panel')).toBeHidden({ timeout: 5_000 });
  });
});

test.describe('移动端搜索入口（390）：图标展开与 ⌘K 展开', () => {
  // 2026-12-05 守卫：<640 时 placeholder 触发钮在 hidden 容器里不在无障碍树，
  // 入口是「打开搜索」图标钮。两条真实路径都须走通：
  // ① 点图标 → 搜索行展开 → 输入框可见聚焦 → 输入出结果面板；
  // ② 冷启动 ⌘K → focus-search 须同步展开搜索行（此前只挂载面板，
  // 输入框留在 display:none 祖先里不可见、聚焦无效，静默失灵）。
  test.use({ viewport: { width: 390, height: 844 } });

  test('点「打开搜索」图标 → 输入框可见聚焦 → 输入出结果面板', async ({ page }) => {
    await page.goto('/');
    const entry = page.getByRole('button', { name: '打开搜索' });
    await expect(entry).toBeVisible();
    const input = page.locator('[data-search-input]');
    // 首点可能丢在未水合图标钮上：轮询点按直到输入框出现
    await clickUntilVisible(entry, input);
    await expect(input).toBeVisible({ timeout: 10_000 });
    await expect(input).toBeFocused();
    await input.fill('deepseek');
    await expect(page.locator('#navhub-search-results-panel')).toBeVisible({ timeout: 10_000 });
  });

  test('冷启动 ⌘K 展开移动搜索行，输入框可见且聚焦', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: '打开搜索' })).toBeVisible();
    await page.waitForFunction(() => {
      const trigger = document.querySelector('button[aria-label="打开搜索"]');
      return !!trigger && Object.keys(trigger).some((key) => key.startsWith('__reactFiber$'));
    });
    const input = page.locator('[data-search-input]');
    await pressUntilVisible(page, 'ControlOrMeta+k', input);
    await expect(input).toBeVisible({ timeout: 10_000 });
    await expect(input).toBeFocused();
  });
});


/**
 * 搜索结果卡一键收藏 AC-F2/F3/F4（CHECK-收藏可达性 §2.1，QA 归口）。
 *
 * 造数：E2E 每轮空库，先在**中枢**建一个叶子类目 + 一个站点，让 /api/search?q=
 * 有真实结果可点（search 走 DB sites 表，不读导航基线 JSON）。dev 模式 authRequired=false
 * 匿名即有 write scope（server.ts:526）；端口与 playwright.config 的 API_PORT 同源。
 * 收藏是 localStorage 语义（navhub.favorites.v1），reload 与跨页仍在同一个 browser context。
 */
test.describe('搜索结果卡一键收藏（AC-F2/F3/F4）', () => {
  const SITE_TITLE = 'E2E 收藏可达性测试站';
  const SITE_URL = 'https://e2e-favorite-reachability.example.com';
  let seeded = false;

  async function apiBase(): Promise<string> {
    return `http://localhost:${Number(process.env.NAVHUB_API_PORT || 8787)}`;
  }

  async function seedSite(req: APIRequestContext): Promise<void> {
    const base = await apiBase();
    // 幂等：3 个 project 各自 worker 会重新加载模块，seeded 不共享；先把已存在的
    // 类目/站点查出来复用，避免重复建导致「同级已存在」或「网址已存在」而红。
    const catsRes = await req.get(`${base}/api/categories`);
    expect(catsRes.status(), `列类目失败: ${await catsRes.text()}`).toBe(200);
    const cats = (await catsRes.json()) as Array<{ id: string; title: string; parentId?: string | null }>;
    let parent = cats.find((c) => c.title === 'E2E根' && !c.parentId);
    if (!parent) {
      const r = await req.post(`${base}/api/categories`, { data: { title: 'E2E根' } });
      expect(r.status(), `建类目失败: ${await r.text()}`).toBe(201);
      parent = await r.json();
    }
    let leaf = cats.find((c) => c.title === 'E2E叶' && c.parentId === parent!.id);
    if (!leaf) {
      const r = await req.post(`${base}/api/categories`, { data: { title: 'E2E叶', parentId: parent!.id } });
      expect(r.status(), `建叶类目失败: ${await r.text()}`).toBe(201);
      leaf = await r.json();
    }
    // 站点：先查 /api/search 是否已经能搜到，能就跳过建站（幂等）
    const probe = await req.get(`${base}/api/search?q=${encodeURIComponent('E2E 收藏可达性')}&limit=5`);
    if (probe.ok()) {
      const found = (await probe.json()) as { items?: Array<{ site?: { url?: string } }> } | Array<{ url?: string }>;
      const items = Array.isArray(found) ? found : (found.items ?? []);
      if (items.some((i) => (i as { url?: string }).url === SITE_URL || (i as { site?: { url?: string } }).site?.url === SITE_URL)) {
        seeded = true;
        return;
      }
    }
    const siteRes = await postWithRateLimitRetry(req, `${base}/api/sites`, {
      url: SITE_URL, title: SITE_TITLE, description: 'E2E 收藏可达性种子站点', categoryId: leaf!.id,
    });
    // 409 网址已存在也算种子就绪；429 已在 helper 内按 retryAfterSeconds 退避重试
    expect([201, 409], `建站点失败: ${await siteRes.text()}`).toContain(siteRes.status);
    seeded = true;
  }

  test.beforeEach(async ({ page, playwright }) => {
    const req = await playwright.request.newContext();
    try { await seedSite(req); } finally { await req.dispose(); }
    await page.goto(`/search?q=${encodeURIComponent('E2E 收藏可达性')}`);
    await expect(page.getByRole('link', { name: SITE_TITLE }).first()).toBeVisible({ timeout: 60_000 });
  });

  test('AC-F2：点星标 → 变「取消收藏」→ reload → /favorites 可见该站', async ({ page }) => {
    const row = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: SITE_TITLE }) }).first();
    const star = row.getByRole('button', { name: /收藏|取消收藏/ }).first();
    await expect(star).toHaveCount(1);
    await star.click();
    // 点击后同一按钮的 aria-label 切成"取消收藏"（FavoriteButton 的 toggled 语义）
    await expect(row.getByRole('button', { name: /取消收藏/ })).toBeVisible();
    // 持久化：刷新后仍在收藏态（收藏走 localStorage navhub.favorites.v1）
    await page.reload();
    await expect(page.getByRole('button', { name: /取消收藏/ }).first()).toBeVisible({ timeout: 60_000 });
    // 跨页可见：/favorites 列表出现该站标题
    await page.goto('/favorites');
    await expect(page.getByText(SITE_TITLE).first()).toBeVisible({ timeout: 60_000 });
  });

  test('AC-F3：点星标不导航、不新开标签', async ({ page, context }) => {
    const row = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: SITE_TITLE }) }).first();
    const star = row.getByRole('button', { name: /收藏|取消收藏/ }).first();
    const beforeUrl = page.url();
    await star.click();
    await expect(row.getByRole('button', { name: /取消收藏/ })).toBeVisible();
    expect(page.url()).toBe(beforeUrl);
    expect(context.pages()).toHaveLength(1);
  });

  test('AC-F4：收藏存储被破坏时点星标给出 destructive 提示且不崩', async ({ page }) => {
    // 预置一段"有数据但读不出来"的收藏值 → parseFavorites 判 corrupt →
    // getFavoritesStorageBlocked() 返回原因 → FavoriteButton 点击走 toast 分支。
    await page.evaluate(() => localStorage.setItem('navhub.favorites.v1', '{not-json'));
    await page.reload();
    await expect(page.getByRole('link', { name: SITE_TITLE }).first()).toBeVisible({ timeout: 60_000 });
    const row = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: SITE_TITLE }) }).first();
    await row.getByRole('button', { name: /收藏|取消收藏/ }).first().click();
    await expect(page.getByText('这一下没能保存').first()).toBeVisible({ timeout: 15_000 });
    // 失败不阻断：页面仍在搜索结果、URL 不变
    expect(page.url()).toContain('/search');
  });
});
