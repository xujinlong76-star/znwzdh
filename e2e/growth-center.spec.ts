import { test, expect, type Page } from '@playwright/test'
import { clickUntilVisible } from './helpers'
import { readFileSync } from 'node:fs'

// Playwright 1.65 的加载器要求 JSON 导入带 `with { type: 'json' }`；
// 为避免转译器差异，改用 fs 直读（运行 cwd 恒为仓库根）。
const levelConfigs = JSON.parse(
  readFileSync('apps/web-overlay/src/config/levelConfigs.json', 'utf-8'),
) as LevelConfig[]

/**
 * /me/growth 成长与任务页 E2E（2026-11-30，D 线）。
 *
 * 落点纠正（侦察报告 REPORT.md §六；不得按规格六原文照抄）：
 * - 位置为仓库根 e2e/（tests/e2e/ 不存在）；跑 `--project=desktop-chromium`
 *  （无 `chromium` project；移动端用 `mobile-narrow`，390×844 已内置）。
 * - 成长页无后端接口（onboardingNodes 全仓 0 命中，纯 localStorage）：
 *   故障注入改道 localStorage 预置，不得 mock 不存在的接口。
 * - /me/growth 无需鉴权，storageState 不用配；每个用例都是独立 context，
 *   localStorage 天然为空，种子用 addInitScript 在导航前写入。
 * - GROWTH_URL 指向本分支开发服务器（默认相对路径走 baseURL；跑
 *   `node scripts/e2e-local.mjs` 时 baseURL 即自动挑的空闲端口）。
 *   绝不对 :3005（旧构建）跑。
 *
 * 裁决（父代理 2026-11-30 定，以裁决为准，规格原文示例数字一律不采用）：
 * - 裁决 1（倍率口径）：任务 XP 固定入账、不吃倍率；任务行展示固定 +10 XP。
 *   本文件凡涉及任务 XP 的期望值一律按 +10（formatTaskXp 的
 *   applyMultiplier=false 分支）写，不得出现 +12。
 * - 裁决 2（等级阶梯）：保留 main 16 级。levelConfigs.json（A 线已按 main
 *   LEVELS 重推导，16 条）是唯一数据源；本文件不另抄阈值/头衔，
 *   期望值一律从该 JSON 实时推导。规格五的 Lv.2=30 / Lv.3=100 /
 *   Lv.10=4800 等数值是与 main 冲突的旧示例，不得使用。
 *   满级为 Lv.16（16000 XP），不是 Lv.10。
 *
 * 断言策略：首访会触发真实结算（GrowthTracker 每日到访 +5 XP；
 * 已完成的每日/每周任务在结算时发固定 XP），因此凡涉及 XP 绝对值的
 * 断言一律读页面显示值、再与 levelConfigs.json 做一致性校验
 *（显示 current + 显示 remaining == next.requiredXp），不写死种子值。
 */

const GROWTH_URL = process.env.GROWTH_URL || '/me/growth'
const STORAGE_KEY = 'navhub.growth.v1'
const AI_FIND_URL = '/?from=growth_task&focus=search&hint=ai&scene=make-ppt'

/** 成长日 key：本地时区 04:00 切日（growth-lazy.ts growthDayKey 原样复刻）。 */
function growthDayKey(d: Date = new Date()): string {
  const local = new Date(d.getFullYear(), d.getMonth(), d.getDate() - (d.getHours() < 4 ? 1 : 0))
  const m = `${local.getMonth() + 1}`.padStart(2, '0')
  const day = `${local.getDate()}`.padStart(2, '0')
  return `${local.getFullYear()}-${m}-${day}`
}

function addDaysKey(key: string, delta: number): string {
  const [y, m, d] = key.split('-').map(Number)
  const dt = new Date(y, m - 1, d + delta)
  const mm = `${dt.getMonth() + 1}`.padStart(2, '0')
  const dd = `${dt.getDate()}`.padStart(2, '0')
  return `${dt.getFullYear()}-${mm}-${dd}`
}

/** hashKey（growth.ts 原样复刻）：每日槽位分配只依赖它，可在用例内预测当日槽位。 */
function hashKey(key: string): number {
  let h = 0
  for (let i = 0; i < key.length; i += 1) h = (h * 31 + key.charCodeAt(i)) >>> 0
  return h
}

interface LevelConfig {
  level: number
  title: string
  requiredXp: number
  rewards: { badge: string; catAction: string; titleUnlock: string }
  badgeTier: string
  themeAccent: string
}

/** 按累计 XP 从 JSON 解析当前/下一级（唯一等级数据源，不另抄阈值与头衔）。 */
function resolveLevel(totalXp: number): { current: LevelConfig; next: LevelConfig | null } {
  const sorted = [...levelConfigs].sort((a, b) => a.requiredXp - b.requiredXp)
  let current = sorted[0] as LevelConfig
  let next: LevelConfig | null = null
  for (const cfg of sorted) {
    if (totalXp >= cfg.requiredXp) current = cfg
    else {
      next = cfg
      break
    }
  }
  return { current, next }
}

/** 今日槽位预测（growth.ts assignDailySlots 原样复刻；无历史行为时主轨为 AI 池）。 */
function predictDailySlots(todayKey: string): {
  shallow: string
  coreA: string
  coreB: string
  settle: string
} {
  const SHALLOW = ['sh-brief', 'sh-sites', 'sh-hot']
  const CORE_AI = ['core-ai-find', 'core-search']
  const SETTLE = ['st-fav', 'st-cat', 'st-custom']
  const h = hashKey(todayKey)
  const coreAIndex = h % CORE_AI.length
  return {
    shallow: SHALLOW[h % SHALLOW.length] as string,
    coreA: CORE_AI[coreAIndex] as string,
    coreB: CORE_AI[(coreAIndex + 1) % CORE_AI.length] as string,
    settle: SETTLE[(h >> 3) % SETTLE.length] as string,
  }
}

/** 导航前用 addInitScript 预置 localStorage 成长档案（partial JSON 即可，parse 会合并默认值）。 */
async function seedProfile(page: Page, patch: Record<string, unknown>): Promise<void> {
  await page.addInitScript((seed: string) => {
    window.localStorage.setItem('navhub.growth.v1', seed)
  }, JSON.stringify(patch))
}

/** 收集本页 console.warn（Case 2 兜底守卫是否误触发 / 是否真实命中）。 */
function collectWarnings(page: Page): string[] {
  const warnings: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'warning' || msg.type() === 'error') warnings.push(msg.text())
  })
  return warnings
}

async function gotoGrowth(page: Page): Promise<void> {
  await page.goto(GROWTH_URL, { waitUntil: 'domcontentloaded', timeout: 120_000 })
  await page.waitForLoadState('load', { timeout: 120_000 }).catch(() => {})
  await expect(page.getByTestId('growth-hero-bar')).toBeVisible({ timeout: 120_000 })
}

test.describe('Case 1：首屏压缩与横幅清理（1280×800）', () => {
  test('横幅内无「← 用户中心」链接；Hero ≤196px；新手卡与今日任务卡落在首屏', async ({
    page,
  }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    await gotoGrowth(page)
    await page.screenshot({ path: test.info().outputPath('case1-first-screen-1280.png') })

    // P0-3：大标题横幅已删，页内不得再有「← 用户中心」返回链接。
    await expect(page.getByRole('link', { name: /用户中心/ })).toHaveCount(0)
    await expect(page.getByText('← 用户中心')).toHaveCount(0)

    const hero = page.getByTestId('growth-hero-bar')
    const heroBox = await hero.boundingBox()
    expect(heroBox, 'Hero 应渲染出盒模型').not.toBeNull()
    expect(heroBox!.height).toBeLessThanOrEqual(196)

    const onboarding = page.getByTestId('onboarding-week-card')
    const onboardingBox = await onboarding.boundingBox()
    expect(onboardingBox, '新手卡应渲染出盒模型').not.toBeNull()
    expect(onboardingBox!.y).toBeLessThan(360)
    expect(onboardingBox!.y + onboardingBox!.height).toBeLessThanOrEqual(760)

    const daily = page.getByTestId('daily-tasks-card')
    const dailyBox = await daily.boundingBox()
    expect(dailyBox, '今日任务卡应渲染出盒模型').not.toBeNull()
    expect(dailyBox!.y).toBeLessThan(620)

    const firstTask = daily.locator('ul li').first()
    const firstTaskBox = await firstTask.boundingBox()
    expect(firstTaskBox, '首条今日任务应渲染出盒模型').not.toBeNull()
    expect(firstTaskBox!.y + firstTaskBox!.height).toBeLessThanOrEqual(800)
  })
})

test.describe('Case 2：新手一周 1–7 严格渲染（P0-1）', () => {
  test('全新用户：7 个节点无缺失，数字 6 不被 ✓ 顶替', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    await gotoGrowth(page)

    for (let day = 1; day <= 7; day += 1) {
      const node = page.getByTestId(`onboarding-day-${day}`)
      await expect(node).toBeVisible()
      // 数字常显：完成态只追加 ' ✓' 后缀，绝不用 ✓ 顶掉数字（C 线修法）。
      await expect(node).toHaveText(new RegExp(`^\\s*${day}( ✓)?\\s*$`))
    }
    // 与修前复现 `1 2 3 4 5 ✓ 7` 对照：第 6 天格子必须含有数字 6。
    await expect(page.getByTestId('onboarding-day-6')).toContainText('6')
  })

  test('d6 已完成态（看过成长档案）仍保留数字 6', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    // 触发 main 旧 bug 的同一条件：rookiePanelSeen=true（打开本页即 d6 完成）。
    await seedProfile(page, { rookiePanelSeen: true })
    await gotoGrowth(page)

    await expect(page.getByTestId('onboarding-day-6')).toHaveText(/^\s*6 ✓\s*$/)
    for (let day = 1; day <= 7; day += 1) {
      await expect(page.getByTestId(`onboarding-day-${day}`)).toContainText(String(day))
    }
  })

  test('缺失兜底守卫已发布且完整数据不误触发', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    const warnings = collectWarnings(page)
    await gotoGrowth(page)

    // 完整数据下守卫不得误触发，也不得渲染兜底节点。
    expect(warnings.filter((w) => w.includes('Missing onboarding config'))).toEqual([])
    await expect(page.getByText(/第 \d 天成长目标/)).toHaveCount(0)

    // 守卫真实存在于下发的客户端包里（非空跑）：
    // rookieStatus 恒返回 7 条，缺失某天的 props 在真实页面上无法经 localStorage
    // 造出——缺失触发路径本身由 C 线单测 apps/web/test/today-and-tasks-view.test.ts
    //（`[Growth] Missing onboarding config for day 6` 断言）覆盖；此处校验
    // 该守卫字符串确实随本次构建下发。
    const scriptSrcs = await page
      .locator('script[src]')
      .evaluateAll((els) => els.map((el) => (el as HTMLScriptElement).src))
    const chunks = await Promise.all(
      scriptSrcs.map((src) => fetch(src).then((r) => r.text()).catch(() => '')),
    )
    expect(chunks.join('\n')).toContain('Missing onboarding config for day')
  })
})

test.describe('Case 3：等级读数与权益预览同源（levelConfigs.json，16 级）', () => {
  test('Hero 等级读数与 JSON 一致（累计口径）；全页仅 1 处「升至 Lv.N」', async ({
    page,
  }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    await seedProfile(page, { totalXp: 100 })
    await gotoGrowth(page)

    const hero = page.getByTestId('growth-hero-bar')
    const heroText = (await hero.innerText()).replace(/\s+/g, ' ')
    const xpMatch = heroText.match(/(\d+) \/ (\d+) XP/)
    expect(xpMatch, `Hero 应显示累计 XP（实测文本：${heroText}）`).not.toBeNull()
    const displayedXp = Number(xpMatch![1])
    const displayedNext = Number(xpMatch![2])
    const { current, next } = resolveLevel(displayedXp)
    expect(next, '种子 100 XP 附近应有下一级').not.toBeNull()
    expect(displayedNext).toBe(next!.requiredXp)
    expect(heroText).toContain(`Lv.${current.level}`)
    expect(heroText).toContain(current.title)
    const remainMatch = heroText.match(/还差 (\d+) XP 升至 Lv\.(\d+)「([^」]+)」/)
    expect(remainMatch, `Hero 应显示剩余 XP（实测文本：${heroText}）`).not.toBeNull()
    expect(Number(remainMatch![1])).toBe(next!.requiredXp - displayedXp)
    expect(Number(remainMatch![2])).toBe(next!.level)
    expect(remainMatch![3]).toBe(next!.title)

    // 里程碑预告大卡已删：升级提示只剩 Hero 内这一行。
    await expect(page.getByText(/升至 Lv\./)).toHaveCount(1)
    await expect(page.locator('[data-next-milestone-card="true"]')).toHaveCount(0)
  })

  test('权益预览 Popover 同源渲染，单条 ≤14 字，无旧文案', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    await seedProfile(page, { totalXp: 100 })
    await gotoGrowth(page)

    const hero = page.getByTestId('growth-hero-bar')
    const heroText = (await hero.innerText()).replace(/\s+/g, ' ')
    const displayedXp = Number(heroText.match(/(\d+) \/ (\d+) XP/)![1])
    const { next } = resolveLevel(displayedXp)
    expect(next).not.toBeNull()

    await page.getByRole('button', { name: /权益预览/ }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const expectedPerks = [
      `解锁「${next!.title}」头衔`,
      `解锁${next!.rewards.badge}`,
      next!.rewards.catAction,
    ]
    const dialogText = (await dialog.innerText()).replace(/\s+/g, ' ')
    for (const perk of expectedPerks) {
      expect(dialogText).toContain(perk)
      expect(perk.length).toBeLessThanOrEqual(14)
    }
    // 旧分叉文案不得再出现（Lv.3 summary 的「探索者主题色徽标」）。
    await expect(page.getByText('探索者主题色徽标')).toHaveCount(0)
  })

  test('满级态：Lv.16 时 MAX，无权益预览与临门升级按钮', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    await seedProfile(page, { totalXp: 16000 })
    await gotoGrowth(page)

    const hero = page.getByTestId('growth-hero-bar')
    await expect(hero.getByText(/MAX · \d+ XP/)).toBeVisible()
    await expect(page.getByText(/升至 Lv\./)).toHaveCount(0)
    await expect(page.getByRole('button', { name: /权益预览/ })).toHaveCount(0)
    await expect(page.getByText(/差 \d+ XP 升级/)).toHaveCount(0)
  })

  test('临门升级 CTA：剩余 ≤30 XP 时出现，文案与 Hero 剩余数一致，链接指向首个未完成任务', async ({
    page,
  }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    // Lv.1→Lv.2 门槛 60：种子 45，首访到访 +5 后剩余 10，落在 ≤30 的高亮区间。
    await seedProfile(page, { totalXp: 45 })
    await gotoGrowth(page)

    // 首访到访 +5 XP 是异步结算：先等 Hero 稳定在结算后 50 / 60 XP 再读剩余数；
    // 否则可能读到结算前的 45（剩余 15），而 CTA 随后会变成 10，造成竞态误败
    // （2026-11-30 最终确认轮实测复现：error-context 显示 50 / 60 XP 与
    // 「差 10 XP 升级 · 去读简报 →」，而用例在等「差 15 XP 升级」）。
    await expect(page.getByTestId('growth-hero-bar')).toContainText('50 / 60 XP')

    const hero = page.getByTestId('growth-hero-bar')
    const heroText = (await hero.innerText()).replace(/\s+/g, ' ')
    const remaining = Number(heroText.match(/还差 (\d+) XP 升至/)![1])
    expect(remaining).toBeGreaterThan(0)
    expect(remaining).toBeLessThanOrEqual(30)

    const cta = page.getByRole('link', { name: new RegExp(`差 ${remaining} XP 升级`) })
    await expect(cta).toBeVisible()
    // CTA 链接 = 首个未完成今日任务的直达链接（同一数据源，不写死目标）。
    const firstTodoHref = await page
      .getByTestId('daily-tasks-card')
      .locator('ul li a')
      .first()
      .getAttribute('href')
    expect(await cta.getAttribute('href')).toBe(firstTodoHref)
  })
})

test.describe('Case 4：切 Tab 折叠 Hero', () => {
  test('切「赛季进度」后 Hero 折叠为 56px 单行条，切回恢复', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    await gotoGrowth(page)

    await expect(page.getByTestId('growth-hero-bar')).toBeVisible()
    // 首点可能丢在未水合 Tab 上：轮询点按直到精简条出现
    await clickUntilVisible(
      page.getByRole('tab', { name: '赛季进度' }),
      page.getByTestId('growth-hero-compact'),
    )
    await expect(page.getByTestId('growth-hero-bar')).toHaveCount(0)
    const compact = page.getByTestId('growth-hero-compact')
    await expect(compact).toBeVisible()
    const compactBox = await compact.boundingBox()
    expect(compactBox, '精简条应渲染出盒模型').not.toBeNull()
    expect(compactBox!.height).toBeLessThanOrEqual(64)
    await expect(compact).toContainText(/Lv\.\d+/)
    await expect(compact).toContainText(/还差 \d+ XP/)
    await page.screenshot({ path: test.info().outputPath('case4-compact-season.png') })

    // 二级 Tab 为下划线式（选中态 border-b-2、无胶囊底色），与顶部胶囊一级导航拉开层级。
    const seasonTab = page.getByRole('tab', { name: '赛季进度' })
    const tabClass = (await seasonTab.getAttribute('class')) ?? ''
    expect(tabClass).toContain('border-b-2')
    expect(tabClass).not.toContain('bg-primary')

    await clickUntilVisible(
      page.getByRole('tab', { name: '今日与任务' }),
      page.getByTestId('growth-hero-bar'),
    )
    await expect(page.getByTestId('growth-hero-bar')).toBeVisible()
    await expect(page.getByTestId('growth-hero-compact')).toHaveCount(0)
  })

  test('切「成就徽章」同样折叠 Hero', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    await gotoGrowth(page)
    await clickUntilVisible(
      page.getByRole('tab', { name: '成就徽章' }),
      page.getByTestId('growth-hero-compact'),
    )
    await expect(page.getByTestId('growth-hero-bar')).toHaveCount(0)
    const compact = page.getByTestId('growth-hero-compact')
    await expect(compact).toBeVisible()
    const compactBox = await compact.boundingBox()
    expect(compactBox!.height).toBeLessThanOrEqual(64)
  })
})

test.describe('Case 6：16 周展开与每周任务联动徽标（E 线，ISSUES-2）', () => {
  test('16 周展开：默认 4 周 28 格，展开后 16 周 112 格且带月份锚点，可收回', async ({
    page,
  }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    await gotoGrowth(page)

    const heatmap = page.getByTestId('activity-heatmap-card')
    const cells = heatmap.locator('.grid.grid-cols-7').last().locator('> div')
    const toggle = heatmap.getByTestId('heatmap-weeks-toggle')

    // 默认 4 周：标题 + 28 格 + 1 个月份锚点位（11/1 是否在窗口内看日期，格数恒定）。
    await expect(heatmap).toContainText('近 4 周活跃日历')
    await expect(toggle).toContainText('近 16 周')
    await expect(cells).toHaveCount(28)

    await toggle.click()
    await expect(heatmap).toContainText('近 16 周活跃日历')
    await expect(toggle).toContainText('近 4 周')
    await expect(cells).toHaveCount(112)
    // 月份锚点：16 周窗口恒跨 ≥3 个月，每月 1 日格显「M/1」（如 9/1、10/1、11/1）。
    const slashCount = await heatmap
      .locator('.grid.grid-cols-7')
      .last()
      .evaluate((el) => [...el.children].filter((c) => (c.textContent ?? '').includes('/')).length)
    expect(slashCount).toBeGreaterThanOrEqual(2)
    await page.screenshot({ path: test.info().outputPath('case6-heatmap-16w-1280.png') })

    // 可收回 4 周。
    await toggle.click()
    await expect(heatmap).toContainText('近 4 周活跃日历')
    await expect(cells).toHaveCount(28)
  })

  test('每周任务联动徽标：未完成行有单主标签，已完成行隐藏', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    const todayKey = growthDayKey()
    // 与 Case 5 沉底用例同一种子：w2（跨界漫游 4/4）与 w3（有始有终 3/3）已达成；
    // w1/w4/w5 未达成。TASK_TRACKS：w1/w4/w5 → ['新手第7天']，w2 → ['新手第4天','新手第7天']。
    await seedProfile(page, {
      days: {
        [todayKey]: {
          counts: { favorite_add: 3 },
          categoriesVisited: ['cat-a', 'cat-b', 'cat-c', 'cat-d'],
        },
      },
    })
    await gotoGrowth(page)

    const weekly = page.getByTestId('weekly-tasks-card')
    const weeklyRows = weekly.locator('ul li')
    await expect(weeklyRows).toHaveCount(5)
    // 未完成的 w1/w4/w5 各 1 个主标签「同步 · 新手第7天」；已完成的 w2/w3 隐藏。
    const badge = weekly.locator('span[title^="完成此动作将同步推进"]')
    await expect(badge).toHaveCount(3)
    await expect(weekly.getByText('同步 · 新手第7天')).toHaveCount(3)
    await expect(weekly.getByText('同步 · 新手第4天')).toHaveCount(0)
    await expect(weekly.getByText('同步 · 新手第1天')).toHaveCount(0)
    // 每行最多 1 个主标签。
    for (let i = 0; i < 5; i += 1) {
      const rowBadges = await weeklyRows
        .nth(i)
        .locator('span[title^="完成此动作将同步推进"]')
        .count()
      expect(rowBadges).toBeLessThanOrEqual(1)
    }
    // tooltip 列出全部轨道（w1 单轨）。
    await expect(badge.first()).toHaveAttribute('title', '完成此动作将同步推进：新手第7天')
  })
})

test.describe('Case 5：双栏、沉底与移动端', () => {
  test('宽屏任务区双栏：weekly 在 daily 右侧 200px 开外 @desktop-only', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    await gotoGrowth(page)

    const dailyBox = await page.getByTestId('daily-tasks-card').boundingBox()
    const weeklyBox = await page.getByTestId('weekly-tasks-card').boundingBox()
    expect(dailyBox).not.toBeNull()
    expect(weeklyBox).not.toBeNull()
    expect(weeklyBox!.x).toBeGreaterThan(dailyBox!.x + 200)
    // 左右并排（weekly 顶边落在 daily 卡高度内），不是上下堆叠。
    expect(weeklyBox!.y).toBeLessThan(dailyBox!.y + dailyBox!.height)
    // 左 7 / 右 5（60/40 档）：左列宽占比约 7/12（容差 ±0.06）。
    const leftShare = dailyBox!.width / (dailyBox!.width + weeklyBox!.width)
    expect(leftShare).toBeGreaterThan(7 / 12 - 0.06)
    expect(leftShare).toBeLessThan(7 / 12 + 0.06)
  })

  test('已完成任务沉底：每日完成 1 项排在未完成之后；每周已达成沉底', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    const todayKey = growthDayKey()
    const slots = predictDailySlots(todayKey)
    // 只完成浅层槽（按当日实际槽位补判定输入），其余两槽留空。
    const dayCounts: Record<string, number> = {}
    let sitesOpened: string[] = []
    let pageVisits: string[] = []
    if (slots.shallow === 'sh-brief') dayCounts.brief_read = 1
    else if (slots.shallow === 'sh-sites') sitesOpened = ['site-a', 'site-b']
    else pageVisits = ['hot']
    await seedProfile(page, {
      days: {
        [todayKey]: {
          counts: { ...dayCounts, favorite_add: 3 },
          sitesOpened,
          pageVisits,
          // 本周任务：w2 跨界漫游（4 个分类）与 w3 有始有终（收藏 3 次）已达成；
          // w1/w4 需多日连胜（本周一仅 1 天在周内），w5 需单日 120 XP，均未达成。
          categoriesVisited: ['cat-a', 'cat-b', 'cat-c', 'cat-d'],
        },
      },
    })
    await gotoGrowth(page)

    const dailyRows = page.getByTestId('daily-tasks-card').locator('ul li')
    const dailyTexts = await dailyRows.allInnerTexts()
    expect(dailyTexts).toHaveLength(3)
    const doneDailyIdx = dailyTexts.findIndex((t) => t.includes('已完成'))
    const todoDailyIdx = dailyTexts
      .map((t, i) => (t.includes('已完成') ? -1 : i))
      .filter((i) => i >= 0)
    expect(doneDailyIdx).toBeGreaterThanOrEqual(0)
    for (const i of todoDailyIdx) expect(doneDailyIdx).toBeGreaterThan(i)
    // 已完成行置灰打勾（裁决 1 口径：任务行固定 +10 XP，不得出现 ×倍率实得）。
    expect(dailyTexts[doneDailyIdx]).toContain('+10 XP')
    expect(dailyTexts.join(' ')).not.toContain('+12 XP')

    const weeklyRows = page.getByTestId('weekly-tasks-card').locator('ul li')
    const weeklyTexts = await weeklyRows.allInnerTexts()
    expect(weeklyTexts).toHaveLength(5)
    const doneWeeklyIdx = weeklyTexts
      .map((t, i) => (t.includes('已达成') ? i : -1))
      .filter((i) => i >= 0)
    const todoWeeklyIdx = weeklyTexts
      .map((t, i) => (t.includes('已达成') ? -1 : i))
      .filter((i) => i >= 0)
    expect(doneWeeklyIdx.length).toBe(2)
    for (const d of doneWeeklyIdx) for (const t of todoWeeklyIdx) expect(d).toBeGreaterThan(t)
  })

  test('AI 找站 CTA 真机跳转：新手第 2 天直达链接跳到首页 AI 场景', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    // chainDay=2：createdAt 取上一个成长日中午，新手卡「今日破冰」即 d2。
    const todayKey = growthDayKey()
    const createdAt = new Date(`${addDaysKey(todayKey, -1)}T12:00:00`)
    await seedProfile(page, { createdAt: createdAt.toISOString() })
    await gotoGrowth(page)

    await expect(page.getByTestId('onboarding-week-card')).toContainText('新手一周 · 第 2 天')
    const aiLink = page
      .getByTestId('onboarding-week-card')
      .getByRole('link', { name: '去用 AI 找站' })
    await expect(aiLink).toHaveAttribute('href', AI_FIND_URL)
    await aiLink.click()
    await page.waitForURL(
      (url) => url.pathname === '/' && url.searchParams.get('scene') === 'make-ppt',
      { timeout: 60_000 },
    )
    expect(page.url()).toContain('from=growth_task')
    expect(page.url()).toContain('focus=search')
    expect(page.url()).toContain('hint=ai')
    await page.screenshot({ path: test.info().outputPath('case5-ai-cta-landing.png') })
  })

  test('移动端 390×844：单栏堆叠，热力图默认折叠，点击展开出现收起', async ({ page }) => {
    test.skip(
      test.info().project.name !== 'mobile-narrow',
      '仅 mobile-narrow（390×844）跑本用例',
    )
    test.setTimeout(180_000)
    await gotoGrowth(page)

    const dailyBox = await page.getByTestId('daily-tasks-card').boundingBox()
    const weeklyBox = await page.getByTestId('weekly-tasks-card').boundingBox()
    expect(dailyBox).not.toBeNull()
    expect(weeklyBox).not.toBeNull()
    expect(Math.abs(weeklyBox!.x - dailyBox!.x)).toBeLessThan(12)
    expect(weeklyBox!.y).toBeGreaterThan(dailyBox!.y)
    // 无横向溢出。
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      inner: window.innerWidth,
    }))
    expect(overflow.doc).toBeLessThanOrEqual(overflow.inner + 1)
    expect(overflow.body).toBeLessThanOrEqual(overflow.inner + 1)

    const heatmap = page.getByTestId('activity-heatmap-card')
    await expect(heatmap.getByRole('button', { name: '展开' })).toBeVisible()
    await expect(heatmap.locator('.grid.grid-cols-7').last()).toBeHidden()
    await heatmap.getByRole('button', { name: '展开' }).click()
    await expect(heatmap.getByRole('button', { name: '收起' })).toBeVisible()
    await expect(heatmap.locator('.grid.grid-cols-7').last()).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('case5-mobile-390.png') })
  })
})
