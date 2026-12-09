import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { acquireNavWriteLock, clickUntilVisible, restoreBaselineWithRetry, seedValidNavigation } from './helpers';

/**
 * W51 · SPEC-首访信任 AC-1.5 / AC-1.6 / AC-3.2 / AC-3.3 的**行为级** e2e。
 *
 * 为什么单独成文：这 4 条此前只有 apps/web-overlay/test/first-visit-trust.test.ts 里的
 * `toContain` 源码守卫 —— 那只能证明「源码里写了这句话」，不能证明「用户点了会发生」。
 * 本文件把它们提升为真实浏览器行为断言（点击 / 文案可见 / 状态变化 / 元素消失）。
 *
 * ⚠ 关键环境发现（实测，写进注释供后人）：
 *  1. 空库 E2E 默认走「导航分片缺失 → 回落构建期基线」，degraded=true。
 *     而空态块 navigation-content.tsx:2196 的门控是 `!degradedCatalog` —— 所以**不造数
 *     根本进不了 AC-3.2/3.3 的分支**。这里在 beforeAll 往中枢 /api/storage 种一份合法的
 *     单分类分片索引，让 degraded=false（与 W36 种 site.json 同款手法）。
 *  2. 只种 1 个分类（短剧 reg-short-drama）是刻意的：它在 ai/dev/efficiency 三个
 *     工作区都 0 命中（按 workspace-matching.ts 关键词表逐个算过）。于是：
 *       - AC-3.2：把它隐藏 → sortedCategories=0 且 allCategoriesHidden=true；
 *       - AC-3.3：切到 ai 工作区 → 短剧被过滤 → allCategoryIds=0、sortedCategories=0、
 *         allCategoriesHidden=false → 正好走 else 分支。
 *     用 14 分类基线做不到 AC-3.3（每个工作区都有命中，allCategoryIds 恒 >0）。
 *  3. prod 栈下光把分片写进中枢还不够：首页是 ISR，E2E 又把存储读设为
 *     revalidate=0，Next 在再生成时拒绝 no-store fetch 并抛 dynamic-usage
 *     错误——旧适配器把它误判成「中枢不可达」跳闸，页面恒 degraded
 *     （2026-12-05 AC-3.2/3.3 必败）。适配器现已把 revalidate=0 的
 *     可缓存读改为首发 1 秒 Data Cache（纯 no-store 的 catch 重试救不回，
 *     Next 已记录动态 bailout）；seedNavigation 写完后还会轮询首页 HTML，
 *     直到播种分类真的出现在 Web 渲染里才放行测试，避免「中枢有数、页面
 *     还停在旧快照」时断言竞态失败。
 */

const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1440, height: 900 } as const;

const ONBOARDING_KEY = 'navhub:onboarding:v1';
const FEATURE_MASK_KEY = 'navhub_feature_mask_v1';
const NAV_PRUNED_IDS_KEY = 'nav_pruned_ids';
const DIY_KEY = 'navhub_home_diy_config_v3';
const SHORT_DRAMA_ID = 'reg-short-drama';


/** 首页可交互判据：今日中心按钮 SSR 常驻、水合后可点 */
async function gotoHomeReady(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('button', { name: '打开今日中心小窗', exact: true })).toBeVisible({
    timeout: 60_000,
  });
  // 自愈（两类中途污染，2026-12-09 CI 分片 4/4 实证）：
  //  1. degrade 用例的降级桩恰在生效时首页是 degraded 态；
  //  2. 不持导航锁的并行用例经 UI 整包写导航，把页面加载时读到的
  //     基线快照写回 DB（丢失更新复活基线分类），单分类种子被顶掉。
  // 任一出现就重播种子再重载，至多 4 轮；写者是一次性保存动作，
  // 重播的收敛轮询（seedValidNavigation 内 5s 重断言）等到写者
  // 间隙即收敛，不拿污染态跑断言。
  for (let attempt = 0; attempt < 4; attempt++) {
    const degraded = await page
      .getByRole('status')
      .filter({ hasText: '导航数据暂时取不到' })
      .first()
      .isVisible()
      .catch(() => false);
    const baselineResurrected = (await categoryVisible(page, 'reg-ai-tools')) > 0;
    if (!degraded && !baselineResurrected) return;
    await seedValidNavigation(page.context().request);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: '打开今日中心小窗', exact: true })).toBeVisible({
      timeout: 60_000,
    });
  }
}

async function openMobileQuickMenu(page: Page) {
  const trigger = page.getByRole('button', { name: '切换工作区与快捷功能', exact: true });
  await expect(trigger).toBeVisible({ timeout: 60_000 });
  // 首点可能丢在未水合按钮上：轮询点按直到菜单挂载（探针用菜单容器，
  // 掩码用例里目标菜单项本就不渲染，不能拿它当探针）
  await clickUntilVisible(trigger, page.getByRole('menu'));
}

/** 分类 section 锚点：<section id={category.id}>（navigation-category-section.tsx:1082/:1860/:1878） */
async function categoryVisible(page: Page, id: string) {
  // id 是构建期基线的 `reg-*` slug（纯 ASCII），无需 CSS.escape（那是浏览器 API，Node 侧没有）
  return page.locator(`section[id="${id}"]`).count();
}

/**
 * 中枢造数：种一份**单分类**（短剧）的合法分片索引，让导航读非降级。
 * 写进中枢 /api/storage（dev 环境 authRequired=false，匿名可写；见 W36 同款手法）。
 */
let seeded = false;
async function seedNavigation(req: APIRequestContext) {
  if (seeded) return;
  await seedValidNavigation(req);
  seeded = true;
}

/** 在 localStorage 预置 DIY 隐藏分类账本（在任何页面脚本执行前） */
async function seedHiddenCategories(page: Page, ids: string[]) {
  await page.addInitScript(
    ([key, catIds]: [string, string[]]) => {
      localStorage.setItem(
        key,
        JSON.stringify({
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
          hiddenCategoryIds: catIds,
          collapsedCategoryIds: [],
          pinnedSiteIdsByCategory: {},
          siteOrderByCategory: {},
          blockOverrides: {},
          customCategories: [],
          siteCategoryOverrides: {},
          categoryDensityOverrides: {},
          speedDialEnabled: true,
          speedDialPinnedIds: [],
          quickDialSlots: {},
          customWallpaperUrl: '',
          glassmorphismBlur: 12,
          cardOpacity: 0.9,
          updatedAt: Date.now(),
        }),
      );
    },
    [DIY_KEY, ids] as [string, string[]],
  );
}

// 写锁+单分类播种只罩依赖播种的 describe 组（AC-1.5/1.6/3.2/3.3）：
// AC-A1/A2 只查 /favorites 与 /me 入口、不依赖首页播种，锁外并行跑，
// 缩短写者窗口（读者让行时长随之缩短，分片墙钟回收）
test.describe('播种依赖组（单分类播种 + 写锁）', () => {
  let releaseNavWriteLock: (() => void) | undefined;
  test.beforeAll(async ({ playwright }) => {
    test.setTimeout(900_000); // seedNavigation 轮询 + 写锁等待
    releaseNavWriteLock = await acquireNavWriteLock();
    const req = await playwright.request.newContext();
    try {
      await seedNavigation(req);
    } finally {
      await req.dispose();
    }
  });

  test.afterAll(async ({ playwright }) => {
    const req = await playwright.request.newContext();
    try {
      await restoreBaselineWithRetry(req);
    } finally {
      await req.dispose();
      releaseNavWriteLock?.();
    }
  });

test.describe('AC-1.5 · 设置页「新手引导」重看入口（三态 + 真清键 + 徽章回归）', () => {
  // 徽章在移动端胶囊行下拉里（md:hidden），所以整组走 MOBILE
  test.use({ viewport: MOBILE });

  const SETTINGS = '/me/settings';

  test('未关过引导 → 文案是「去首页打开引导」', async ({ page }) => {
    await page.goto(SETTINGS);
    await expect(page.getByText('新手引导', { exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('link', { name: '去首页打开引导' })).toBeVisible();
    await expect(page.getByRole('link', { name: '重置并回到首页' })).toHaveCount(0);
  });

  test('已关过引导 → 文案变「重置并回到首页」', async ({ page }) => {
    await page.addInitScript((key: string) => localStorage.setItem(key, 'done'), ONBOARDING_KEY);
    await page.goto(SETTINGS);
    await expect(page.getByText('新手引导', { exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('link', { name: '重置并回到首页' })).toBeVisible();
    await expect(page.getByRole('link', { name: '去首页打开引导' })).toHaveCount(0);
  });

  test('点「重置并回到首页」→ 键真被清 → 回首页徽章重新可见', async ({ page }) => {
    // ⚠ addInitScript 每次导航都会重跑；若用它种 'done'，点重置回首页那次导航会把键
    // 立刻种回去，徽章永远回不来（首跑踩坑）。改为先正常进站再 evaluate 写键。
    await gotoHomeReady(page);
    await page.evaluate((key: string) => localStorage.setItem(key, 'done'), ONBOARDING_KEY);

    // 前置：已关过 ⇒ 徽章不在（否则后面的「重新可见」是空转）
    await page.reload();
    await expect(page.getByRole('button', { name: '打开今日中心小窗', exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await openMobileQuickMenu(page);
    await expect(page.getByRole('menuitem', { name: '向导与设首页', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');

    // 去设置页点重看
    await page.goto(SETTINGS);
    const replay = page.getByRole('link', { name: '重置并回到首页' });
    await expect(replay).toBeVisible({ timeout: 60_000 });
    await replay.click();
    await expect(page).toHaveURL(/\/$|localhost:\d+\/$/, { timeout: 15_000 });

    // 键真的被删（resetOnboarding → storage.removeItem，onboarding.ts:32-35）
    const stored = await page.evaluate((key: string) => localStorage.getItem(key), ONBOARDING_KEY);
    expect(stored, '点重置后 navhub:onboarding:v1 必须被删除').toBeNull();

    // 闭环：回首页徽章重新可见
    await gotoHomeReady(page);
    await openMobileQuickMenu(page);
    await expect(page.getByRole('menuitem', { name: '向导与设首页', exact: true })).toBeVisible({
      timeout: 60_000,
    });
  });
});

test.describe('AC-1.6 · DIY 掩码隐藏 mod:onboarding-card → 徽章不渲染', () => {
  test.use({ viewport: MOBILE });

  test('基线：掩码未置时徽章可见（否则「消失」是空转）', async ({ page }) => {
    await gotoHomeReady(page);
    await openMobileQuickMenu(page);
    await expect(page.getByRole('menuitem', { name: '向导与设首页', exact: true })).toBeVisible({
      timeout: 60_000,
    });
  });

  test('掩码置 mod:onboarding-card → 徽章不渲染', async ({ page }) => {
    await page.addInitScript(
      ([maskKey, prunedKey, modId]: [string, string, string]) => {
        localStorage.setItem(
          maskKey,
          JSON.stringify({
            hiddenModules: [modId],
            hiddenCategories: [],
            hiddenSubcategories: [],
            hiddenSites: [],
            hiddenFeatures: [],
          }),
        );
        localStorage.setItem(prunedKey, JSON.stringify([modId]));
      },
      [FEATURE_MASK_KEY, NAV_PRUNED_IDS_KEY, 'mod:onboarding-card'] as [string, string, string],
    );

    await gotoHomeReady(page);

    // 前置证据：掩码真被应用读到（data-pruned 由 syncPrunedAttributeAndLightweightStorage 写入）。
    // 没有这一步，「徽章不可见」可能因造数没生效而假绿。
    const pruned = await page.evaluate(() => document.documentElement.getAttribute('data-pruned'));
    expect(pruned, '掩码造数必须被读到（data-pruned 应含 mod:onboarding-card）').toContain(
      'mod:onboarding-card',
    );

    await openMobileQuickMenu(page);
    await expect(page.getByRole('menuitem', { name: '向导与设首页', exact: true })).toHaveCount(0);
  });
});

// @desktop-only：这两条强制 DESKTOP 视口（工作区 tablist / 分类网格在窄屏是另一套布局），
// mobile-narrow project 的 grepInvert 会跳过；它们由 desktop-chrome 覆盖。
test.describe('AC-3.2 · 全部分类被隐藏 → 文案 +「恢复全部隐藏分类」且点了真恢复 @desktop-only', () => {
  test.use({ viewport: DESKTOP });

  test('隐藏唯一分类 → 空态文案 + 按钮；点击后分类流恢复', async ({ page }) => {
    test.setTimeout(240_000);
    await seedHiddenCategories(page, [SHORT_DRAMA_ID]);
    // 并行分片里不持写锁的用例（DIY 拖拽等经 UI 写导航）可能在本组
    // beforeAll 之后把基线导航写回，单分类种子被顶掉、空态分支进不去
    // （2026-12-09 CI 分片 2/4 实证：首页满是基线分类）。自愈环：
    // 基线分类还在就重播单分类种子 + 重访，直到种子真正生效。
    const healDeadline = Date.now() + 120_000;
    for (;;) {
      await gotoHomeReady(page);
      // 探针不能只看 reg-ai-tools section：分类 section 懒渲染，未滚到
      // 时不在 DOM，会误判种子已生效（2026-12-09 CI 实证：侧栏满是
      // 基线分类而 section 探针为 0）。侧栏「展开分类」按钮数与
      // reg-* section 总数任一 >1 即基线在场。
      const expandCount = await page.getByRole('button', { name: /^展开分类：/ }).count();
      const sectionCount = await page.locator('section[id^="reg-"]').count();
      if (expandCount <= 1 && sectionCount <= 1) break;
      if (Date.now() > healDeadline) break;
      await seedValidNavigation(page.context().request);
    }

    // 前置证据：degraded 条不出现（否则空态块被门控挡住，断言假红）
    await expect(page.getByText('导航数据暂时取不到', { exact: false })).toHaveCount(0);

    await expect(page.getByText('当前所有分类已被隐藏', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    const recover = page.getByRole('button', { name: '恢复全部隐藏分类', exact: true });
    await expect(recover).toBeVisible();

    // 真恢复：点按钮 → 文案消失、分类 section 出现
    await recover.click();
    await expect(page.getByText('当前所有分类已被隐藏', { exact: true })).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect
      .poll(() => categoryVisible(page, SHORT_DRAMA_ID), { timeout: 15_000 })
      .toBeGreaterThan(0);
  });
});

test.describe('AC-3.3 · 未全隐藏但工作台无匹配 → 另一句文案 +「查看全部站点」@desktop-only', () => {
  test.use({ viewport: DESKTOP });

  test('切到无匹配工作区 → 另一文案 + 按钮；点击后切回全部、分类重现', async ({ page }) => {
    test.setTimeout(240_000);
    // 同 AC-3.2 自愈环：单分类种子可能被并行写者顶掉，基线分类还在
    // 就重播 + 重访，直到短剧可见且基线分类不在场。
    const healDeadline = Date.now() + 120_000;
    for (;;) {
      await gotoHomeReady(page);
      const dramaVisible = (await categoryVisible(page, SHORT_DRAMA_ID)) > 0;
      const expandCount = await page.getByRole('button', { name: /^展开分类：/ }).count();
      const sectionCount = await page.locator('section[id^="reg-"]').count();
      if (dramaVisible && expandCount <= 1 && sectionCount <= 1) break;
      if (Date.now() > healDeadline) break;
      await seedValidNavigation(page.context().request);
    }

    // 前置：默认 all 工作区下短剧分类可见（基线），否则后面消失是空转
    await expect
      .poll(() => categoryVisible(page, SHORT_DRAMA_ID), { timeout: 30_000 })
      .toBeGreaterThan(0);
    await expect(page.getByText('导航数据暂时取不到', { exact: false })).toHaveCount(0);

    // 切到 AI 实验室：短剧分类 0 命中 → sortedCategories=0 且 allCategoriesHidden=false
    // ⚠ 必须先等水合：SSR 首帧的 tab 没有 React 处理器，早于水合点击不会生效（实测踩坑）。
    // 判据同 first-visit-trust.spec.ts AC-2.3：SSR 常驻按钮挂上 __reactFiber$ 键。
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const el = document.querySelector('button[aria-label="打开今日中心小窗"]') as HTMLElement | null;
            return el ? Object.keys(el).some((k) => k.startsWith('__reactFiber')) : false;
          }),
        { timeout: 60_000 },
      )
      .toBe(true);

    const tablist = page.getByRole('tablist', { name: '工作区视图切换' });
    const aiTab = tablist.getByRole('tab', { name: 'AI 实验室' });
    // 水合竞态：SSR 首帧按钮可能吞掉第一次点击（实测偶发 aria-selected 一直 false）。
    // 用「点 → 查 → 没选中再点」的轮询直到选中，而不是断言一次点击就必中。
    await expect
      .poll(
        async () => {
          if ((await aiTab.getAttribute('aria-selected')) === 'true') return true;
          await aiTab.click();
          return false;
        },
        { timeout: 30_000 },
      )
      .toBe(true);

    // 另一句文案（比 AC-3.2 那句长，用 exact 区分）+ 查看全部站点按钮
    await expect(
      page.getByText('当前所有分类已被隐藏或工作台下暂无匹配站点', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    const viewAll = page.getByRole('button', { name: '查看全部站点', exact: true });
    await expect(viewAll).toBeVisible();

    // 真恢复：点它 → 切回全部工作区 → 分类重现
    await viewAll.click();
    await expect(
      page.getByText('当前所有分类已被隐藏或工作台下暂无匹配站点', { exact: true }),
    ).toHaveCount(0, { timeout: 15_000 });
    await expect
      .poll(() => categoryVisible(page, SHORT_DRAMA_ID), { timeout: 15_000 })
      .toBeGreaterThan(0);
  });
});

/**
 * AC-A1 / AC-A2（收藏可达性 SPEC/CHECK，2026-11-30 冻结；ADR-0008 accepted）：
 *   AC-A1：goto('/favorites') → getByRole('link',{name:/问问我的收藏/}) 计数 1，且 href === '/ask'
 *   AC-A2：goto('/me')        → getByRole('link',{name:/问问我的收藏/}) 计数 1
 * 断言照 AC 原文，不额外加口径。入口是真实 <Link>（不是 router.push），爬虫可跟随。
 */
});

test.describe('AC-A1/A2 · 收藏可达性入口：/favorites 与 /me 各有且仅有一处「问问我的收藏」', () => {
  test.use({ viewport: DESKTOP });

  test('AC-A1 · /favorites 有且仅有一处 href="/ask" 的「问问我的收藏」入口', async ({ page }) => {
    await page.goto('/favorites');
    const entry = page.getByRole('link', { name: /问问我的收藏/ });
    await expect(entry).toHaveCount(1, { timeout: 60_000 });
    await expect(entry).toBeVisible();
    // AC-A1 明文要求断言 href，而不是只看名字
    expect(await entry.getAttribute('href')).toBe('/ask');
  });

  test('AC-A2 · /me 有且仅有一处「问问我的收藏」入口', async ({ page }) => {
    await page.goto('/me');
    const entry = page.getByRole('link', { name: /问问我的收藏/ });
    await expect(entry).toHaveCount(1, { timeout: 60_000 });
    await expect(entry).toBeVisible();
    expect(await entry.getAttribute('href')).toBe('/ask');
  });
});
