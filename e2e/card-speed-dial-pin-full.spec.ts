import { test, expect, type Page, type Locator } from '@playwright/test';

/**
 * 卡片侧「钉入速览坞」满额 E2E（2026-12-01 进化轮，0922 轮遗留补写）。
 *
 * 背景：速览坞上限 9 个。0922 轮把卡片侧 toggle 改成三态（满额返回 'full'
 * 且不写盘），toast 按返回值走满额文案「速览坞已满（9 个）」；单元测试
 * 6 用例已锁源码口径（test/card-speed-dial-pin.test.ts），弹窗侧
 * peek-speed-dial-pin.test.ts 另有 6 用例。本文件补最后一块：真实浏览器
 * 里满 9 个后在卡片上点第 10 个钉入，端到端验证 toast、不写盘、坞数、
 * 按钮态四件事同时成立。
 *
 * 两条路径（卡片侧 Zap 按钮只在 DIY 编辑态渲染，标准卡该按钮是死代码，
 * 故两条路径都走 DIY 编辑态下的变体卡）：
 *   1. 杂志模式（magazine）：左侧彩带社论卡，data-diy-inline-controls="magazine"；
 *   2. DIY 编辑态路径（list）：清单行卡，data-diy-inline-controls="list"，
 *      代表全部走变体 inline-controls 的 DIY 编辑态钉入链路。
 *
 * 断言口径与弹窗侧 E2E（e2e/mobile-layout.spec.ts「速览弹窗可钉入速览坞」）
 * 一致：落盘读 navhub_home_diy_config_v3 的 speedDialPinnedIds；坞内
 * 计数读「高频直达全集」弹窗内的链接数；toast 文案与弹窗侧逐字一致。
 */

const DIY_CONFIG_KEY = 'navhub_home_diy_config_v3';
// 兼容本地 macOS 与 GitHub Actions Linux CI 的快捷键修饰符
const MOD_KEY = process.platform === 'darwin' ? 'Meta' : 'Control';

const FULL_TOAST_TITLE = '速览坞已满（9 个）';
const FULL_TOAST_DESC = '先从速览坞移出一个站点，再钉入新站。';
const SPEED_DIAL_LIMIT = 9;

/** 等待首页水合、首批卡片渲染就绪 */
async function waitForHomeReady(page: Page) {
  await page.waitForSelector('[data-testid="site-display-mode-trigger"]', {
    state: 'visible',
    timeout: 60_000,
  });
  await page.waitForSelector('[data-navhub-site-id]', {
    state: 'visible',
    timeout: 60_000,
  });
}

/** 读本地 DIY 配置里的钉选 id 列表 */
async function pinnedIds(page: Page): Promise<string[]> {
  return page.evaluate((key) => {
    try {
      const raw = window.localStorage.getItem(key);
      const ids = raw ? JSON.parse(raw).speedDialPinnedIds : [];
      return Array.isArray(ids) ? (ids as string[]) : [];
    } catch {
      return [] as string[];
    }
  }, DIY_CONFIG_KEY);
}

/**
 * 按 DOM 顺序收集已渲染卡片（去重）。截断的分组只露前 N 张，往下滚会
 * 触发懒加载；滚 6 次还不够就返回已有数量，由调用方断言。
 */
async function collectSiteCards(
  page: Page,
  need: number,
): Promise<Array<{ id: string; title: string }>> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const cards = await page.evaluate(() => {
      const out: Array<{ id: string; title: string }> = [];
      const seen = new Set<string>();
      for (const el of Array.from(
        document.querySelectorAll<HTMLElement>('[data-navhub-site-id]'),
      )) {
        const id = el.getAttribute('data-navhub-site-id') || '';
        if (!id || seen.has(id)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 10 || r.height < 10) continue;
        seen.add(id);
        const anchor = el.querySelector('a[aria-label^="访问 "]');
        const title = (anchor?.getAttribute('aria-label') || '').replace(/^访问 /, '');
        out.push({ id, title });
      }
      return out;
    });
    if (cards.length >= need) return cards;
    await page.mouse.wheel(0, 1200);
    await page.waitForTimeout(600);
  }
  return page.evaluate(() => {
    const out: Array<{ id: string; title: string }> = [];
    const seen = new Set<string>();
    for (const el of Array.from(
      document.querySelectorAll<HTMLElement>('[data-navhub-site-id]'),
    )) {
      const id = el.getAttribute('data-navhub-site-id') || '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const anchor = el.querySelector('a[aria-label^="访问 "]');
      const title = (anchor?.getAttribute('aria-label') || '').replace(/^访问 /, '');
      out.push({ id, title });
    }
    return out;
  });
}

/**
 * 把前 9 张卡的 id 写进本地 DIY 配置（模拟坞已满），重载后生效。
 *
 * 注意：必须写完整 v3 配置。home-diy-storage.ts 的 readStoredHomeDiyConfig
 * 会对裸 `{speedDialPinnedIds}` 做 validateAndCleanDIYConfig，白名单校验
 * 不通过即判 'corrupt'、备份后回落默认配置——钉选会被悄悄丢掉，
 * 之后 toggle 读到的就是空坞（实测：2026-12-01 首轮 E2E 即因此在
 * 「本地排版配置未发出」toast 后走到错误分支）。完整形状抄
 * e2e/first-visit-settings-and-empty.spec.ts 的 seedHiddenCategories；
 * 若本地已有应用自己写出的合法配置，则在其上只改 speedDialPinnedIds。
 */
const FULL_DIY_CONFIG = (pinIds: string[]) => ({
  version: 3,
  viewMode: 'hybrid',
  cardDisplayMode: 'standard',
  canvasBackground: 'mesh',
  accentColor: 'default',
  heroDeckCollapsed: false,
  heroDeckWidgets: ['quick-search', 'clock-pomodoro', 'favorites-dock', 'quick-tools'],
  enableAdaptiveRanking: true,
  rankingMode: 'adaptive',
  categoryOrder: [],
  pinnedCategoryIds: [],
  hiddenCategoryIds: [],
  collapsedCategoryIds: [],
  pinnedSiteIdsByCategory: {},
  siteOrderByCategory: {},
  blockOverrides: {},
  customCategories: [],
  siteCategoryOverrides: {},
  categoryDensityOverrides: {},
  speedDialEnabled: true,
  speedDialPinnedIds: pinIds,
  quickDialSlots: {},
  customWallpaperUrl: '',
  glassmorphismBlur: 12,
  cardOpacity: 0.9,
  updatedAt: Date.now(),
});

async function seedFullDock(page: Page, ids: string[]) {
  expect(ids.length, '钉满速览坞需要 9 个已渲染站点 id').toBe(SPEED_DIAL_LIMIT);
  await page.evaluate(
    ({ key, pinIds, fallback }) => {
      let cfg: Record<string, unknown> | null = null;
      try {
        const raw = window.localStorage.getItem(key);
        const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
        // 只有应用自己写出的完整 v3 配置才复用；裸对象/旧格式一律用完整形状重写，
        // 否则读侧 validateAndCleanDIYConfig 会判 corrupt 并丢掉钉选。
        if (parsed && typeof parsed === 'object' && parsed.version === 3) cfg = parsed;
      } catch {
        cfg = null;
      }
      const next = cfg ? { ...cfg, speedDialPinnedIds: pinIds } : { ...fallback, speedDialPinnedIds: pinIds };
      window.localStorage.setItem(key, JSON.stringify(next));
    },
    { key: DIY_CONFIG_KEY, pinIds: ids, fallback: FULL_DIY_CONFIG([]) },
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForHomeReady(page);
  // 种子配置必须被应用原样接受：出现「本地排版配置未发出」即种子形状非法，
  // 钉选已被回落丢掉，后面断言会假红/假绿，必须先拦住。
  await expect(
    page.getByText(/本地排版配置未发出/),
    '种子 DIY 配置应被应用接受，不应出现配置损坏提示',
  ).toHaveCount(0);
  await expect
    .poll(() => pinnedIds(page), '重载后本地配置应仍有 9 个钉选')
    .toHaveLength(SPEED_DIAL_LIMIT);
}

/** 通过顶栏可视化切换面板切换展示模式（桌面 Popover） */
async function switchViewMode(page: Page, targetMode: 'magazine' | 'list') {
  const trigger = page.getByTestId('site-display-mode-trigger');
  await expect(trigger).toBeVisible();
  // 本机 E2E 冷启动后渲染器常被 turbopack/守护栈抢占（实测 load > 14 时
  // 默认 10s actionTimeout 下 click 会卡在 dispatch 阶段），给 30s 余量。
  await trigger.click({ timeout: 30_000 });
  const option = page.locator(`[data-display-mode-option="${targetMode}"]`);
  await expect(option).toBeVisible();
  await option.click();
  await expect(page.locator('#main-content')).toHaveAttribute('data-card-mode', targetMode);
  await expect(
    page.locator(`[data-navhub-site-id][data-card-variant="${targetMode}"]`).first(),
  ).toBeVisible();
}

/** 进入 DIY 排版编辑态（抄 e2e/diy-layout.spec.ts 的 enterDiyMode） */
async function enterDiyMode(page: Page) {
  const toolbar = page.getByTestId('diy-toolbar');
  if (await toolbar.isVisible().catch(() => false)) return;

  const hydratedPill = page.getByText('实时协同就绪').first();
  if (await hydratedPill.count().catch(() => 0)) {
    await hydratedPill.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  } else {
    await page.waitForTimeout(800);
  }

  const toggleBtn = page.getByTestId('diy-toggle-btn').first();
  if (await toggleBtn.isVisible().catch(() => false)) {
    const startBtn = page.getByRole('button', { name: '开启 DIY', exact: true });
    await toggleBtn.click();
    const winner = await Promise.race([
      startBtn.waitFor({ state: 'visible', timeout: 15_000 }).then(() => 'dialog' as const),
      toolbar.waitFor({ state: 'visible', timeout: 15_000 }).then(() => 'toolbar' as const),
    ]).catch(() => 'none' as const);
    if (winner === 'dialog') {
      await startBtn.click();
    } else if (winner === 'none') {
      await page.keyboard.press(`${MOD_KEY}+e`);
    }
  } else {
    await page.locator('body').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press(`${MOD_KEY}+e`);
  }
  await expect(toolbar).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-bento-canvas="rgl"]')).toBeVisible({ timeout: 20_000 });
}

/** 退出 DIY 排版编辑态：Esc 是工具栏的退出入口，Ctrl/Cmd+E 是开关 */
async function exitDiyMode(page: Page) {
  const toolbar = page.getByTestId('diy-toolbar');
  if (!(await toolbar.isVisible().catch(() => false))) return;
  await page.keyboard.press('Escape');
  await expect(toolbar).toBeHidden({ timeout: 10_000 }).catch(async () => {
    await page.keyboard.press(`${MOD_KEY}+e`);
    await expect(toolbar).toBeHidden({ timeout: 10_000 });
  });
}

/**
 * 目标卡若被分组截断未渲染，点所在分组的「展开全部」揭示它
 * （编辑态保留截断，见 navigation-category-section.tsx）。
 */
async function ensureTargetCardVisible(page: Page, targetId: string, mode: string) {
  const card = page
    .locator(`[data-navhub-site-id="${targetId}"][data-card-variant="${mode}"]`)
    .first();
  for (let attempt = 0; attempt < 4; attempt++) {
    if ((await card.count()) > 0) {
      await card.scrollIntoViewIfNeeded();
      await expect(card).toBeVisible({ timeout: 10_000 });
      return card;
    }
    const expandBtn = page.getByRole('button', { name: /展开全部/ }).first();
    if ((await expandBtn.count()) === 0) break;
    await expandBtn.scrollIntoViewIfNeeded();
    await expandBtn.click();
    await page.waitForTimeout(500);
  }
  await expect(card, `目标卡 ${targetId} 在 ${mode} 模式下应可渲染`).toBeVisible({
    timeout: 10_000,
  });
  return card;
}

/**
 * 打开「高频直达全集」坞弹窗。
 *
 * 桌面端（1280px）没有移动端顶行的「快捷坞：极速置顶」胶囊入口——
 * 那个按钮只在 <md 渲染；桌面坞的入口是坞条右侧的「展开全部」按钮
 * （home-quick-dock.tsx，点开即同一弹窗）。用坞模式触发器
 * 「快捷坞模式：极速置顶，点击切换」定位坞条，避免与分类的「展开全部」
 * 重名，也避开三处同名 id="quick-access-tray" 的首个隐藏匹配。
 */
async function openDockDialog(page: Page) {
  const dialog = page.getByRole('dialog', { name: /高频直达全集/ });
  const dockBar = page.locator('section', {
    has: page.getByRole('button', { name: '快捷坞模式：极速置顶，点击切换' }),
  });
  await dockBar.getByRole('button', { name: '展开全部' }).click();
  await expect(dialog, '快捷坞全部弹窗应打开').toBeVisible({ timeout: 20_000 });
  return dialog;
}

/** 用右上角 Close 关弹窗（Escape 在 tap 后焦点态下曾两次 10s 未关掉，见 mobile-layout.spec.ts） */
async function closeDialog(dlg: Locator) {
  await dlg.getByRole('button', { name: 'Close' }).click();
  await expect(dlg, '弹窗应可关闭').toBeHidden({ timeout: 10_000 });
}

test.describe('卡片侧：速览坞满 9 个时钉入第 10 个不再谎报成功', () => {
  test.setTimeout(180_000);

  /**
   * 两条路径共用同一流程，只换展示模式：
   *  - magazine：杂志社论卡的 inline-controls Zap；
   *  - list：清单行卡的 inline-controls Zap（DIY 编辑态通用链路）。
   */
  for (const mode of ['magazine', 'list'] as const) {
    test(`[${mode}] 满 9 个后点第 10 个钉入：满额 toast、不写盘、坞仍 9 个、按钮态不变`, async ({
      page,
    }) => {
      await page.goto('/');
      await waitForHomeReady(page);

      // 1. 取 10 张已渲染卡：前 9 个钉满坞，第 10 个当钉入目标。
      const cards = await collectSiteCards(page, SPEED_DIAL_LIMIT + 1);
      expect(
        cards.length,
        `首页首屏应至少渲染 ${SPEED_DIAL_LIMIT + 1} 张卡（实际 ${cards.length}）`,
      ).toBeGreaterThanOrEqual(SPEED_DIAL_LIMIT + 1);
      const pinned = cards.slice(0, SPEED_DIAL_LIMIT);
      const target = cards[SPEED_DIAL_LIMIT];
      expect(target.title.length, '目标卡应能取到站点标题').toBeGreaterThan(0);

      // 2. 钉满坞（写本地配置 + 重载生效）。
      await seedFullDock(
        page,
        pinned.map((c) => c.id),
      );

      // 3. 切到目标模式，进 DIY 编辑态（Zap 只在编辑态渲染）。
      await switchViewMode(page, mode);
      await enterDiyMode(page);

      // 4. 找到目标卡的钉入按钮：未钉入态，aria-pressed=false。
      const targetCard = await ensureTargetCardVisible(page, target.id, mode);
      const zap = targetCard.getByRole('button', {
        name: `钉入速览坞：${target.title}`,
      });
      await expect(zap, '编辑态下目标卡应有钉入速览坞按钮').toBeVisible();
      await expect(zap, '钉入前按钮应为未钉入态').toHaveAttribute('aria-pressed', 'false');

      // 5. 点第 10 个钉入。
      await expect
        .poll(() => pinnedIds(page), '钉入前本地应恰好 9 个钉选')
        .toHaveLength(SPEED_DIAL_LIMIT);
      await zap.click();

      // 6. toast 必须是满额文案（与弹窗侧逐字一致），且绝不能出现成功 toast。
      const fullToast = page.getByText(FULL_TOAST_TITLE, { exact: true });
      await expect(fullToast, '满额时 toast 标题应为「速览坞已满（9 个）」').toBeVisible({
        timeout: 10_000,
      });
      await expect(
        page.getByText(FULL_TOAST_DESC, { exact: true }),
        '满额 toast 应提示先移出一个站点',
      ).toBeVisible();
      await expect(
        page.getByText(/已钉入速览坞/),
        '满额钉入绝不能出现「已钉入」成功 toast',
      ).toHaveCount(0);

      // 7. 不写盘：本地仍 9 个，第 10 个 id 没进去。
      await expect
        .poll(() => pinnedIds(page), '满额钉入不应写盘')
        .toHaveLength(SPEED_DIAL_LIMIT);
      await expect
        .poll(() => pinnedIds(page), '满额钉入不应把第 10 个写进本地配置')
        .not.toContain(target.id);

      // 8. 按钮态不变：仍是未钉入态（没翻成「从速览坞取消固定」）。
      await expect(zap, '满额钉入后按钮应仍为未钉入态').toHaveAttribute(
        'aria-pressed',
        'false',
      );
      await expect(
        targetCard.getByRole('button', { name: `钉入速览坞：${target.title}` }),
        '满额钉入后按钮文案不应翻成取消固定',
      ).toBeVisible();

      // 9. 坞仍 9 个：退出编辑态，打开「高频直达全集」逐个核对。
      await exitDiyMode(page);
      const dockDialog = await openDockDialog(page);
      for (const site of pinned) {
        await expect(
          dockDialog.getByRole('link', { name: site.title }),
          `坞内应恰好有已钉站点「${site.title}」`,
        ).toHaveCount(1);
      }
      await expect(
        dockDialog.getByRole('link', { name: target.title }),
        '坞内不应出现第 10 个站点',
      ).toHaveCount(0);
      await closeDialog(dockDialog);
    });
  }
});
