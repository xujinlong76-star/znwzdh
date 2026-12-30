import { expect, test, type Page } from '@playwright/test'
import { acquireNavReadLock, ensureBaselineHome, openToolbarMore } from './helpers';

// 导航读锁：settings 单分类播种 / degrade 降级桩窗口内首页数据被改写，
// 本文件让行等待（写者恢复基线后放行），避免读到中途数据假红
let releaseNavReadLock: (() => void) | undefined;
test.beforeAll(async ({ playwright }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', '视口矩阵单 project 执行');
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
// 三个 project 在 CI 均为同一 Chromium 且本文件逐用例 setViewportSize，
// 三倍重复执行不增加覆盖、只烧分片时长：只在 desktop-chromium 执行
test.beforeEach(async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', '视口矩阵单 project 执行');
});


/**
 * 「7 大网址展示模式 × 4 核心视口」Playwright 自动化布局与交互验收矩阵。
 *
 * 覆盖：
 *  - 7 大展示模式：standard / icon-wall / list / minimal / compact / rich / directory
 *  - 4 大核心视口：390×844 / 1024×768 / 1280×800 / 1440×900
 *
 * 五大硬门禁：
 *  1. 零横向溢出（scrollWidth <= innerWidth + 1）；
 *  2. 书签目录与列表类模式无幽灵留白截断（站点文本容器占用宽度 > 所在单元格宽度的 65%）；
 *  3. 顶栏搜索输入框文字区域与右侧 [AI] 按钮 BoundingBox 零交集；
 *  4. nav_view_mode Cookie 持久化 + page.reload() 首屏保态 + 控制台零 React Hydration Warning；
 *  5. 键盘无障碍一致性：任意模式下聚焦首张站点项按 Space 均可呼出站点速览面板（Esc 正常关闭）；
 *  6. 附带右下角小猫挂件空胶囊防回归校验（无有效文案/计数时不渲染空块）。
 *
 * R7 改写（2026-11-30，展示分层 Phase 2/3）：11 个旧风格选项已收敛为
 * 5 骨架 × 4 质感 × 3 密度，`[data-display-mode-option="<mode>"]` 不再
 * 存在；切换改为「密度 pill → surface-opt → layout-opt」三击（layout
 * 确认后关闭面板，surface/密度确认后面板保持打开），7 个旧模式按下表
 * 映射为 V2 三元组（反向映射 legacyModeForView 恰好还原旧 id，Cookie
 * 与 data-card-mode/data-card-variant 断言因此仍成立）：
 *   standard → card×minimal/standard；icon-wall → launchpad×minimal/standard；
 *   list → list×minimal/standard；minimal → directory×glow/compact；
 *   compact → list×minimal/compact；rich → editorial×glow/relaxed；
 *   directory → directory×minimal/standard。
 * 文本宽度断言的 directory 探针同步改写：目录行自 fc66ea4a 起只有标题，
 * 旧断言量的简介 <p> 已不存在，改量承载标题的内层文本列（见
 * assertTextWidthRatio 内注释）；list/compact 探针未变（渲染器仍有该节点）。
 * 断言改写说明：旧钩子 `[data-display-mode-option="<mode>"]` 上的一行
 * expect（toBeVisible）已删——该钩子随 11 旧选项一并消失；由三行新钩子
 * expect 替代（surface-opt 可见、surface 确认后面板仍可见、layout-opt
 * 可见）。其余断言只改探针与钩子、未删。
 */

const ALL_VIEW_MODES = [
  'standard',
  'icon-wall',
  'list',
  'minimal',
  'compact',
  'rich',
  'directory',
] as const

type ViewModeId = (typeof ALL_VIEW_MODES)[number]

/**
 * R7：7 个旧风格 → V2 三元组（见文件头）。反向映射 legacyModeForView
 * 把每个三元组恰好还原为旧 id，所以切换后的 Cookie（nav_view_mode）与
 * #main-content 的 data-card-mode、卡片的 data-card-variant 仍是旧 id，
 * 下游断言不用改值。
 */
const VIEW_MODE_TO_V2: Record<
  ViewModeId,
  { layout: 'card' | 'launchpad' | 'list' | 'directory' | 'editorial'; surface: 'minimal' | 'glow' | 'frosted' | 'terminal'; density: 'compact' | 'standard' | 'relaxed'; densityPill: '紧凑' | '标准' | '宽松' }
> = {
  standard: { layout: 'card', surface: 'minimal', density: 'standard', densityPill: '标准' },
  'icon-wall': { layout: 'launchpad', surface: 'minimal', density: 'standard', densityPill: '标准' },
  list: { layout: 'list', surface: 'minimal', density: 'standard', densityPill: '标准' },
  minimal: { layout: 'directory', surface: 'glow', density: 'compact', densityPill: '紧凑' },
  compact: { layout: 'list', surface: 'minimal', density: 'compact', densityPill: '紧凑' },
  rich: { layout: 'editorial', surface: 'glow', density: 'relaxed', densityPill: '宽松' },
  directory: { layout: 'directory', surface: 'minimal', density: 'standard', densityPill: '标准' },
}

const VIEWPORTS = [
  { name: '390x844', width: 390, height: 844, isMobile: true, isBelowMd: true },
  { name: '1024x768', width: 1024, height: 768, isMobile: false, isBelowMd: false },
  { name: '1280x800', width: 1280, height: 800, isMobile: false, isBelowMd: false },
  { name: '1440x900', width: 1440, height: 900, isMobile: false, isBelowMd: false },
] as const

const HYDRATION_RE =
  /hydrat|did not match|server rendered html|text content does not match|minified react error #(418|423|425)/i

interface RectBox {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

function intersectionArea(a: RectBox, b: RectBox): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  return w > 0 && h > 0 ? w * h : 0
}

/** 根据 VIEW_MODE_REGISTRY 契约计算当前视口下实际渲染模式（<640px 时 list 自动降级 standard） */
function expectedEffectiveMode(mode: ViewModeId, viewportWidth: number): ViewModeId {
  if (viewportWidth < 640 && mode === 'list') return 'standard'
  return mode
}

/** 等两帧布局稳定，不靠硬 sleep */
async function settleLayout(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  )
}

/** 等待首页水合、懒加载搜索栏与首批卡片渲染就绪 */
async function waitForHomeReady(page: Page) {
  await expect(page.getByRole('button', { name: '更多', exact: true })).toBeVisible({ timeout: 60_000 })
  const searchInput = page.locator('[data-search-input]')
  if (!(await searchInput.isVisible())) {
    // 移动端搜索入口无障碍名已改为「打开搜索」（#342 移动搜索线），兼容旧名
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.getByRole('button', { name: '打开搜索' }).or(page.getByRole('searchbox', { name: /搜索站点、标签或拼音/ })).first().click().catch(() => {})
      const shown = await expect(searchInput).toBeVisible({ timeout: 15_000 }).then(() => true).catch(() => false)
      if (shown) break
    }
  }
  await expect(searchInput).toBeVisible({ timeout: 60_000 })
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-search-input]')
    return !!el && Object.keys(el).some((key) => key.startsWith('__reactFiber$'))
  })
  // AI 切换已从输入框右侧移到面板顶栏 Tab（search-command-panel-1130 去重），
  // 旧探针 button[aria-label*="AI 模式"] 不再存在：聚焦输入框等「AI 找站」
  // Tab 出现证明搜索面板已水合，随后 Esc 收起面板不干扰后续布局断言
  await searchInput.click()
  await expect(page.getByRole('tab', { name: 'AI 找站' })).toBeVisible({ timeout: 60_000 })
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-navhub-site-id] a[data-prefetch-target="true"]', {
    state: 'visible',
    timeout: 60_000,
  })
  await settleLayout(page)
}

/** 通过顶栏可视化切换面板（桌面 Popover / 移动端 Bottom Sheet）切换模式
 * R7：旧钩子 [data-display-mode-option="<mode>"] 已不存在（11 旧选项改为
 * 5 layout + 4 surface + 密度 pill）。点击顺序固定为密度 pill →
 * surface-opt → layout-opt：密度与质感确认后面板保持打开，骨架确认后
 * 关闭面板并提交——layout 必须最后点，否则面板提前关闭，后两击点不到。 */
async function switchViewModeViaToolbar(
  page: Page,
  targetMode: ViewModeId,
  viewport: (typeof VIEWPORTS)[number],
) {
  // 首点可能丢在未水合的占位按钮上（点击无响应），或切换器 chunk 仍在冷
  // 编译（2026-11-30 电脑实测：display-mode.spec 的 openPanel 首点丢、
  // 第二点也丢都出现过）。
  const trigger = page.locator('[data-testid="site-display-mode-trigger"]:visible').first()
  // 前一模式的搜索重叠检查/Space 速览会把搜索面板留在展开态
  // （error-context 实证：combobox +「收起搜索」[expanded]，顶栏
  // 触发器被搜索层遮住，:visible 恒空），页面也可能停在滚动中途
  // （2026-12-09 CI 分片 3/4 两轮实证）。切换前先收起搜索面板并
  // 回顶，再以水合级预算等触发器可见，断言意图不变。
  // 收起按钮有两个同名近似（「收起搜索」/「收起搜索面板」），非精确
  // 匹配会撞严格模式被 catch 吞掉、面板收不掉（同轮 error-context
  // 实证仍 [expanded]）。精确匹配逐个试 + Escape，轮询到触发器
  // 可见为止；仍以 60s 断言兜底，断言意图不变。
  const collapseDeadline = Date.now() + 30_000
  while (Date.now() < collapseDeadline) {
    if (await trigger.isVisible().catch(() => false)) break
    // 先收搜索再开「更多」：移动端搜索展开时工具行整行隐藏，「更多」
    // 按钮不可见，此时 openToolbarMore 会把 60s 预算烧在点隐藏按钮上，
    // 轮询 deadline 先过期（2026-12-13 CI 分片 3/4 390 实证）。
    // Escape 只在搜索展开时按——无条件 Escape 会把刚打开的「更多」
    // 菜单关掉，触发器永不可见。
    let collapsedSearch = false
    for (const name of ['收起搜索', '收起搜索面板']) {
      const btn = page.getByRole('button', { name, exact: true })
      if (await btn.isVisible().catch(() => false)) {
        await btn.click({ timeout: 5_000 }).catch(() => {})
        collapsedSearch = true
      }
    }
    if (collapsedSearch) {
      await page.keyboard.press('Escape').catch(() => {})
      await page.waitForTimeout(500)
      continue
    }
    await openToolbarMore(page).catch(() => {})
    if (await trigger.isVisible().catch(() => false)) break
    await page.waitForTimeout(500)
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })).catch(() => {})
  await expect(trigger).toBeVisible({ timeout: 60_000 })
  const sheetOrPanel = viewport.isBelowMd
    ? page.getByTestId('site-display-mode-sheet')
    : page.getByTestId('display-panel')
  // 面板打开后可能立刻又自动合上（2026-11-30 电脑实测：A5 探针见过打开
  // 后 150ms 内合上；矩阵 1440 minimal 切换亦然——旧轮询在面板一可见
  // 就退出，随后的 toBeVisible 却 15s 都找不到面板，整轮只剩 29.6s、
  // 远短于 30s 轮询 + 15s 断言的上限，证明面板确曾打开过又合上了）。
  // 只认“连续两次检查都可见”的稳态打开：点按后等 1s 再查（避免
  // 打开中途又点一次把刚打开的面板 toggle 关），可见后再等 500ms
  // 复核；未见则继续点触发器，最多 30s。
  const openDeadline = Date.now() + 30_000
  let stablyOpen = false
  while (Date.now() < openDeadline) {
    if (await sheetOrPanel.isVisible().catch(() => false)) {
      await page.waitForTimeout(500)
      if (await sheetOrPanel.isVisible().catch(() => false)) {
        stablyOpen = true
        break
      }
      continue
    }
    // 真触发器是 toggle：aria-expanded=true 时再点会把面板点关，
    // 陷入开/关奇偶竞态（chunk 冷加载时面板迟现最易触发）。
    const expanded = await trigger.getAttribute('aria-expanded').catch(() => null)
    if (expanded !== 'true') {
      await trigger.click({ timeout: 5_000 }).catch(() => {})
    }
    await page.waitForTimeout(1000)
  }

  if (viewport.isBelowMd) {
    expect(stablyOpen, '30s 内抽屉未稳态打开').toBe(true)
    await expect(page.getByTestId('site-display-mode-sheet')).toBeVisible()
  } else {
    expect(stablyOpen, '30s 内面板未稳态打开').toBe(true)
    await expect(page.getByTestId('display-panel')).toBeVisible({ timeout: 15_000 })
  }

  const v2 = VIEW_MODE_TO_V2[targetMode]
  const panel = page.getByTestId('display-panel')
  // 面板刚打开时内容会抖动/重挂（Floating UI 定位 + 懒加载切换器落位）：
  // 2026-11-30 电脑实测选项 rect 在打开后 100ms 内挪过一次，PROBE-ESC
  // 首轮与矩阵 1024 rich 切换都曾因此丢点击（“not stable”+“detached”）。
  // 每击最多重试 3 次（display-mode.spec.ts 的 selectLayout/selectSurface
  // 同款）；点按本身是幂等的（同一密度/质感/骨架重提交无副作用），
  // 面板若关了先重开再点。
  const clickOption = async (target: ReturnType<Page['locator']>) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!(await sheetOrPanel.isVisible().catch(() => false))) {
        // 面板关闭后「更多」菜单一并收起，触发器随菜单卸载：
        // 重开须先开菜单再点触发器（toggle 守卫同上）。
        await openToolbarMore(page).catch(() => {})
        const expanded = await trigger.getAttribute('aria-expanded').catch(() => null)
        if (expanded !== 'true') {
          await trigger.click({ timeout: 5_000 }).catch(() => {})
        }
        try {
          await expect(sheetOrPanel).toBeVisible({ timeout: 5_000 })
        } catch {
          // 未出现也继续，下一轮点按失败会再重试。
        }
      }
      try {
        await target.click({ timeout: 10_000 })
        return
      } catch (e) {
        if (attempt === 2) throw e
      }
    }
  }
  await clickOption(
    panel
      .getByRole('group', { name: '快捷切换排版间距' })
      .getByRole('button', { name: v2.densityPill, exact: true }),
  )
  const surfaceOption = page.getByTestId(`surface-opt-${v2.surface}`)
  await expect(surfaceOption).toBeVisible()
  await clickOption(surfaceOption)
  await expect(page.getByTestId('display-panel')).toBeVisible()
  const layoutOption = page.getByTestId(`layout-opt-${v2.layout}`)
  await expect(layoutOption).toBeVisible()
  await clickOption(layoutOption)

  if (viewport.isBelowMd) {
    await expect(page.getByTestId('site-display-mode-sheet')).toBeHidden({ timeout: 10_000 })
  }

  const effective = expectedEffectiveMode(targetMode, viewport.width)
  await expect(page.locator('#main-content')).toHaveAttribute('data-card-mode', effective)
  await expect(
    page.locator(`[data-navhub-site-id][data-card-variant="${effective}"]`).first(),
  ).toBeVisible()
  await settleLayout(page)
}

/** 断言 1：零横向溢出（scrollWidth <= innerWidth + 1） */
async function assertNoHorizontalOverflow(page: Page, contextLabel: string) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(
    metrics.scrollWidth,
    `${contextLabel} 横向溢出：scrollWidth(${metrics.scrollWidth}) > innerWidth(${metrics.innerWidth}) + 1`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1)
}

/** 断言 2：书签目录与列表类模式下站点文本容器实际占用宽度 > 所在单元格宽度的 65% */
async function assertTextWidthRatio(
  page: Page,
  effectiveMode: ViewModeId,
  contextLabel: string,
) {
  if (effectiveMode !== 'directory' && effectiveMode !== 'list' && effectiveMode !== 'compact') {
    return
  }

  const samples = await page.evaluate((mode) => {
    const cards = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-navhub-site-id][data-card-variant="${mode}"]`),
    )
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 40 && r.height > 10
      })
      .slice(0, 6)

    return cards.map((card) => {
      const cellRect = card.getBoundingClientRect()
      // 定位承载站点标题（与简介）的主文本容器：
      // - directory：R7 改写——目录行自 fc66ea4a 起只有标题，简介/域名 <p>
      //   已随简介一并退掉（resolver descLines 0，非无损变化），旧探针
      //   `card.querySelector('p')` 永远是 null；改量承载标题的内层文本列
      //  （外层 .min-w-0.flex-1 内再套一层同名 div，标题行在里层）。
      //   阈值与语义不变：文本列须吃满单元格宽度，防幽灵留白截断。
      // - list：内层含标题+简介+域名的主文本列
      // - compact：内容区主列（不含右侧星标）
      let textBox: HTMLElement | null = null
      if (mode === 'directory') {
        textBox =
          card.querySelector<HTMLElement>('.min-w-0.flex-1 .min-w-0.flex-1') ??
          card.querySelector<HTMLElement>('.min-w-0.flex-1')
      } else if (mode === 'list') {
        const p = card.querySelector<HTMLElement>('p')
        textBox =
          p?.parentElement ??
          card.querySelector<HTMLElement>('.pointer-events-none .min-w-0.flex-1')
      } else {
        textBox = card.querySelector<HTMLElement>('.pointer-events-none.min-w-0.flex-1')
      }

      const textRect = textBox?.getBoundingClientRect()
      const titleText =
        (card.querySelector<HTMLElement>('a[href^="/site/"], span[title]')?.textContent || '').trim()
      return {
        title: titleText,
        cellWidth: Math.round(cellRect.width * 10) / 10,
        textWidth: textRect ? Math.round(textRect.width * 10) / 10 : 0,
        ratio: textRect && cellRect.width > 0 ? textRect.width / cellRect.width : 0,
      }
    })
  }, effectiveMode)

  expect(samples.length, `${contextLabel} 未采样到可见站点单元格`).toBeGreaterThan(0)
  for (const s of samples) {
    expect(
      s.ratio,
      `${contextLabel} 站点「${s.title}」文本容器宽度 ${s.textWidth}px / 单元格 ${s.cellWidth}px = ${(s.ratio * 100).toFixed(1)}%，低于 65% 下限（疑似幽灵留白截断回归）`,
    ).toBeGreaterThan(0.65)
    expect(
      s.textWidth,
      `${contextLabel} 站点「${s.title}」文本容器过窄 (${s.textWidth}px)`,
    ).toBeGreaterThan(100)
  }
}

/** 断言 3：顶栏搜索框文字区域与右侧操作簇 BoundingBox 零交集（原 [AI] 按钮已去重移除） */
async function assertSearchInputAndAiButtonNoOverlap(page: Page, contextLabel: string) {
  // 移动端搜索默认收起：先点「打开搜索」展开，输入框与 AI 按钮才进布局
  const openSearch = page.getByRole('button', { name: '打开搜索' })
  if (await openSearch.isVisible().catch(() => false)) {
    for (let attempt = 0; attempt < 3; attempt++) {
      await openSearch.click().catch(() => {})
      const shown = await expect(page.locator('[data-search-input]')).toBeVisible({ timeout: 10_000 }).then(() => true).catch(() => false)
      if (shown) break
    }
    await expect(page.locator('[data-search-input]')).toBeVisible({ timeout: 15_000 })
  }
  const boxes = await page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[placeholder*="搜索"]'))
    const input = inputs.find((el) => {
      const r = el.getBoundingClientRect()
      return r.width > 10 && r.height > 10
    })
    // AI 切换按钮已去重移除（search-command-panel-1130）：输入框右侧是
    // 操作簇（快捷键徽章 / 超级搜索按钮），重叠断言改量输入框与其
    // flex 同级操作簇——语义不变（输入文字区不被右侧控件压住）
    const cluster = input?.parentElement?.lastElementChild as HTMLElement | null
    const aiBtn = cluster && cluster !== input ? cluster : null
    if (!input || !aiBtn) return null
    const ir = input.getBoundingClientRect()
    const ar = aiBtn.getBoundingClientRect()
    return {
      input: {
        left: ir.left,
        top: ir.top,
        right: ir.right,
        bottom: ir.bottom,
        width: ir.width,
        height: ir.height,
      },
      aiBtn: {
        left: ar.left,
        top: ar.top,
        right: ar.right,
        bottom: ar.bottom,
        width: ar.width,
        height: ar.height,
      },
    }
  })

  expect(boxes, `${contextLabel} 未找到可见的顶栏搜索输入框或右侧操作簇`).not.toBeNull()
  if (!boxes) return

  const overlap = intersectionArea(boxes.input, boxes.aiBtn)
  expect(
    overlap,
    `${contextLabel} 搜索框 (${Math.round(boxes.input.left)}..${Math.round(boxes.input.right)}) 与右侧操作簇 (${Math.round(boxes.aiBtn.left)}..${Math.round(boxes.aiBtn.right)}) 重叠 ${overlap.toFixed(1)}px²`,
  ).toBe(0)
  expect(
    boxes.input.right,
    `${contextLabel} 搜索输入框右缘超出右侧操作簇左缘`,
  ).toBeLessThanOrEqual(boxes.aiBtn.left + 1)
  expect(boxes.input.width, `${contextLabel} 搜索输入框被过度挤压`).toBeGreaterThanOrEqual(80)
}

/** 断言 4：Cookie 持久化 + page.reload() 首屏保持所选模式 + 零 React Hydration Warning */
async function assertCookiePersistenceAndZeroHydration(
  page: Page,
  selectedMode: ViewModeId,
  viewport: (typeof VIEWPORTS)[number],
  hydrationWarnings: string[],
  pageErrors: string[],
) {
  const cookieStr = await page.evaluate(() => document.cookie)
  expect(
    cookieStr,
    `[${viewport.name}/${selectedMode}] document.cookie 缺少 nav_view_mode=${selectedMode}（实际：${cookieStr}）`,
  ).toContain(`nav_view_mode=${selectedMode}`)

  const warnBefore = hydrationWarnings.length
  const errBefore = pageErrors.length

  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitForHomeReady(page)

  const effective = expectedEffectiveMode(selectedMode, viewport.width)
  await expect(page.locator('#main-content')).toHaveAttribute('data-card-mode', effective)
  await expect(
    page.locator(`[data-navhub-site-id][data-card-variant="${effective}"]`).first(),
  ).toBeVisible()

  expect(
    hydrationWarnings.slice(warnBefore),
    `[${viewport.name}/${selectedMode}] reload 后出现 React Hydration Warning`,
  ).toEqual([])
  expect(
    pageErrors.slice(errBefore),
    `[${viewport.name}/${selectedMode}] reload 后出现页面未捕获异常`,
  ).toEqual([])
}

/** 断言 5：键盘无障碍一致性——聚焦首张站点项按 Space 呼出速览弹窗，Esc 正常关闭 */
async function assertKeyboardSpaceOpensPeek(
  page: Page,
  effectiveMode: ViewModeId,
  contextLabel: string,
) {
  const firstAnchor = page
    .locator(`[data-navhub-site-id][data-card-variant="${effectiveMode}"] a[data-prefetch-target="true"]`)
    .first()
  await expect(firstAnchor, `${contextLabel} 首张卡片主链接不可见`).toBeVisible()
  await firstAnchor.scrollIntoViewIfNeeded()
  // 渐进渲染会替换卡片节点：单次 focus 后节点被换掉则焦点掉回 body。
  // 有界重试「聚焦→确认焦点」，断言的仍是同一行为（主链接可聚焦）。
  await expect
    .poll(
      async () => {
        await firstAnchor.focus().catch(() => {})
        return page.evaluate(
          (el) => document.activeElement === el,
          await firstAnchor.elementHandle().catch(() => null),
        )
      },
      { timeout: 15_000 },
    )
    .toBe(true)

  await page.keyboard.press('Space')
  // 精准匹配 Radix SitePeekDialog（排除隐藏态常驻的 #mobile-nav-drawer 与小猫 .xm-panel）
  const peekDialog = page
    .locator('[role="dialog"][data-state="open"]')
    .filter({ has: page.getByRole('button', { name: '访问主站' }) })
  await expect(peekDialog, `${contextLabel} 按 Space 后未呼出站点速览面板`).toBeVisible({
    timeout: 15_000,
  })

  // 弹窗刚打开时别立刻按 Esc：速览是动态 import，打开后还拉单站详情
  // 与平替（setSiteDetail 触发重渲染），焦点移入与 DismissableLayer
  // 注册都在挂载后的 effect 里；2026-11-30 电脑实测：不加等待时
  // 1024/1440 的 standard 速览 Esc 连续 3 轮按一次就关不上（10s 内
  // 计数恒为 1），而插桩多等约 0.4s（几轮 evaluate）后 9/9 一次就关。
  // 等焦点进弹窗且内容稳定（scrollHeight 与按钮数连续两次读值一致，
  // 间隔 500ms）再按——真实用户也是看清弹窗才按 Esc，测的是“稳态下
  // 一次 Esc 能关”，不是“挂载瞬间 50ms 内按 Esc 能关”。
  const settleDeadline = Date.now() + 10_000
  let settled = false
  let last: { h: number; n: number } | null = null
  while (Date.now() < settleDeadline) {
    const cur = await page.evaluate(() => {
      const dlg = document.querySelector('[role="dialog"][data-state="open"]') as HTMLElement | null
      const focusInside = !!dlg && !!document.activeElement && dlg.contains(document.activeElement)
      return {
        focusInside,
        h: dlg ? dlg.scrollHeight : -1,
        n: dlg ? dlg.querySelectorAll('button').length : -1,
      }
    })
    if (cur.focusInside && last && cur.h === last.h && cur.n === last.n) {
      settled = true
      break
    }
    last = { h: cur.h, n: cur.n }
    await page.waitForTimeout(500)
  }
  expect(settled, `${contextLabel} 速览弹窗 10s 内未进入稳态（焦点/内容）`).toBe(true)

  await page.keyboard.press('Escape')
  await expect(peekDialog, `${contextLabel} 按 Esc 后站点速览面板未关闭`).toHaveCount(0, {
    timeout: 10_000,
  })
}

/** 断言 6：右下角小猫挂件无空白文字胶囊（无有效文案/数字时不渲染可见空块） */
async function assertNoEmptyCatCapsule(page: Page, contextLabel: string) {
  const emptyVisibleCapsules = await page.evaluate(() => {
    const xm = document.getElementById('xiaomaomao')
    if (!xm) return []
    const problems: string[] = []
    for (const sel of ['.xm-bubble', '.xm-fish-n', '.xm-p-lv']) {
      const el = xm.querySelector<HTMLElement>(sel)
      if (!el) continue
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      const text = (el.textContent || '').trim()
      const visible =
        cs.display !== 'none' &&
        cs.visibility !== 'hidden' &&
        parseFloat(cs.opacity || '1') > 0.05 &&
        r.width > 1 &&
        r.height > 1
      if (visible && text.length === 0) {
        problems.push(`${sel} (${Math.round(r.width)}x${Math.round(r.height)})`)
      }
    }
    return problems
  })
  expect(
    emptyVisibleCapsules,
    `${contextLabel} 小猫挂件存在无文字空胶囊：${emptyVisibleCapsules.join(', ')}`,
  ).toEqual([])
}

test.describe('7 大网址展示模式 × 多视口自动化布局与交互验收矩阵', () => {
  test.setTimeout(180_000)

  for (const vp of VIEWPORTS) {
    test(`视口 ${vp.name}：遍历全部 7 种展示模式（溢出 / 文本宽度占比 / 搜索栏零重叠 / Cookie 重载零水合告警 / Space 速览）`, async ({
      page,
    }) => {
      const hydrationWarnings: string[] = []
      const pageErrors: string[] = []

      page.on('console', (msg) => {
        const text = msg.text()
        if (HYDRATION_RE.test(text)) {
          hydrationWarnings.push(`[${msg.type()}] ${text.slice(0, 300)}`)
        }
      })
      page.on('pageerror', (err) => {
        pageErrors.push(String(err).slice(0, 300))
      })

      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForHomeReady(page)

      // 1280×800 主力桌面档对全部 7 种模式逐一做 reload + Space 全检；
      // 其余 3 档视口同样遍历全部 7 种模式检验布局/溢出/文本宽度/搜索栏，并对代表模式验证 reload 与 Space，
      // 保证整套 4×7=28 组合全覆盖且总耗时稳定可控。
      const reloadModes: ReadonlySet<ViewModeId> =
        vp.width === 1280
          ? new Set(ALL_VIEW_MODES)
          : vp.isMobile
            ? new Set<ViewModeId>(['directory', 'list'])
            : new Set<ViewModeId>(['directory', 'icon-wall'])

      const spaceModes: ReadonlySet<ViewModeId> =
        vp.width === 1280
          ? new Set(ALL_VIEW_MODES)
          : new Set<ViewModeId>(['directory', 'standard'])

      for (const mode of ALL_VIEW_MODES) {
        const ctx = `[${vp.name} / ${mode}]`
        const effective = expectedEffectiveMode(mode, vp.width)

        await switchViewModeViaToolbar(page, mode, vp)
        await assertNoHorizontalOverflow(page, ctx)
        await assertTextWidthRatio(page, effective, ctx)
        await assertSearchInputAndAiButtonNoOverlap(page, ctx)

        if (reloadModes.has(mode)) {
          await assertCookiePersistenceAndZeroHydration(
            page,
            mode,
            vp,
            hydrationWarnings,
            pageErrors,
          )
          // reload 之后再次复核零溢出与无幽灵留白
          await assertNoHorizontalOverflow(page, `${ctx} after-reload`)
          await assertTextWidthRatio(page, effective, `${ctx} after-reload`)
        }

        if (spaceModes.has(mode)) {
          await assertKeyboardSpaceOpensPeek(page, effective, ctx)
        }
      }

      // 移动端切回桌面时验证 list 自动恢复
      if (vp.isMobile) {
        await switchViewModeViaToolbar(page, 'list', vp)
        await expect(page.locator('#main-content')).toHaveAttribute('data-card-mode', 'standard')
        await page.setViewportSize({ width: 1280, height: 800 })
        await settleLayout(page)
        await expect(page.locator('#main-content')).toHaveAttribute('data-card-mode', 'list')
      }

      await assertNoEmptyCatCapsule(page, `[${vp.name}]`)

      expect(hydrationWarnings, `[${vp.name}] 控制台存在 React Hydration Warning`).toEqual([])
      expect(pageErrors, `[${vp.name}] 页面存在未捕获运行时异常`).toEqual([])
    })
  }
})
