import { test, expect, devices } from '@playwright/test';

/**
 * 移动端回归冒烟（2026-11-10）。
 *
 * ## 为什么单独加这一层
 *
 * 现有的 23 个 spec / 80 个用例**全部只在 desktop-chrome 下跑**。
 * 这个仓库做过大量响应式修复（安全区、触摸拖拽、移动导航），
 * 但**没有任何自动化测试防止它被改回去**——这正是"今天没问题、明天悄悄坏掉"的典型。
 *
 * ## 为什么不加一个 Playwright project
 *
 * 加 project 会让现有 80 个桌面用例**全部在移动视口再跑一遍**，
 * E2E 墙钟从 6.9 分钟翻倍，而其中大部分用例（管理后台、Token 管理、恢复任务）
 * 与视口无关。这里只挑**真正受布局影响的 8 个前台页面**跑冒烟。
 *
 * ## 断言的取舍
 *
 * 只断言两件**确定会坏、且坏了用户立刻能感知**的事：
 *   1. 没有横向溢出（scrollWidth > innerWidth）；
 *   2. 首屏有可见的主标题、且没有 JS 报错。
 *
 * 不断言具体像素与元素位置——那会把测试变成"改样式就红"的拖累，
 * 而这类断言在响应式重构时几乎全是噪声。
 */

/** 用 Pixel 7 做代表：390×915，属于当前安卓主流尺寸 */
test.use({ ...devices['Pixel 7'] });

const MOBILE_ROUTES: Array<{ path: string; heading: RegExp }> = [
  // 移动端首页的 h1 是短标题「山羊胡导航」，不是桌面版的「山羊胡网址导航大全」——
  // 断言放宽到品牌名，避免响应式文案差异把测试打红
  { path: '/', heading: /山羊胡/ },
  { path: '/category', heading: /分类总览/ },
  { path: '/sites', heading: /全部站点目录/ },
  { path: '/hot', heading: /精选风向标|趋势榜/ },
  { path: '/tags', heading: /技术标签/ },
  { path: '/marketplace', heading: /插件市场/ },
  { path: '/me', heading: /用户中心/ },
  { path: '/graph', heading: /关系图谱|平替雷达/ },
];

test.describe('移动端布局冒烟（Pixel 7）', () => {
  test('粗指针下推广与首页快捷入口具备 44px 触控高度', async ({ page }) => {
    await page.goto('/sites');
    const promo = page.getByRole('note').filter({ hasText: '除了工具网站，还想看技术视频教程？' });
    const cta = promo.getByRole('link', { name: /探索精选视频库/ });
    const close = promo.getByRole('button', { name: /关闭此提示/ });
    await expect(cta).toBeVisible();
    await expect(close).toBeVisible();
    for (const target of [cta, close]) {
      const box = await target.boundingBox();
      expect(box, '触控目标应参与布局').not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(43.5);
    }
    expect((await close.boundingBox())!.width).toBeGreaterThanOrEqual(43.5);

    await page.goto('/');
    const workspace = page.getByRole('button', { name: '切换工作区与快捷功能' });
    const quickDock = page.getByRole('button', { name: /快捷坞：极速置顶/ });
    await expect(workspace).toBeVisible();
    await expect(quickDock).toBeVisible();
    for (const target of [workspace, quickDock]) {
      const box = await target.boundingBox();
      expect(box, '触控目标应参与布局').not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(43.5);
    }
  });

  test('隐藏快捷坞模块时移动端入口与桌面坞都不渲染', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('navhub_feature_mask_v1', JSON.stringify({ hiddenModules: ['mod:speed-dial'] }))
    })
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: /快捷坞：极速置顶/ })).toHaveCount(0)
    await expect(page.locator('[data-feature-id="mod:speed-dial"]')).toHaveCount(0)
  })

  for (const { path, heading } of MOBILE_ROUTES) {
    test(`${path} 无横向溢出且主标题可见`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));

      await page.goto(path);

      // 主标题可见：用正则放宽文案，避免文案微调就把测试打红
      await expect(page.getByRole('heading', { level: 1 }).first()).toContainText(heading, {
        timeout: 20_000,
      });

      // 横向溢出：这是移动端最常见、用户最难受的布局问题
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      // 允许 2px 容差：亚像素舍入会带来 1px 误差，不是真溢出
      expect(
        overflow.scrollWidth,
        `${path} 横向溢出：scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`,
      ).toBeLessThanOrEqual(overflow.innerWidth + 2);

      expect(errors, `${path} 出现 JS 报错`).toEqual([]);
    });
  }
});

test.describe('触屏卡片操作栏（2026-12-01 进化轮）', () => {
  test('标准卡操作栏无需悬停即可见、可点：置顶 / 速览', async ({ page }) => {
    await page.goto('/');

    // 标准卡（默认模式）根节点带 data-card-variant="standard"；其操作栏
    // 在触屏上无需任何悬停/点按就应已挂载且可见（挂载由 engaged 门放行，
    // 可见由 globals.css 的 (hover: none), (any-pointer: coarse) 兜底）。
    const bar = page.locator('[data-card-variant="standard"] .nav-card-actionbar').first();
    await expect(bar, '触屏下标准卡操作栏应已挂载可见').toBeVisible({ timeout: 20_000 });

    // 栏内两个手机端可见按钮都可点（钉入速览坞只在 DIY 排版编辑态渲染，
    // 首页正常态没有；隐藏/固定到工作台/复制链接是 hidden sm:inline-flex，手机端不提供）
    await expect(bar.getByRole('button', { name: /置顶在当前分类首位：/ })).toBeVisible();
    await expect(bar.getByRole('button', { name: /速览与行动：/ })).toBeVisible();
    // 计算样式上可点（pointer-events: auto），不只是视觉可见
    expect(await bar.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('auto');

    // 点速览：点击应被按钮消费（preventDefault + stopPropagation），不穿透到整卡外链，
    // 且对话框应在首击即打开。2026-12-01 根因修复前：标准卡 engaged 翻转会把根元素
    // 从 SiteCard 换成 Tooltip，React 卸载重挂吞掉落在 down→up 之间的 click，
    // 对话框 20 秒内不出现（上轮三轮实测 1/3 成功）；修后根类型不变，首击必开。
    // 点击穿透到外链是上轮修复要防的回归（栏挂载后按钮必须真实接住点击），此处不断言
    // 消费而不断言对话框——对话框打开本身即证明点击被按钮消费。
    const urlBefore = page.url();
    const pagesBefore = page.context().pages().length;
    await bar.getByRole('button', { name: /速览与行动：/ }).click();
    await expect(page.getByRole('dialog'), '首击速览应打开对话框').toBeVisible({ timeout: 20_000 });
    expect(page.context().pages()).toHaveLength(pagesBefore);
    expect(page.url()).toBe(urlBefore);
  });
});
