import { test, expect, devices } from '@playwright/test';
import { expandLegacyCategories } from './helpers';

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
  // 移动端首页的 h1 是短标题「58q8导航」，不是桌面版的「58q8网址导航大全」——
  // 断言放宽到品牌名，避免响应式文案差异把测试打红
  { path: '/', heading: /58q8/ },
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
    // #1666 胶囊改版后标准卡只在默认折叠的传统分类区渲染：先展开再断言原意图
    await expandLegacyCategories(page);
    const standardCards = page.locator('[data-card-variant="standard"]');
    await expect
      .poll(() => standardCards.count(), {
        timeout: 30_000,
        message: '展开传统分类后仍无标准卡=首页结构变了（非触屏操作栏回归）',
      })
      .toBeGreaterThan(0);
    await standardCards.first().scrollIntoViewIfNeeded();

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

  test('速览弹窗可钉入速览坞：首 tap 钉入后弹窗不关、坞内出现该站、再点取消', async ({ page }) => {
    await page.goto('/');
    // #1666 胶囊改版后标准卡只在默认折叠的传统分类区渲染：先展开再断言原意图
    await expandLegacyCategories(page);
    await expect
      .poll(() => page.locator('[data-card-variant="standard"]').count(), {
        timeout: 30_000,
        message: '展开传统分类后仍无标准卡=首页结构变了（非触屏操作栏回归）',
      })
      .toBeGreaterThan(0);

    const card = page.locator('[data-card-variant="standard"]').first();
    await card.scrollIntoViewIfNeeded();
    const bar = card.locator('.nav-card-actionbar').first();
    await expect(bar, '触屏下标准卡操作栏应已挂载可见').toBeVisible({ timeout: 20_000 });
    const peekButton = bar.getByRole('button', { name: /速览与行动：/ });
    const peekLabel = await peekButton.getAttribute('aria-label');
    const title = (peekLabel ?? '').replace(/^速览与行动：/, '');
    expect(title.length, '应能从速览按钮取到站点标题').toBeGreaterThan(0);
    const siteId = await card.getAttribute('data-navhub-site-id');
    expect(siteId, '卡片应带 data-navhub-site-id').not.toBeNull();

    // 本文件全程 Pixel 7（390px）：行内坞 `hidden md:flex` 不渲染，坞的移动端
    // 面孔是顶行「快捷坞」胶囊打开的「高频直达全集」弹窗；两者读同一份
    // speedSites。不要用 id="quick-access-tray" 定位——home-quick-dock /
    // quick-access-tray / speed-dial-dock 三处同名 id，首个匹配是移动端隐藏
    // 的 section（本用例初版即因此三项目全失败）。
    const dockDialog = page.getByRole('dialog', { name: /高频直达全集/ });
    const pinnedIds = () =>
      page.evaluate(() => {
        try {
          const raw = window.localStorage.getItem('navhub_home_diy_config_v3');
          const ids = raw ? JSON.parse(raw).speedDialPinnedIds : [];
          return Array.isArray(ids) ? (ids as string[]) : [];
        } catch {
          return [] as string[];
        }
      });
    const openDockDialog = async () => {
      await page.getByRole('button', { name: /快捷坞：极速置顶/ }).click();
      await expect(dockDialog, '移动端快捷坞全部弹窗应打开').toBeVisible({ timeout: 20_000 });
    };
    const closeDialog = async (dlg: ReturnType<typeof page.getByRole>) => {
      // 注意：不要用 Escape 关弹窗——tap 后按 Escape 在本用例里两次 10s 未关掉
      // 速览（键盘流 card-keyboard.spec.ts 里 Escape 是好的，疑似 tap 后焦点态
      // 差异，待 keyboard flake 专轮复核）；用右上角 Close 按钮关，确定性高。
      await dlg.getByRole('button', { name: 'Close' }).click();
      await expect(dlg, '弹窗应可关闭').toBeHidden({ timeout: 10_000 });
    };

    // 基线：坞兜底填充可能已含该站（Top 9 兜底），先记基线；钉入后坞内恰好
    // 1 个、且不重复；取消后回到基线。光断言「出现」会在兜底已含时假绿。
    await openDockDialog();
    const baseline = await dockDialog.getByRole('link', { name: title }).count();
    await closeDialog(dockDialog);

    await peekButton.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog, '首击速览应打开对话框').toBeVisible({ timeout: 20_000 });

    // 钉入：用 tap 走真实触屏首击路径（W7-② 置顶/收藏首 tap 覆盖的同款要求）。
    const pinButton = dialog.getByRole('button', { name: `钉入速览坞：${title}` });
    await expect(pinButton, '弹窗里应有钉入速览坞按钮').toBeVisible();
    await pinButton.tap();
    // 弹窗不关，且按钮翻成已钉入态（原地可取消）。
    await expect(dialog, '钉入后弹窗应仍开着').toBeVisible();
    await expect(
      dialog.getByRole('button', { name: `从速览坞取消固定：${title}` }),
    ).toBeVisible();
    // 钉选落盘 + 坞内恰好出现一次（不重复）。
    await expect.poll(pinnedIds, '钉选应落盘到本地 DIY 配置').toContain(siteId);
    await closeDialog(dialog);
    await openDockDialog();
    await expect(dockDialog.getByRole('link', { name: title }), '钉入后全部弹窗内应恰好出现该站一次').toHaveCount(1);
    await closeDialog(dockDialog);

    // 再点一次取消钉入：按钮翻回，落盘清除，坞回到基线。
    await peekButton.click();
    await expect(dialog, '重开速览应打开对话框').toBeVisible({ timeout: 20_000 });
    await dialog.getByRole('button', { name: `从速览坞取消固定：${title}` }).tap();
    await expect(dialog, '取消钉入后弹窗应仍开着').toBeVisible();
    await expect(
      dialog.getByRole('button', { name: `钉入速览坞：${title}` }),
    ).toBeVisible();
    await expect.poll(pinnedIds, '取消钉入应从本地 DIY 配置清除').not.toContain(siteId);
    await closeDialog(dialog);
    await openDockDialog();
    await expect(dockDialog.getByRole('link', { name: title }), '取消钉入后全部弹窗内应回到基线').toHaveCount(baseline);
    await closeDialog(dockDialog);
  });
});

