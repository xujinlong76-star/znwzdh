import { test, expect, type Page, type Locator } from '@playwright/test';
import { acquireNavReadLock, clickUntilVisible, ensureBaselineHome, openToolbarMore } from './helpers';

// 导航读锁：settings 单分类播种 / degrade 降级桩窗口内首页数据被改写，
// 本文件让行等待（写者恢复基线后放行），避免在种子窗口里跑外观小窗
// 联动断言假红（2026-12-09 CI 分片 4/4 实证：无锁时小窗打开超时）
let releaseNavReadLock: (() => void) | undefined;
test.beforeAll(async ({ playwright }) => {
  test.setTimeout(900_000);
  releaseNavReadLock = await acquireNavReadLock();
  const req = await playwright.request.newContext();
  try {
    await ensureBaselineHome(req);
  } finally {
    await req.dispose();
  }
});
test.afterAll(async () => {
  releaseNavReadLock?.();
});

/**
 * 核心旅程 5：首页 DIY 的**跨组件状态共享**（真实缺陷的端到端验收）。
 *
 * 背景：`useHomeDIY()` 此前是「每个调用组件各自一份 useState + 各自从
 * localStorage 读一次」。首页有 6 个组件在用它（ViewModeToggle、
 * navigation-content、HomeDIYToolbar 的多个入口……），于是：
 *
 *   - 点 ViewModeToggle 里的「经典全景流」——改的是**切换器自己**那份 viewMode，
 *     navigation-content 那份纹丝不动：首屏展板不会消失，必须刷新页面才生效；
 *   - 点工具栏的「新建专属分类」——新分类写进了**工具栏自己**那份 config，
 *     导航区不重读 localStorage：首页上根本看不到这个分类。
 *
 * 修复是把它换成模块级单例 + useSyncExternalStore（见 #70 与
 * test/home-diy-store.test.ts）。单测钉的是共享存储的契约，
 * 这里钉的是「组件真的连上了同一份状态」——只有在浏览器里点一遍才算数。
 *
 * 三条用例都不依赖后端种子数据（CI 的 E2E 库是空库），
 * 需要数据的地方一律通过界面自己造。
 *
 * 2026-11-18 改写（44394500 首页极简首屏 + 五大功能小窗化）：
 *   - 旧首屏展板已无挂载点（HomeHeroDeck 只剩组件定义），展板断言作废；
 *     跨组件联动的判据改为 viewMode→工作台：外观向导小窗里的 ViewModeToggle
 *     切「沉浸工作台」，navigation-content 当场渲染「模块化工作台主页」。
 *   - hybrid 与 classic 在新首屏渲染完全一致，不再断言 classic。
 *   - DIY 静态入口 pill 已撤；编排态入口现为工具栏 DIY 一键开关（data-testid="diy-toggle-btn"），
 *     点击直达编辑态，不再经外观小窗二次跳转。注意本文件多数用例走的是**外观小窗**
 *     入口（openAppearanceDialog），那是为了验证 viewMode 跨组件联动，与 DIY 无关，不要换成 DIY 开关。
 */

/**
 * 打开外观向导小窗并**确保落在「外观与排版」Tab**。
 *
 * 2026-11-28 现状：浮层 CTA 已按 F4′（AC-1.1d）改成语义化传 `'guide'` ——
 * 文案承诺「新手向导」，就直接落到「新手向导与设首页」Tab，不再让用户再点一次。
 * 但本文件要验证的是 **viewMode 跨组件联动**，控件 ViewModeToggle 在「外观与排版」Tab 里，
 * 所以这里必须显式切回 appearance，不能依赖小窗的默认 Tab（否则会把功能用例测废）。
 * 这也是 SPEC AC-1.1 与 AC-1.1d 抢同一 CTA 的现场体现（见 W21 报告 B-1）。
 */
async function openAppearanceDialog(page: Page) {
  // 顶栏外观入口是可访问名「打开外观与阅读设置」的浮层按钮；浮层里再点
  // 「皮肤、壁纸、新手向导与 DIY 排版」CTA 才打开外观向导小窗（两段式，2026-11-27 现状）。
  const appearanceBtn = page.getByRole('button', { name: '打开外观与阅读设置' }).first();
  const guideCta = page.getByRole('button', { name: '皮肤、壁纸、新手向导与 DIY 排版' });
  const dialog = page.getByRole('dialog', { name: '外观排版与新手向导' });
  // 两段式打开必须整段重试：CTA 点按可能落在浮层入场动画/碰撞移位的
  // 间隙里，点到遮罩只关浮层不触发 CTA——此后 CTA 已卸载，只对 CTA
  // 反复点按永远等不到对话框（2026-12-09 CI 分片 2/4 实证：快照里
  // 浮层已关、对话框不在场，60s 超时）。每轮重开浮层再点 CTA，
  // 对话框出现即停；断言面不变。
  let opened = false;
  for (let attempt = 0; attempt < 4 && !opened; attempt++) {
    // 首点可能丢在未水合节点上（round10 CI 实证：按钮 active 但浮层未开），
    // 用水合容错点按直到 CTA 可见，断言面不变。
    await openToolbarMore(page).catch(() => {});
    await clickUntilVisible(appearanceBtn, guideCta);
    await guideCta.click({ timeout: 5_000 }).catch(() => {});
    opened = await expect(dialog)
      .toBeVisible({ timeout: 5_000 })
      .then(() => true)
      .catch(() => false);
  }
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  // F4′ 落地后 CTA 固定落 guide；本文件需要 appearance 里的 ViewModeToggle，显式切过去。
  const appearanceTab = dialog.getByRole('tab', { name: '外观与排版' });
  await appearanceTab.click();
  await expect(appearanceTab).toHaveAttribute('aria-selected', 'true');
  return dialog;
}

async function closeAppearanceDialog(page: Page) {
  const dialog = page.getByRole('dialog', { name: '外观排版与新手向导' });
  // Escape 可能被刚关闭的下拉菜单吃掉（Radix 菜单的 Escape 会 stopPropagation），
  // 导致小窗没关上——而小窗开着时 Radix 会把背后内容 aria-hidden，
  // getByRole 找不到工作台标题。没关上时改点右上角 ×（同一 onOpenChange）。
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  if (await dialog.count()) {
    await dialog.getByRole('button', { name: 'Close' }).click();
  }
  await expect(dialog).toHaveCount(0, { timeout: 10_000 });
}

/**
 * 在外观小窗内切视图形态。
 *
 * 注意 strict-mode：640–1024px 下 HalfScreenDock 里还有一个 ViewModeToggle
 * （CSS 隐藏但仍在 DOM），1280px 下 dock 的也在 DOM。切换器按钮必须取 dialog
 * 作用域内的那个；下拉菜单是 portal、同一时刻只开一个，全页取 menuitem。
 */
async function setViewModeFromDialog(page: Page, dialog: Locator, modeLabel: string) {
  await dialog.getByRole('button', { name: /首页视图形态/ }).click();
  await page.getByRole('menuitem', { name: modeLabel }).click();
}

test.describe('核心旅程 5：首页 DIY 排版跨组件联动', () => {
  test('切换视图形态：工作台当场出现，不必刷新，且真的落盘', async ({ page }) => {
    test.setTimeout(120_000); // 两段式开窗整段重试预算（浮层动画间隙点按落空时重开）
    await page.goto('/');

    // 默认是「极客混合流」：小窗里的切换器应读到共享状态的当前值
    const dialog = await openAppearanceDialog(page);
    await expect(
      dialog.getByRole('button', { name: '首页视图形态：当前为混合模式' }),
    ).toBeVisible();

    // 切换发生在另一个组件里（外观小窗内的 ViewModeToggle），修复前两边状态是断开的
    await setViewModeFromDialog(page, dialog, '沉浸工作台');
    await closeAppearanceDialog(page);

    // 跨组件联动的判据：小窗里的切换器改了 navigation-content 的渲染
    const workbenchHeading = page.getByRole('heading', { name: '模块化工作台主页' });
    await expect(workbenchHeading).toBeVisible();

    // 不只是「看着变了」：确实写进了本地存储。
    //
    // 注意：落盘是防抖的（HOME_DIY_DISK_WRITE_DEBOUNCE_MS = 300，见
    // lib/modular/home-diy-storage.ts，单测已钉死「提交后内存立即变，
    // 但 300ms 内不写盘」）。工作台出现只证明内存态翻了，不能证明盘已落；
    // 直接读盘会撞竞态窗——快机器上读到的还是旧值（CI #878 的
    // `expect(stored.viewMode).toBe('classic')` 就是这么红的）。
    // 用 expect.poll 等它落盘：这条断言真正要钉的是「最终落盘」，不是「立即落盘」。
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(() =>
              JSON.parse(window.localStorage.getItem('navhub_home_diy_config_v3') || '{}'),
            )
          ).viewMode,
        { timeout: 10_000 },
      )
      .toBe('workbench');

    // 刷新后仍然是工作台（切换器自己也要读到共享状态）
    await page.reload();
    await expect(workbenchHeading).toBeVisible();
    const dialog2 = await openAppearanceDialog(page);
    await expect(
      dialog2.getByRole('button', { name: '首页视图形态：当前为工作台' }),
    ).toBeVisible();

    // 往返联动：切回混合流，工作台当场收起（每个用例是全新 context，
    // 切回只是证明往返成立，不是为清 localStorage）
    await setViewModeFromDialog(page, dialog2, '极客混合流 (推荐)');
    await closeAppearanceDialog(page);
    await expect(workbenchHeading).toHaveCount(0);
  });

  /**
   * 2026-11-08：此用例在**E2E 空库 + 构建期基线**环境下不成立——
   * 新建的自定义分类只出现在左侧导航，不进入主内容区（page snapshot 实证）。
   * 而在真实数据的 dev 栈（:3000）实测联动是成立的：新建后立刻出现
   * `section[id^="custom_cat_"]` 且自带就地操控条。
   *
   * 已排除本会话改动引入回归：临时还原 isFreshCustom 后重跑仍失败。
   * 因此不继续用「改断言」掩盖环境差异，而是标记 fixme 并保留原断言，
   * 等 E2E 栈补齐「自定义分类进主内容区」的种子数据后再恢复。
   *
   * 2026-11-18：入口一步已随 44394500 迁移——旧静态 pill 已撤，改为
   * 外观向导小窗内「开启 DIY」；其余断言与 fixme 原因不动。
   */
  test.fixme('编排模式新建专属分类：导航区当场出现该分类与就地排版控件', async ({ page }) => {
    await page.goto('/');

    // 就地排版控件（拖拽/置顶/隐藏）只有 navigation-content 认为
    // 「正在编排」时才渲染 —— 它就是跨组件联动的探针
    const dragHandle = page.getByTitle('按住拖拽调整此分类在页面上的排列位置');
    await expect(dragHandle).toHaveCount(0);

    const dialog = await openAppearanceDialog(page);
    await dialog.getByRole('button', { name: '开启 DIY' }).click();
    await expect(page.getByRole('button', { name: /完成/ })).toBeVisible();

    /**
     * 2026-11-08 更新：首页分类改为**视口懒挂载**后，进入编排态时
     * 视口外的分类用占位块承载（占位块同样带就地操控条），因此拖拽手柄
     * 的「总数」会随滚动位置与列表重排变化，不能再写死 baseline + 1。
     *
     * 这条用例真正要证明的是**跨组件联动**：工具栏里新建的分类，
     * 必须当场出现在导航区且自带就地排版控件。改为断言新分类本身：
     *   - 它渲染成可编排区块（有拖拽手柄）；
     *   - 撤销后它消失；
     *   - 退出编排后所有就地控件收起。
     */
    // 跨组件联动的判据：工具栏里新建的分类，文本必须出现在主内容区。
    // 不锁定具体 DOM 标签（section / 占位块 / 完整区块都可能，取决于懒挂载
    // 与视口），也不写死拖拽手柄总数——总数会随列表重排变化。
    const main = page.locator('#main-content');
    await expect(main.getByText('E2E 跨组件联动', { exact: false }).first()).toBeVisible({ timeout: 15_000 });
    // 编辑态仍在（就地控件存在），证明状态没有只落在工具栏自己那份 config 里
    await expect(dragHandle.first()).toBeVisible();

    // 撤销走同一份共享历史：新建的分类应立刻从主内容区消失
    await page.getByTitle(/^撤销编排变更/).click();
    await expect(main.getByText('E2E 跨组件联动', { exact: false })).toHaveCount(0);

    // 关掉编排：导航区也要跟着退出（不能只关工具栏自己）
    await page.getByRole('button', { name: /完成/ }).click();
    await expect(dragHandle).toHaveCount(0);
  });

  test('本地存储写不进去：改动照旧生效，但必须明说刷新会丢', async ({ page }) => {
    test.setTimeout(120_000); // 两段式开窗整段重试预算（浮层动画间隙点按落空时重开）
    // 只让 DIY 的键写失败（配额满 / 隐私模式的等效情形）
    await page.addInitScript(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (String(key).startsWith('navhub_home_diy')) {
          const err = new Error('The quota has been exceeded.');
          err.name = 'QuotaExceededError';
          throw err;
        }
        return original.call(this, key, value);
      };
    });

    await page.goto('/');
    const dialog = await openAppearanceDialog(page);
    await setViewModeFromDialog(page, dialog, '沉浸工作台');
    await closeAppearanceDialog(page);

    // 改动在内存里照旧生效（不能因为存不下就假装没点）
    await expect(page.getByRole('heading', { name: '模块化工作台主页' })).toBeVisible();
    // 但「没保存上」必须说出来，否则用户以为已经存好了
    await expect(page.getByRole('alert').filter({ hasText: '没能写入浏览器本地存储' })).toBeVisible();

    // 而且真没存下：刷新回到默认（这句同时证明上面那条提示不是摆设）
    await page.reload();
    await expect(page.getByRole('heading', { name: '模块化工作台主页' })).toHaveCount(0);
    const dialog2 = await openAppearanceDialog(page);
    await expect(
      dialog2.getByRole('button', { name: '首页视图形态：当前为混合模式' }),
    ).toBeVisible();
  });
});
