import { test, expect, type Page } from '@playwright/test';
import { clickUntilVisible, openToolbarMore } from './helpers';

/**
 * 360px 工具栏横向溢出回归（2026-11-19 02:22 轮）。
 *
 * 既有问题（01:22 轮诊断）：360px 下工具栏按钮行 scrollWidth 366 > clientWidth 336，
 * 菜单按钮 334–378，18px 出视口。根因：<md 时按钮行 basis-full 独占一行，
 * 8 个可见按钮 × 44px + 7×2px 间隙 = 366px > 360−24px 可用宽。
 * 修复（02:22 轮）：<390px 隐藏次要入口「外观排版」（同一小窗仍可由首页微胶囊行
 * 「新手向导」打开），行宽 366→320；390px（366=366 恰好占满）与 1280px 布局不变。
 * 阈值取 390 而非 380：366+24=390 是行恰好占满的边界，<390 一律隐藏才全覆盖。
 * 意图变更（U-155 方案 A，88fce3f2，2026-11-19）：外观按钮改回全宽度可见
 * （图标 +「DIY 排版」文字，<sm 上下叠排仍占 44px），360px 不溢出改由小组件盒
 * 按钮 <390px 收进探索菜单保证（行内 7×44px + 6×2px 间隙 = 320px ≤ 336px 可用宽）；
 * 本文件「外观按钮 <390px 隐藏」的旧断言随之改为「可见、可点开同一小窗」，
 * 溢出断言（行不溢出、按钮在视口内）与 390px 用例不变；1280px「今日」标签用例
 * 于 2026-11-20 按 87b95e27 的 2xl 新断点改写（1280px 标签隐藏、1600px 可见），
 * 原因见该用例上方注释。
 */

// C-W7-5（2026-11-21，待雷达落号）修正：右组实际 gap-1.5 = 6px，
// 上文「7×2px 间隙 = 320px」「390px 366=366 恰好占满」与当前 HEAD 代码不符；
// 修正后预算：360px 行 344px（超 8px）、390px 行 394px（超 28px），
// Part 1 后：360px 行 294px ≤ 336px、390px 行 344px ≤ 366px，
// 详见 evolution-round-2026-11-21-0522-w5.md §2（吸顶约 184px，见 W8 修正）。
//
// U-382/U-383（2026-11-21，基底 52e919e2）：d28b4b84（C-W7-5 Part 1）已把
// 布局侧溢出修掉——多选按钮 <sm 收进探索菜单，360px 行 294≤336、390px 行
// 344≤366，gap-1.5 保持不变；但 :53/:105 仍红，根因未动：①:53 的旧探针
// measureToolbarRow 仍用 closest('div.overflow-hidden')，8ebc4b08 后恒为
// null → found:false；现改按 data-testid="toolbar-button-row" 直接量行
// （navigation-toolbar.tsx），布局不再动 gap。②:105 后半段仍定位行内
// 「向导与设首页」按钮，c5a83877 后该按钮 hidden lg:inline-flex，360px 下
// 不在无障碍树里；改走「更多」菜单内同名条目，见该用例上方注释。
// d28b4b84 新增的 :148（行实测）与 :181（多选菜单）用例本身已通过，不动。

async function measureToolbarRow(page: Page) {
  return await page.evaluate(() => {
    // U-382（2026-11-21）：旧探针用 menuBtn.closest('div.overflow-hidden') 找行，
    // 8ebc4b08 顶栏重构后行容器为 <div class="shrink-0 flex items-center gap-1.5">，
    // 祖先链上再无 div.overflow-hidden，closest() 恒返回 null、found:false，
    // 与真实溢出无关。现直接按 data-testid 定位行容器（navigation-toolbar.tsx），
    // 对 header 内容宽量 scrollWidth/clientWidth。
    const row = document.querySelector('[data-testid="toolbar-button-row"]');
    if (!row) return { found: false as const };
    const menuBtn = row.querySelector('button[aria-label="打开菜单"]');
    if (!menuBtn) return { found: false as const };
    const boxes = [...row.querySelectorAll('button, a')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0;
      })
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          label: el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 12) || 'button',
          left: Math.round(r.left),
          right: Math.round(r.right),
        };
      });
    return {
      found: true as const,
      rowScrollWidth: row.scrollWidth,
      rowClientWidth: row.clientWidth,
      innerWidth: window.innerWidth,
      boxes,
    };
  });
}

test.describe('工具栏 360px 无横向溢出（2026-11-19 02:22 轮）', () => {
  for (const width of [360, 390]) {
    test(`${width}px：工具栏行不溢出、全部可见按钮在视口内`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/');
      const todayBtn = page.getByRole('button', { name: '更多', exact: true });
      await expect(todayBtn).toBeVisible({ timeout: 60_000 });
      const m = await measureToolbarRow(page);
      expect(m.found).toBe(true);
      if (!m.found) return;
      // 实测数进日志：C-W7-5 修正前 360px 行 scrollWidth=344 > clientWidth=336；
      // 改后应为 294 ≤ 336（C-W7-5：多选按钮 <640px 收进菜单省 50px）。
      console.log(
        `[toolbar360] ${width}px: rowScrollWidth=${m.rowScrollWidth} rowClientWidth=${m.rowClientWidth} buttons=${m.boxes.length} menuRight=${m.boxes.find((b) => b.label === '打开菜单')?.right}`,
      );
      expect(
        m.rowScrollWidth,
        `工具栏行溢出：scrollWidth=${m.rowScrollWidth} > clientWidth=${m.rowClientWidth}`,
      ).toBeLessThanOrEqual(m.rowClientWidth);
      for (const b of m.boxes) {
        expect(b.left, `${b.label} 左缘出视口（left=${b.left}）`).toBeGreaterThanOrEqual(0);
        expect(
          b.right,
          `${b.label} 右缘出视口（right=${b.right} > innerWidth=${m.innerWidth}）`,
        ).toBeLessThanOrEqual(m.innerWidth);
      }
      // 4058b8f1「宽度预算分档显示」后行容器为 gap-0.5 sm:gap-1.5：
      // 360/390px 档 gap=2px（6×44 + 5×2 = 274px ≤ 336px，零溢出），
      // ≥640px 档仍为 6px（由下方 1280px 用例锁定）。此处随现行设计同步，
      // 仍守住「溢出靠减入口解决、不靠进一步挤窄间距」的意图（2px 已是下限）。
      const gap = await page
        .getByTestId('toolbar-button-row')
        .evaluate((el) => getComputedStyle(el).columnGap);
      expect(gap, `${width}px 行 gap 应为 2px（gap-0.5 窄屏分档）`).toBe('2px');
      // U-382：390px 菜单按钮曾被裁 16px、右缘 406 > 390 点不到；右缘在视口内
      // 还不够，须真点一次验证可点：点开后 aria-expanded 翻为 true、
      // 移动端抽屉 #mobile-nav-drawer 滑入（translate-x-0）。
      const menuBtn = page.getByRole('button', { name: '打开菜单', exact: true });
      await expect(menuBtn).toHaveAttribute('aria-expanded', 'false');
      // 首点可能丢在未水合按钮上：轮询点按直到抽屉滑入
      await clickUntilVisible(menuBtn, page.locator('#mobile-nav-drawer.translate-x-0'));
      await expect(menuBtn).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('#mobile-nav-drawer')).toHaveClass(/translate-x-0/);
    });
  }

  // 意图变更（87b95e27，2026-11-20）：「今日」文字标签与 kbd 徽章的显示断点由
  // xl 延后到 2xl——1280px 档两处共约 140px 会把搜索容器压到 298px、输入框
  // 只剩 18px，核心搜索近乎不可用；<1536px 只留图标 + title Tooltip + 红点徽章。
  // 本用例随新行为改写（旧断言「1280px 标签仍可见」与该修复直接冲突；单元侧
  // header-layout-guard / touch-keyboard-hints 守卫已在同一提交改写）；断言未删，
  // 只改断言方向，并补 1600px（2xl）档的标签可见用例。
  test('1280px：顶栏无今日直达按钮，更多按钮可见', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.getByRole('button', { name: '更多', exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: '打开今日中心小窗', exact: true })).toHaveCount(0);
  });

  // U-382（2026-11-21）：d28b4b84 只收窄屏档的入口，行容器 gap-1.5 全宽度保留；
  // 本用例锁定桌面端（≥sm）间距仍为 6px，防止窄屏修复误伤桌面同行按钮间距。
  test('1280px：工具栏行 gap 仍为 6px（桌面间距不变）', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    const row = page.getByTestId('toolbar-button-row');
    await expect(row).toBeVisible({ timeout: 60_000 });
    const gap = await row.evaluate((el) => getComputedStyle(el).columnGap);
    console.log(`[toolbar360] 1280px: rowGap=${gap}`);
    expect(gap, '桌面端行 gap 应仍为 6px（gap-1.5），窄屏修复不得收窄桌面').toBe('6px');
  });

  test('1600px（2xl）：今日入口在更多菜单内含计数标签', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 800 });
    await page.goto('/');
    await expect(page.getByRole('button', { name: '更多', exact: true })).toBeVisible({ timeout: 60_000 });
    await openToolbarMore(page);
    await expect(page.getByRole('menuitem', { name: /^今日与效率/ })).toBeVisible({ timeout: 10_000 });
  });

  test('360px：工具栏外观按钮可见，点开同一小窗「外观与排版」tab 可切', async ({ page }) => {
    // 意图变更（U-155 方案 A，88fce3f2）：02:22 轮修复曾把工具栏外观按钮在 <390px
    // 隐藏、只留微胶囊行作替代入口；U-155 把该按钮改回全宽度可见（图标 +「DIY 排版」
    // 文字叠排），360px 不溢出改由小组件盒按钮 <390px 收进探索菜单保证。
    // 因此本用例改断言按钮可见、点开即同一 appearance-guide-dialog，
    // 默认新手向导 tab，tab 可切到「外观与排版」，皮肤/DIY 不丢；
    // 微胶囊行「向导与设首页」仍作为第二入口保留覆盖。
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/');
    const todayBtn = page.getByRole('button', { name: '更多', exact: true });
    await expect(todayBtn).toBeVisible({ timeout: 60_000 });
    // 2026-11-27 入口现状：顶栏外观按钮是可访问名「打开外观与阅读设置」的**浮层**触发器，
    // 浮层里再点 CTA「皮肤、壁纸、新手向导与 DIY 排版」才打开外观向导小窗（两段式）。
    // 旧的一步式外观向导小窗入口已彻底不存在，本用例同步为两段式。
    await openToolbarMore(page);
    const toolbarAppearance = page.getByRole('button', {
      name: '打开外观与阅读设置',
      exact: true,
    });
    await expect(toolbarAppearance).toBeVisible({ timeout: 60_000 });
    const guideCta = page.getByRole('button', { name: '皮肤、壁纸、新手向导与 DIY 排版' });
    await clickUntilVisible(toolbarAppearance, guideCta);
    await expect(guideCta).toBeVisible({ timeout: 10_000 });
    // 探针须用向导小窗专属的「外观与排版」tab：外观浮层本身也是 role=dialog，
    // 用 dialog 作探针会误判已打开而跳过 CTA 点击（本地 prod 实证）
    await clickUntilVisible(guideCta, page.getByRole('tab', { name: '外观与排版' }));
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('tab', { name: '外观与排版' })).toBeVisible();
    await page.getByRole('tab', { name: '外观与排版' }).click();
    await expect(page.getByRole('tab', { name: '外观与排版' })).toHaveAttribute(
      'data-state',
      'active',
    );
    // 第二入口仍在，但已折叠（U-383，2026-11-21）：c5a83877「胶囊行合并」后
    // 行内胶囊按钮为 hidden lg:inline-flex，360px 下 display:none、不在无障碍树里，
    // 旧定位 getByRole('button', { name: '向导与设首页' }) 在此宽度恒为 not found；
    // 360px 下入口是 home-capsule-row.tsx 的「切换工作区与快捷功能」下拉内的
    // 同名 DropdownMenuItem（role=menuitem）。触发器 aria-label 在 2dbd63a8 由
    // 「更多工作区与快捷功能」改为「切换工作区与快捷功能」，本用例同步新文案；
    // 不断言行内按钮（产品侧不把入口搬回行内，与首屏批目标一致）。只改测试。
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const moreMenu = page.getByRole('button', { name: '切换工作区与快捷功能', exact: true });
    await expect(moreMenu).toBeVisible({ timeout: 60_000 });
    // 菜单条目由客户端水合后据 localStorage 决定是否渲染（guidePending 默认 false，
    // useEffect 读存储后才置 true），冷启动水合长尾下 15 秒默认超时不够；
    // 与本仓库 U-155 用例同例，用 60 秒预算只防冷启动，不代表常规耗时。
    const capsuleItem = page.getByRole('menuitem', { name: '向导与设首页', exact: true });
    await clickUntilVisible(moreMenu, capsuleItem, { timeout: 60_000 });
    await expect(capsuleItem).toBeVisible({ timeout: 60_000 });
    await clickUntilVisible(capsuleItem, page.getByRole('tab', { name: '外观与排版' }));
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('tab', { name: '外观与排版' })).toBeVisible();
  });

  test('360px/390px：按钮行实测不超宽（C-W7-5，待雷达落号）', async ({ page }) => {
    // 直接量工具栏 flex 行（菜单按钮 → 右组 → flex-wrap 行容器），
    // 不经过 closest('div.overflow-hidden')——旧 helper 的目标祖先
    // 在当前壳里定位不明（navigation-content.tsx / app/page.tsx /
    // app/layout.tsx 内 grep overflow-hidden 0 命中），实施轮须以
    // 本用例的 console.log 核对旧 helper 实际量的是哪一层。
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/');
      const todayBtn = page.getByRole('button', { name: '更多', exact: true });
      await expect(todayBtn).toBeVisible({ timeout: 60_000 });
      const m = await page.evaluate(() => {
        const menuBtn = document.querySelector('button[aria-label="打开菜单"]');
        const row = menuBtn?.parentElement?.parentElement; // 右组 → flex-wrap 行
        if (!menuBtn || !row) return { found: false as const };
        return {
          found: true as const,
          rowScrollWidth: row.scrollWidth,
          rowClientWidth: row.clientWidth,
        };
      });
      expect(m.found).toBe(true);
      if (!m.found) return;
      console.log(
        `[toolbar360-cw75] ${width}px: rowScrollWidth=${m.rowScrollWidth} rowClientWidth=${m.rowClientWidth}`,
      );
      expect(
        m.rowScrollWidth,
        `按钮行溢出：scrollWidth=${m.rowScrollWidth} > clientWidth=${m.rowClientWidth}`,
      ).toBeLessThanOrEqual(m.rowClientWidth);
    }
  });

  test('360px：多选按钮收进探索菜单，菜单内可点开多选态（C-W7-5，待雷达落号）', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/');
    const todayBtn = page.getByRole('button', { name: '更多', exact: true });
    await expect(todayBtn).toBeVisible({ timeout: 60_000 });
    // 首页收缩方案 C：顶栏常驻多选钮已删，多选只剩「更多」菜单入口。
    // 探针口径（2026-12-13 CI 三分片同红 + 本地 error-context 实证）：
    // 底部批量操作坞只在已选数 > 0 时挂载（batch-operation-dock.tsx
    // count===0 返回 null），刚进多选态（已选 0）坞恒不出现——拿坞当
    // 「已进多选」探针会误判未进入、反复点菜单项把开关翻来翻去，最终
    // 菜单里只剩「退出多选（已选 0）」而探针找「多选模式」恒 not found。
    // 真实旅程：菜单点开多选 → 菜单文案翻转为「退出多选」证明进入 →
    // 点一张卡选中 → 批量坞升起。
    await expect(page.locator('button[aria-label="多选模式"]')).toHaveCount(0);
    const menuItem = page.getByRole('menuitem', { name: /多选模式/ });
    const exitItem = page.getByRole('menuitem', { name: /退出多选/ });
    let entered = false;
    for (let attempt = 0; attempt < 3 && !entered; attempt++) {
      await openToolbarMore(page);
      if (await exitItem.isVisible().catch(() => false)) {
        entered = true;
        break;
      }
      await expect(menuItem).toBeVisible({ timeout: 15_000 });
      await menuItem.click();
      // 菜单随点击关闭，但关闭动画/卸载在负载下可拖 ~1.4s（2026-12-13
      // 探针实证：item click 后 1.4s 才 MENU-CLOSE）：不等真关闭就重开，
      // openToolbarMore 会把「正在关闭的旧菜单」误判为已打开直接返回，
      // 随后 Esc 落在菜单已关、多选态裸 Esc 上把多选退出，点卡不再选中、
      // 批量坞恒不升起（CI 分片 2/4 本例双 attempt 同红根因；F 线
      // defaultPrevented 守卫只覆盖菜单开着时 Esc 的二次消费）。
      // 先等菜单真卸载，再重开核对文案翻转（首点丢在未水合节点上时
      // 文案不翻转，下一轮再点，断言面不变）。
      await expect(page.getByRole('menu', { name: '更多', exact: true })).toHaveCount(0, {
        timeout: 15_000,
      });
      await openToolbarMore(page);
      entered = await exitItem.isVisible().catch(() => false);
    }
    expect(entered, '菜单内点开多选后入口应翻转为「退出多选」').toBe(true);
    await expect(exitItem).toBeVisible();
    // 关菜单后点一张卡选中（多选态点卡 = 切换选中，不导航），
    // 已选数 > 0 后批量操作坞才挂载升起。
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu', { name: '更多', exact: true })).toHaveCount(0);
    // Esc 只关菜单、多选态必须保留：以卡片 overlay 的「选择站点」
    // aria-label 为探针钉死（Esc 二次消费退出多选时此处先红，指因明确）。
    const selectableLink = page.locator('a[aria-label^="选择站点"]:visible').first();
    await expect(selectableLink).toBeVisible({ timeout: 15_000 });
    // 点 overlay 链接本体而非卡片中心：中心点随展示模式/数据顺序
    // 可能落在收藏/速览等操作按钮上（CI 负载下双 attempt 同红、
    // 本地探针中心恰为 overlay 时恒过），点卡不选中且无报错。
    // 2026-12-13 33a069c47 CI 再红（本地 repeat 探针 6/6 + 高压 4/4
    // 恒过，首卡命中 overlay、点后已选 1、坞升起）：单点在 CI 高负载
    // 下可被懒挂载分区/图片加载的布局漂移吞掉，或选中后被分类数据
    // 到齐触发的剪枝清掉，单次点击无自愈。改带选中态核对的点选
    // 重试：每轮先查 data-navhub-selected，未选中才点（已选中绝不
    // 再点，避免 toggle 关掉），点后轮询坞升起；断言面不变——最终
    // 仍须批量坞可见，4 轮都选不上照样红，并带诊断数指因。
    const batchDock = page.getByRole('complementary', { name: '批量操作微浮坞' });
    const selectedCards = page.locator('[data-navhub-selected="true"]');
    for (let attempt = 0; attempt < 4; attempt++) {
      if (await batchDock.isVisible().catch(() => false)) break;
      if ((await selectedCards.count()) === 0) {
        // 2026-12-14 flake 根治：指针点 overlay 在 CI 高负载下被懒挂载
        // 分区/图片布局漂移吞掉（selected=0、坞恒不升起，单例 60s 超时
        // 连伤多单）。overlay 的 aria-label 本就声明「按空格切换选中」，
        // 改键盘激活：focus + Space 不经命中测试/坐标，布局漂移吞不掉；
        // 断言面不变——最终仍须批量坞可见。
        await selectableLink.scrollIntoViewIfNeeded().catch(() => {});
        await selectableLink.focus({ timeout: 10_000 }).catch(() => {});
        await page.keyboard.press('Space').catch(() => {});
      }
      const dockUp = await expect(batchDock)
        .toBeVisible({ timeout: 3_000 })
        .then(() => true)
        .catch(() => false);
      if (dockUp) break;
    }
    const diag = await page.evaluate(() => ({
      selected: document.querySelectorAll('[data-navhub-selected="true"]').length,
      dockDom: document.querySelectorAll('aside[aria-label="批量操作微浮坞"]').length,
      selectable: document.querySelectorAll('a[aria-label^="选择站点"]').length,
      firstLabel: document
        .querySelector('a[aria-label^="选择站点"]')
        ?.getAttribute('aria-label'),
    }));
    await expect(
      batchDock,
      `点卡后批量坞应升起（诊断 selected=${diag.selected} dockDom=${diag.dockDom} selectable=${diag.selectable} first=${diag.firstLabel}）`,
    ).toBeVisible({ timeout: 15_000 });
  });
});
