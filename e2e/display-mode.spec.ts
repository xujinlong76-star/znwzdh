import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { acquireNavWriteLock, openToolbarMore, revalidateWebCache } from './helpers'

/**
 * 展示视图分层 · E2E 契约（规格 6，研究报告 §7）。
 *
 * 六组用例：① 迁移 ② Popover 预览 ③ 字段退让 ④ 窄容器/抽屉 ⑤ 锚点
 * ⑥ 其余契约（密度/质感/键盘/Cookie/终端前缀/恢复默认）。
 * 与报告不一致处以报告为准，偏差见各用例注释。
 *
 * ── I6：首页数据的 mock 方案（三选一，已定，见下） ──
 * 首页是 ISR（`revalidate = 60`，`app/page.tsx`），导航数据由服务端
 * `hubGet` 直读中枢、随 SSR 下发；浏览器首屏不另发导航请求。
 * 因此规格 6 建议的 page.route 拦截 /api/sites 拦不到首页数据
 * （报告 §7.3 已证伪：`api/sites` 只在管理页与 /preferences 出现）。
 * 三个候选的取舍：
 *  (a) global-setup 的独立 E2E 库——库是整轮共享的，在 global-setup 里
 *      播种会污染同一轮的全部 spec，否决；
 *  (b) PUT /api/storage 直写（`e2e/first-visit-module-toggle.spec.ts`
 *      的注释先例）——中枢直写 + 轮询收敛，写→断言→还原全在本文件内，
 *      不污染其它 spec，**采用**；
 *  (c) page.route 拦截 /api/navigation（`e2e/admin-sitelist.spec.ts:59`
 *      的先例）——只对 /admin/sitelist 页有效，首页浏览器根本不请求它，
 *      否决。
 * 60 条 mock = 10 分类 × 6 站点（`buildSeedNavigation`），种子前读原值、
 * afterAll 写回（原值缺失时写回仓库基线文件内容，同值等价），写后与还原
 * 后都轮询收敛（Data Cache 在 E2E 下已关、`NAVHUB_STORAGE_REVALIDATE_S=0`，
 * 余下收敛窗口主要是 ISR 60s + RSC 缓存，预算 150s，同 first-visit 口径）。
 *
 * ── 迁移组双路径（报告 §7.2 第 1 条） ──
 * (a) 测试便利路径：向 `navhub:display-mode:v2` 注入旧形 payload
 *     `{version: 2, global: {style, density?, showDesc?, ...}}`，走
 *     `hydrateDisplayMode` 路径 A（`migrateDisplayConfig(existing.global)`）。
 *     断言只认 V2 解析出的视图（网格 data-*）——注意：路径 A 不回写旧
 *     风格渲染（`use-display-mode.ts` 的水合不调 `setCardDisplayMode`），
 *     仅注 V2 键时网格属性与渲染卡片会分叉（V2 说 list、卡片仍按 DIY
 *     默认 standard 渲染）。这是 Phase B 水合缺口（已报，不在本阶段改
 *     Phase B 模块）；便利路径不断言卡片形态，只断言迁移出的 V2 视图。
 * (b) 真实路径：直接种三处旧键 + Cookie（DIY v3、用户偏好、feature
 *     mask、nav_view_mode），走路径 B 汇聚迁移；两层读同一批旧源，
 *     网格属性与渲染卡片一致，断言两者。
 * 三套键全认（真实 kebab id、规格蛇形英文键、中文显示名，见 migrate.ts
 * 的 STYLE_KEY_TO_ID；大小写/空白先 trim 再 lower 归一）。
 *
 * ── 项目/指针口径（报告 §7.3） ──
 * 悬停用例限定非触屏（本文件用 `test.use({ hasTouch: false })` 显式限定；
 * 触屏 project 的 grep 也会把它们排除在外）。
 * 移动端真触屏用例在 `@touch` describe 里，只跑在新增的 `mobile-touch`
 * project（`playwright.config.ts`：390×844 + `isMobile: true` +
 * `hasTouch: true`；其它三个 project 以 `grepInvert: /@touch/` 排除）。
 * reducedMotion 只在锚点组用例级启用（`test.use({ reducedMotion: 'reduce' })`），
 * 配置层不自动给。
 * `page.clock` 只在预览组用，且在水合与弹窗展开后才 `install()`。
 */

test.setTimeout(180_000)

const NAVIGATION_PATH = 'src/navsphere/content/navigation.json'
const DISPLAY_V2_KEY = 'navhub:display-mode:v2'
const DIY_V3_KEY = 'navhub_home_diy_config_v3'
const USER_SETTINGS_KEY = 'navhub_user_settings'
const LEGACY_DENSITY_KEY = 'navhub_content_density'
const FEATURE_MASK_KEY = 'navhub_feature_mask_v1'
const VIEW_MODE_COOKIE = 'nav_view_mode'

/** 缓存收敛窗口：ISR 60s + RSC 缓存，留余量（同 first-visit 口径）。 */
const CONVERGE_MS = 150_000
const POLL_STEP_MS = 5_000

function apiBase(): string {
  return `http://localhost:${Number(process.env.NAVHUB_API_PORT || 8787)}`
}

/** 60 条 mock：10 分类 × 6 站点，全部带简介 + 2 标签（字段计数可定）。 */
function buildSeedNavigation(): Record<string, unknown> {
  const navigationItems = Array.from({ length: 10 }, (_, ci) => {
    const cat = String(ci + 1).padStart(2, '0')
    return {
      id: `e2e-display-cat-${cat}`,
      title: `E2E 展示 ${cat}`,
      icon: 'Code',
      description: '',
      enabled: true,
      items: Array.from({ length: 6 }, (_, si) => {
        const site = String(si + 1).padStart(2, '0')
        const id = `e2e-display-site-${cat}-${site}`
        return {
          id,
          hubId: id,
          title: `E2E 站点 ${cat}-${site}`,
          href: `https://e2e-display-${cat}-${site}.example.com`,
          description: `E2E 展示站点 ${cat}-${site} 的简介文本`,
          enabled: true,
          tags: ['e2e', '展示'],
        }
      }),
      subCategories: [],
    }
  })
  return { navigationItems }
}

const SEED_MARKER = 'E2E 站点 01-01'

async function readNavigationJson(
  req: APIRequestContext,
): Promise<{ present: boolean; content: unknown }> {
  const res = await req.get(`${apiBase()}/api/storage?path=${encodeURIComponent(NAVIGATION_PATH)}`)
  if (res.status() !== 200) return { present: false, content: null }
  const body = (await res.json()) as { content?: unknown } | Record<string, unknown>
  const raw = (body as { content?: unknown }).content ?? null
  if (raw === null || raw === undefined) return { present: false, content: null }
  return {
    present: true,
    content: typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw,
  }
}

/** PUT 中枢 /api/storage（写路径口径见 videos-smoke.spec.ts:73）。
 * opts.confirmShrink：种子是 60 条对基线 392 条的整包替换，库里已有
 * 基线数据时缩水守卫（navigation_shrink_requires_confirmation）会
 * 409；种子写入带确认旗标 + 真实条数重试是守卫自身的重试协议
 * （navsphere.ts:149-161），只用于隔离的 E2E 库。 */
async function putNavigationJson(
  req: APIRequestContext,
  content: unknown,
  opts?: { confirmShrink?: boolean; expectedCount?: number },
): Promise<void> {
  const res = await req.put(`${apiBase()}/api/storage`, {
    data: {
      path: NAVIGATION_PATH,
      content: JSON.stringify(content),
      ...(opts?.confirmShrink
        ? { confirmLargeDeletion: true, expectedCount: opts.expectedCount }
        : {}),
    },
  })
  expect(res.status(), `导航数据写入失败: ${await res.text()}`).toBe(200)
  // 中枢直写不经 Web 写路径失效：按生产口径写后主动再验证
  // （见 helpers.revalidateWebCache），否则收敛靠 60s 窗口顶穿预算。
  await revalidateWebCache(req)
}

function countSeedSites(seed: Record<string, unknown>): number {
  const items = seed.navigationItems as Array<{ items?: unknown[] }> | undefined
  if (!Array.isArray(items)) return 0
  return items.reduce((n, c) => n + (Array.isArray(c.items) ? c.items.length : 0), 0)
}

/**
 * 跨缓存窗口轮询：每次重新 goto（SSR 结果受 ISR 与 RSC 缓存影响，重导航
 * 最贴近真实用户「刷新就看新值」的路径；同 first-visit-module-toggle 套路）。
 */
async function waitForHomeMarker(
  page: Page,
  text: string,
  shouldExist: boolean,
  timeoutMs: number = CONVERGE_MS,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 30_000 })
      const count = await page.getByText(text, { exact: false }).count()
      const grids = await page.locator('.nav-site-grid').count()
      if (shouldExist ? count > 0 : count === 0 && grids > 0) return true
    } catch {
      // 冷编译/导航超时都只算一次未命中，继续轮询。
    }
    await page.waitForTimeout(POLL_STEP_MS)
  }
  return false
}

/** 等首页水合、首批网格与卡片渲染就绪。
 * reload/水合瞬间可能短暂出现两个 trigger（SSR 占位 + 客户端真按钮），
 * 严格模式会直接报 strict mode violation——先等可见的只剩一个再继续
 * （2026-11-30 :923 reload 后复现过一次；稳态始终是 1 个）。 */
async function waitForHomeReady(page: Page) {
  await expect(page.getByRole('button', { name: '更多', exact: true })).toBeVisible({
    timeout: 60_000,
  })
  await expect(page.locator('.nav-site-grid').first()).toBeVisible({ timeout: 60_000 })
  await expect(page.locator('[data-site-id]').first()).toBeVisible({ timeout: 60_000 })
}

const firstGrid = (page: Page) => page.locator('.nav-site-grid').first()

async function gridAttrs(page: Page) {
  const grid = firstGrid(page)
  return {
    layout: await grid.getAttribute('data-layout'),
    surface: await grid.getAttribute('data-surface'),
    density: await grid.getAttribute('data-density'),
  }
}

async function expectGrid(
  page: Page,
  expected: { layout?: string; surface?: string; density?: string },
) {
  await expect
    .poll(async () => gridAttrs(page), { timeout: 30_000 })
    .toMatchObject(expected)
}

/** 首个网格内某类字段节点的 DOM 个数（count() 不受 display:none 影响，见 display-mode.css 注释）。 */
async function fieldCount(page: Page, selector: '.nav-site-desc' | '.nav-site-tags') {
  return firstGrid(page).locator(selector).count()
}

/** 首个网格内某类字段节点的可见个数（display:none 的不计入）。 */
async function visibleFieldCount(page: Page, selector: '.nav-site-desc' | '.nav-site-tags') {
  return firstGrid(page).locator(`${selector}:visible`).count()
}

async function openPanel(page: Page) {
  const panel = page.getByTestId('display-panel')
  if (await panel.isVisible().catch(() => false)) return
  // 触发器是懒加载占位（navigation-toolbar.tsx:164-179）：首击
  // site-display-mode-trigger（占位按钮与真按钮同 testid）才挂载真切换器
  // 并以 defaultOpen 打开面板；display-trigger 只在真切换器内，首屏不
  // 存在，直接点它永远超时——此前 13 个桌面用例全卡在这里（与 y 崩溃无关）。
  // 首点还可能丢在未水合的占位按钮上（点击无响应），或切换器 chunk 仍在冷
  // 编译（2026-11-30 电脑实测：首点丢、第二点也丢都出现过）——轮询点按
  // 直到面板出现（占位点的 requested 守卫使重复点按无害；每次点按前都先
  // 看面板是否已出现，避免把刚打开的面板又点关；30s 兜底后仍按原口径断言）。
  const trigger = page.locator('[data-testid="site-display-mode-trigger"]:visible').first()
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await panel.isVisible().catch(() => false)) return
    await openToolbarMore(page).catch(() => {})
    // 真切换器挂载后触发器是 toggle：面板开着时再点会把它点关。
    // chunk 冷加载时面板 2s 内未现、盲目重击会在面板刚打开后把它关掉，
    // 轮询陷入开/关奇偶竞态（2026-12-13 CI scroll-anchor 实证：菜单开着、
    // 真触发器在场、面板恒关）。只在 aria-expanded 非 true 时点，并给
    // 面板 5s 落位预算。
    const expanded = await trigger.getAttribute('aria-expanded').catch(() => null)
    if (expanded !== 'true') {
      await trigger.click({ timeout: 5_000 }).catch(() => {})
    }
    try {
      await expect(panel).toBeVisible({ timeout: 5_000 })
      return
    } catch {
      // 未出现：首点丢了或切换器仍在加载；继续轮询。
    }
  }
  await expect(panel).toBeVisible({ timeout: 15_000 })
}

/** 点骨架选项：确认后关闭面板，网格 layout 跟着变。
 * 点按带重试（2026-11-30 全量轮：锚点用例在滚到 900px 后点 layout-opt
 * 时遇到按钮 10s 内一直 not stable + detached——面板刚开时的 Floating
 * UI 重定位/开场动画会让按钮短暂抖动，极少数情况下点按会撞上内容重挂；
 * 点按失败就先确认面板还开着（关了就重开）再点，最多 3 次。 */
async function selectLayout(page: Page, layout: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const panel = page.getByTestId('display-panel')
    if (!(await panel.isVisible().catch(() => false))) await openPanel(page)
    try {
      await page.getByTestId(`layout-opt-${layout}`).click({ timeout: 10_000 })
      break
    } catch (e) {
      if (attempt === 2) throw e
    }
  }
  await expect(page.getByTestId('display-panel')).toBeHidden({ timeout: 10_000 })
  await expectGrid(page, { layout })
}

/** 点质感选项：确认后面板保持打开，网格 surface 跟着变（点按重试同上）。 */
async function selectSurface(page: Page, surface: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const panel = page.getByTestId('display-panel')
    if (!(await panel.isVisible().catch(() => false))) await openPanel(page)
    try {
      await page.getByTestId(`surface-opt-${surface}`).click({ timeout: 10_000 })
      break
    } catch (e) {
      if (attempt === 2) throw e
    }
  }
  await expect(page.getByTestId('display-panel')).toBeVisible({ timeout: 15_000 })
  await expectGrid(page, { surface })
}

/** 点间距 pill（面板内「快捷切换排版间距」组）：提交后不关闭面板。 */
async function selectDensity(page: Page, label: '紧凑' | '标准' | '宽松') {
  await page
    .getByRole('group', { name: '快捷切换排版间距' })
    .getByRole('button', { name: label, exact: true })
    .click()
}

/**
 * 启动前向 localStorage 注存储 + 向浏览器注 Cookie，再进首页。
 * localStorage 经 addInitScript 在应用脚本执行前写入（水合读到的就是种子值）；
 * Cookie 走 context.addCookies（domain 取 baseURL 主机，本地默认 localhost）。
 */
async function openWithStorage(
  page: Page,
  seed: {
    localStorage?: Record<string, string>
    cookies?: Array<{ name: string; value: string }>
    /**
     * 先删的键。真实路径（旧键汇聚迁移）必须带上 DISPLAY_V2_KEY：
     * 裸 goto 一次就会让水合走路径 B 持久化一份默认 V2（card × minimal /
     * standard，persist=true），之后再种旧键只会走路径 A（已有 V2 就采
     * 用、不读旧键），旧键汇聚永远测不到——2026-11-30 电脑实测：
     * 不清 V2 时网格恒为 card/standard（`<html>` 密度却是 dense，偏好
     * 本身读到了）；清掉后水合走路径 B，网格正确出 list/minimal/compact。
     * V2 注入用例不用清（它们直接覆盖 V2 键本身）。
     */
    clearKeys?: string[]
  },
) {
  if (seed.clearKeys?.length || seed.localStorage) {
    await page.addInitScript(
      (args: { clearKeys: string[]; entries: Record<string, string> }) => {
        for (const key of args.clearKeys) window.localStorage.removeItem(key)
        for (const [key, value] of Object.entries(args.entries)) {
          window.localStorage.setItem(key, value)
        }
      },
      { clearKeys: seed.clearKeys ?? [], entries: seed.localStorage ?? {} },
    )
  }
  if (seed.cookies) {
    // 主机取实际页面 origin：prod E2E 的 baseURL 是 127.0.0.1，而
    // PLAYWRIGHT_TEST_BASE_URL 在 worker 里未必有值，误用 localhost 会让
    // Cookie 落到错误主机、页面读不到（2026-12-09 门槛①复现）。
    const pageHost = (() => {
      try {
        return new URL(page.url()).hostname
      } catch {
        return ''
      }
    })()
    const host =
      pageHost ||
      new URL(
        process.env.PLAYWRIGHT_BASE_URL || process.env.PLAYWRIGHT_TEST_BASE_URL || 'http://localhost:3000',
      ).hostname
    await page.context().addCookies(
      seed.cookies.map((c) => ({ ...c, domain: host, path: '/' })),
    )
  }
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await waitForHomeReady(page)
}

/**
 * `parseGridTemplateColumnCount` 的测试侧复刻（源头
 * `apps/web-overlay/src/lib/grid-column-observer.ts`，同一算法）：
 * 优先识别 `repeat(N, …)`；否则按括号层级统计顶层轨道数。
 * 视口外卡片挂 `content-visibility: auto` 时 Chromium 返回未展开的模板串
 * （如 `repeat(5, minmax(0px, 1fr))`），直接 `split(' ')` 会把 3 个空格
 * 分词误判为 3 列——测试侧同样不用 split。
 */
function parseGridTemplateColumnCount(template: string | null | undefined): number {
  const raw = (template || '').trim()
  if (!raw || raw === 'none') return 0
  const repeatMatch = /^repeat\(\s*(\d+)\s*,/i.exec(raw)
  if (repeatMatch) {
    const n = Number(repeatMatch[1])
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  let depth = 0
  let count = 0
  let inToken = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (ch === '(') {
      depth++
      if (!inToken) {
        inToken = true
        count++
      }
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1)
    } else if (/\s/.test(ch)) {
      if (depth === 0) inToken = false
    } else if (!inToken) {
      inToken = true
      count++
    }
  }
  return count
}

/** 首个网格的列数：观察者写回的 data-grid-cols 与实测模板解析的交叉核对。
 * scrollIntoView 默认 true（视口外模板未展开时滚进来再读）；锚点用例传
 * false——滚屏会移动页面、破坏锚点位置，那时只靠 repeat(N, …) 解析器。 */
async function gridColumnCounts(page: Page, scrollIntoView = true) {
  // 先把网格滚进视口：content-visibility: auto 下视口外模板未展开，
  // 滚进来后 getComputedStyle 才返回像素序列。
  if (scrollIntoView) await firstGrid(page).scrollIntoViewIfNeeded()
  await expect
    .poll(async () => firstGrid(page).getAttribute('data-grid-cols'), { timeout: 30_000 })
    .not.toBeNull()
  const reportedAttr = await firstGrid(page).getAttribute('data-grid-cols')
  const template = await page.evaluate(() => {
    const grid = document.querySelector('.nav-site-grid')
    return grid ? getComputedStyle(grid).gridTemplateColumns : null
  })
  return {
    reported: reportedAttr === null ? 0 : Number(reportedAttr),
    parsed: parseGridTemplateColumnCount(template),
  }
}

/* 种子导航：整文件共享（beforeAll 写、afterAll 还原），各用例另有自己的
   localStorage/Cookie 种子（互不干扰：服务端种子只定站点数据，浏览器种子只定视图偏好）。 */
let originalNavigation: { present: boolean; content: unknown } | null = null
let releaseNavWriteLock: (() => void) | null = null

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  // 本文件整包改写导航数据，是导航写者：与 settings/degrade 的分片播种
  // 共用写锁串行化，否则 fullyParallel 下对方的分片索引会让首页走分片读、
  // 本文件的整包种子恒不可见（round9 CI：收敛窗口 150s 未生效实证）
  releaseNavWriteLock = await acquireNavWriteLock()
  originalNavigation = await readNavigationJson(request)
  const seed = buildSeedNavigation()
  await putNavigationJson(request, seed, {
    confirmShrink: true,
    expectedCount: countSeedSites(seed),
  })
  // 本文件内第一个 page 由各用例自建；这里用 request 侧的轮询哨兵页收敛。
  // （收敛断言本身在首个用例的 waitForHomeReady 之后再做一次：若种子未
  // 可见，用例会因 SEED_MARKER 不可见而失败，而不是静默测基线数据。）
})

test.afterAll(async ({ request }) => {
  test.setTimeout(240_000)
  try {
    if (originalNavigation?.present) {
      await putNavigationJson(request, originalNavigation.content)
    } else {
      // 中枢原本没有导航数据（全新 E2E 库走基线兜底）：写回仓库基线文件内容，
      // 与「缺失→基线」同值等价，避免库里残留种子影响后续轮次。
      const { readFileSync } = await import('node:fs')
      const { resolve } = await import('node:path')
      const baseline = JSON.parse(
        readFileSync(resolve(process.cwd(), 'apps/web-overlay/src/navsphere/content/navigation.json'), 'utf-8'),
      ) as unknown
      await putNavigationJson(request, baseline)
    }
  } finally {
    // 恢复导航抛错也必须释放写锁：心跳会持续刷新，漏放将堵死其余导航读写者至超时
    releaseNavWriteLock?.()
    releaseNavWriteLock = null
  }
})

test.describe('display-mode: migration (V2 hydration)', () => {
  test.beforeEach(async ({ page }) => {
    // 种子收敛哨兵：每个用例先确认首页确实在跑种子导航（60 条 mock），
    // 而不是 ISR 窗口内的旧基线数据。
    const converged = await waitForHomeMarker(page, SEED_MARKER, true, CONVERGE_MS)
    expect(converged, '种子导航在收敛窗口内未生效（仍是旧基线数据）').toBe(true)
    await waitForHomeReady(page)
  })

  test('V2 键注入蛇形旧形 compact_bar → list × minimal / compact', async ({ page }) => {
    // 便利路径：V2 键内直接放旧形对象（路径 A）。只断言 V2 解析出的视图，
    // 不断言卡片形态（见文件头：路径 A 不回写旧风格渲染）。
    await openWithStorage(page, {
      localStorage: {
        [DISPLAY_V2_KEY]: JSON.stringify({
          version: 2,
          global: { style: 'compact_bar', density: 'standard', showDesc: true, showTags: true },
        }),
      },
    })
    await expectGrid(page, { layout: 'list', surface: 'minimal', density: 'compact' })
  })

  test('V2 键注入中文名「极客清单」→ list × minimal / standard', async ({ page }) => {
    await openWithStorage(page, {
      localStorage: {
        [DISPLAY_V2_KEY]: JSON.stringify({
          version: 2,
          global: { style: '极客清单' },
        }),
      },
    })
    await expectGrid(page, { layout: 'list', surface: 'minimal', density: 'standard' })
  })

  test('V2 键注入中文名「紧凑条形」+ density normal → 仍为 compact（特殊保护）', async ({
    page,
  }) => {
    await openWithStorage(page, {
      localStorage: {
        [DISPLAY_V2_KEY]: JSON.stringify({
          version: 2,
          global: { style: '紧凑条形', density: 'normal' },
        }),
      },
    })
    await expectGrid(page, { layout: 'list', surface: 'minimal', density: 'compact' })
  })

  test('V2 键注入 kebab id standard + 显式 relaxed → card × minimal / relaxed', async ({
    page,
  }) => {
    await openWithStorage(page, {
      localStorage: {
        [DISPLAY_V2_KEY]: JSON.stringify({
          version: 2,
          global: { style: 'standard', density: 'relaxed' },
        }),
      },
    })
    await expectGrid(page, { layout: 'card', surface: 'minimal', density: 'relaxed' })
  })

  test('真实路径：三处旧键 + Cookie 汇聚迁移（list + 密度 compact + 简介关）', async ({
    page,
  }) => {
    await openWithStorage(page, {
      // 先清 V2：否则 beforeEach 的裸 goto 已落盘默认 V2，旧键被路径 A 忽略。
      clearKeys: [DISPLAY_V2_KEY],
      localStorage: {
        // DIY v3：validator 要求 viewMode 或 version 元数据，缺一不可。
        [DIY_V3_KEY]: JSON.stringify({
          version: 3,
          viewMode: 'hybrid',
          cardDisplayMode: 'list',
          updatedAt: 1,
        }),
        [USER_SETTINGS_KEY]: JSON.stringify({ cardDensity: 'compact' }),
        [FEATURE_MASK_KEY]: JSON.stringify({
          cardElements: {
            showDescription: false,
            showTags: true,
            showQuickLookBadge: true,
            showPinnedBadge: true,
            showHealth: true,
          },
        }),
      },
      cookies: [{ name: VIEW_MODE_COOKIE, value: 'list' }],
    })
    // 网格属性（V2）与渲染卡片（旧风格，两层读同一批旧源）须一致。
    // 窄视口例外：V2 网格仍是 list，但卡片走有意的移动端降级
    // （resolveEffectiveViewMode：<640px 时 list → standard，不改保存的偏好；
    // 见 card-display-modes.ts 与窄容器用例注释），故 data-card-mode
    // 与卡片 variant 在窄视口为 standard，宽视口为 list。
    await expectGrid(page, { layout: 'list', surface: 'minimal', density: 'compact' })
    const expectedMode = (page.viewportSize()?.width ?? 1440) < 640 ? 'standard' : 'list'
    await expect(page.locator('#main-content')).toHaveAttribute('data-card-mode', expectedMode)
    await expect(
      page.locator(`[data-navhub-site-id][data-card-variant="${expectedMode}"]`).first(),
    ).toBeVisible()
    // 字段偏好从 mask 迁入 V2：简介关 → 首网格无简介节点；标签仍在。
    expect(await fieldCount(page, '.nav-site-desc')).toBe(0)
    expect(await fieldCount(page, '.nav-site-tags')).toBeGreaterThan(0)
    // 面板开关只认偏好值：简介开关显示为关（不是置灰）。
    await openPanel(page)
    await expect(page.getByTestId('field-toggle-desc')).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByTestId('field-toggle-desc')).toBeEnabled()
  })

  test('真实路径：Cookie 优先于 DIY v3（Cookie list vs DIY standard）', async ({ page }) => {
    await openWithStorage(page, {
      // 先清 V2：否则 beforeEach 的裸 goto 已落盘默认 V2，旧键被路径 A 忽略。
      clearKeys: [DISPLAY_V2_KEY],
      localStorage: {
        [DIY_V3_KEY]: JSON.stringify({
          version: 3,
          viewMode: 'hybrid',
          cardDisplayMode: 'standard',
          updatedAt: 1,
        }),
      },
      cookies: [{ name: VIEW_MODE_COOKIE, value: 'list' }],
    })
    // Cookie 是 SSR 权威：V2 迁移与旧风格水合（hydrateHomeDiy 的
    // authoritativeMode）都以 Cookie 为准，两层一致为 list。
    // 窄视口例外同上：V2 网格仍是 list，卡片 data-card-mode 按
    // resolveEffectiveViewMode 降级为 standard（偏好本身仍是 list）。
    await expectGrid(page, { layout: 'list', surface: 'minimal', density: 'standard' })
    const expectedMode = (page.viewportSize()?.width ?? 1440) < 640 ? 'standard' : 'list'
    await expect(page.locator('#main-content')).toHaveAttribute('data-card-mode', expectedMode)
  })

  test('真实路径：legacy 密度键 navhub_content_density=spacious → relaxed', async ({
    page,
  }) => {
    // 只种 legacy 键（不种 navhub_user_settings）：readUserPreferences 在
    // 从未保存过偏好（updatedAt===0）时把旧键当作初值读入。
    await openWithStorage(page, {
      // 先清 V2：否则 beforeEach 的裸 goto 已落盘默认 V2，旧键被路径 A 忽略。
      clearKeys: [DISPLAY_V2_KEY],
      localStorage: {
        [DIY_V3_KEY]: JSON.stringify({
          version: 3,
          viewMode: 'hybrid',
          cardDisplayMode: 'standard',
          updatedAt: 1,
        }),
        [LEGACY_DENSITY_KEY]: 'spacious',
      },
    })
    await expectGrid(page, { layout: 'card', surface: 'minimal', density: 'relaxed' })
  })
})

test.describe('display-mode: popover preview (hover clock)', () => {
  // 悬停用例限定非触屏 project（hasTouch: false）。
  test.use({ hasTouch: false })

  test.beforeEach(async ({ page }) => {
    // 悬停只在桌面 Popover 上测：<768px 走 Sheet，无 hover 预览、无「预览：…」标题。
    test.skip(
      (page.viewportSize()?.width ?? 1440) < 768,
      'hover 预览只在桌面 Popover 上测（<768px 走 Sheet）',
    )
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const converged = await waitForHomeMarker(page, SEED_MARKER, true, CONVERGE_MS)
    expect(converged, '种子导航在收敛窗口内未生效').toBe(true)
    await waitForHomeReady(page)
    await expectGrid(page, { layout: 'card', surface: 'minimal', density: 'standard' })
  })

  test('hover 120ms 进入预览、离开 80ms 回退、预览不落盘', async ({ page }) => {
    await openPanel(page)
    const launchpadOpt = page.getByTestId('layout-opt-launchpad')
    await expect(launchpadOpt).toBeVisible()

    // page.clock 在水合与弹窗展开后才安装（此前安装会冻住水合定时器）。
    await page.clock.install()
    await launchpadOpt.hover()
    // 预览已武装（面板标题立即显示），但网格尚未切换：120ms 定时器未到。
    await expect(page.getByText('预览：启动台')).toBeVisible()
    expect((await gridAttrs(page)).layout).toBe('card')
    await page.clock.runFor(150)
    await expectGrid(page, { layout: 'launchpad' })

    // 离开面板：80ms 缓冲回退，不是立即清除。
    // fake 时钟口径（2026-11-30 电脑实测）：runFor 的标称推进之外，
    // evaluate/鼠标往返的真实耗时也会推进 fake 时钟——80ms 定时器在标称
    // +50~60ms 即触发（PROBE-CLOCK 两轮复现），因此不在 +50ms 处断言
    // “仍在预览”；只断言离开瞬间未立即清除（仍是 launchpad）与缓冲走完
    // 后回退（runFor(150) 后为 card）。
    await page.mouse.move(5, 5)
    expect((await gridAttrs(page)).layout).toBe('launchpad')
    await page.clock.runFor(150)
    await expectGrid(page, { layout: 'card' })

    // 预览永不落盘：V2 键仍是提交态 card，Cookie 仍是 standard。
    const stored = await page.evaluate(() => {
      const raw = window.localStorage.getItem('navhub:display-mode:v2')
      return raw ? (JSON.parse(raw) as { global?: { layout?: string } }) : null
    })
    expect(stored?.global?.layout).toBe('card')
    expect(await page.evaluate(() => document.cookie)).toContain('nav_view_mode=standard')
  })

  test('Esc 立即回退预览并关闭面板', async ({ page }) => {
    await openPanel(page)
    const launchpadOpt = page.getByTestId('layout-opt-launchpad')
    await page.clock.install()
    await launchpadOpt.hover()
    await page.clock.runFor(150)
    await expectGrid(page, { layout: 'launchpad' })

    await page.keyboard.press('Escape')
    await expect(page.getByTestId('display-panel')).toBeHidden({ timeout: 10_000 })
    // Esc 是同步清除，不用再等时钟。
    await expectGrid(page, { layout: 'card' })
  })
})

test.describe('display-mode: field retreat (launchpad / directory)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const converged = await waitForHomeMarker(page, SEED_MARKER, true, CONVERGE_MS)
    expect(converged, '种子导航在收敛窗口内未生效').toBe(true)
    await waitForHomeReady(page)
    await expectGrid(page, { layout: 'card', surface: 'minimal', density: 'standard' })
    // 基线计数须在列数观察者写回后取：首绘时 gridCols 仍为 0，
    // previewLimit 回落到 cardsPerGroup（全 6 项）；观察者写回后才按
    // 列数×行数折叠（窄视口 1 列 × 2 行 = 2 项）。若抢在写回前取
    // descBefore/tagsBefore（6），切回后读到的却是折叠态（2），
    // round-trip 断言会误报为“偏好丢失”。等 data-grid-cols 写回再测，
    // 基线与切回后同为折叠态，断言只验“偏好无损”本身（探针实测：
    // 写回前 6 项 / 写回后 2 项，见 verify-logs/display-layered-1130/probe-narrow.json）。
    await expect
      .poll(async () => firstGrid(page).getAttribute('data-grid-cols'), { timeout: 30_000 })
      .not.toBeNull()
  })

  test('切 launchpad 后简介与标签为 0、开关置灰；切回 card 后恢复（偏好无损）', async ({
    page,
  }) => {
    const descBefore = await fieldCount(page, '.nav-site-desc')
    const tagsBefore = await fieldCount(page, '.nav-site-tags')
    expect(descBefore, 'card 下首网格应有简介节点').toBeGreaterThan(0)
    expect(tagsBefore, 'card 下首网格应有标签节点').toBeGreaterThan(0)

    await openPanel(page)
    await selectLayout(page, 'launchpad')
    // 字段节点随卡片形态重渲染异步退场（grid data-layout 先翻、卡片
    // 后跟，冷编译/并行负载下实测抢读到旧 6 个）：轮询到退场完成，
    // 断言口径不变（简介与标签 DOM 节点为 0）。
    await expect.poll(() => fieldCount(page, '.nav-site-desc'), { timeout: 15_000 }).toBe(0)
    await expect.poll(() => fieldCount(page, '.nav-site-tags'), { timeout: 15_000 }).toBe(0)

    // 骨架能力缺失导致置灰（与用户是否关掉字段无关——关掉≠置灰）；
    // 健康在所有骨架上都有渲染形态，永不因骨架置灰。
    await openPanel(page)
    await expect(page.getByTestId('field-toggle-desc')).toBeDisabled()
    await expect(page.getByTestId('field-toggle-tags')).toBeDisabled()
    await expect(page.getByTestId('field-toggle-health')).toBeEnabled()
    // 开关只认偏好值：切到 launchpad 时简介开关仍显示为开。
    await expect(page.getByTestId('field-toggle-desc')).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('display-panel')).toBeHidden({ timeout: 10_000 })

    await openPanel(page)
    await selectLayout(page, 'card')
    await expect
      .poll(() => fieldCount(page, '.nav-site-desc'), { timeout: 15_000 })
      .toBe(descBefore)
    await expect
      .poll(() => fieldCount(page, '.nav-site-tags'), { timeout: 15_000 })
      .toBe(tagsBefore)
    await openPanel(page)
    await expect(page.getByTestId('field-toggle-desc')).toBeEnabled()
    await expect(page.getByTestId('field-toggle-tags')).toBeEnabled()
  })

  test('字段开关本身驱动渲染：card 下关简介 → 简介为 0、标签仍在；再开恢复', async ({
    page,
  }) => {
    const tagsBefore = await fieldCount(page, '.nav-site-tags')
    expect(tagsBefore).toBeGreaterThan(0)

    await openPanel(page)
    await page.getByTestId('field-toggle-desc').click()
    await expect(page.getByTestId('field-toggle-desc')).toHaveAttribute('aria-checked', 'false')
    expect(await fieldCount(page, '.nav-site-desc')).toBe(0)
    expect(await fieldCount(page, '.nav-site-tags')).toBe(tagsBefore)

    await page.getByTestId('field-toggle-desc').click()
    await expect(page.getByTestId('field-toggle-desc')).toHaveAttribute('aria-checked', 'true')
    expect(await fieldCount(page, '.nav-site-desc')).toBeGreaterThan(0)
  })

  test('directory 只有标题：简介/标签为 0、卡片仍在', async ({ page }) => {
    // fc66ea4a directory title-only：简介/域名行随简介一并退掉
    // （resolver descLines 0；已知非无损变化，旧目录行曾显示简介/域名）。
    await openPanel(page)
    await selectLayout(page, 'directory')
    expect(await fieldCount(page, '.nav-site-desc')).toBe(0)
    expect(await fieldCount(page, '.nav-site-tags')).toBe(0)
    expect(await firstGrid(page).locator('[data-site-id]').count()).toBeGreaterThan(0)
  })

  test('list（有简介）简介计数：标准密度走 ListRowItemView', async ({ page }) => {
    // 2026-11-30 追加（William 定性：渲染层给 compact 补简介，不降
    // resolver）：list×minimal/compact 反向映射为旧 compact，compact
    // 分支现向 SiteCard 传 description、SiteCard compact 变体在单行内
    // 渲染简介（truncate 单行，与 resolver 的 list descLines 1 对齐）；
    // 旧「compact 不渲染简介」的残留不一致已消除（见下一用例）。
    await openPanel(page)
    await selectLayout(page, 'list')
    // <640px 视口 list 自动降级为 card（mobileFallbackId，不改保存值）；
    // 宽视口渲染 list 本体。
    const expectedMode = (page.viewportSize()?.width ?? 1440) < 640 ? 'standard' : 'list'
    await expect(page.locator('#main-content')).toHaveAttribute('data-card-mode', expectedMode)
    expect(await fieldCount(page, '.nav-site-desc')).toBeGreaterThan(0)
    expect(await fieldCount(page, '.nav-site-tags')).toBeGreaterThan(0)
  })

  test('list×compact 简介仍渲染且单行（resolver descLines 1）', async ({ page }) => {
    // 2026-11-30 追加（William 定性：渲染层给 compact 补简介，不降
    // resolver）：切 list 骨架 + 紧凑密度（list×minimal/compact 反向
    // 映射为旧 compact），简介须为可见 DOM 节点且单行截断。
    const width = page.viewportSize()?.width ?? 1440
    test.skip(width < 640, '窄视口 list 自动降级为 card（mobileFallbackId），compact 单行断言不适用')
    await openPanel(page)
    await selectLayout(page, 'list')
    await openPanel(page)
    await selectDensity(page, '紧凑')
    await expectGrid(page, { layout: 'list', surface: 'minimal', density: 'compact' })
    expect(await fieldCount(page, '.nav-site-desc')).toBeGreaterThan(0)
    // 单行：truncate（white-space nowrap + text-overflow ellipsis），
    // 与 resolver 的 list descLines 1 对齐。
    const firstDescStyle = await firstGrid(page)
      .locator('.nav-site-desc')
      .first()
      .evaluate((el) => {
        const cs = getComputedStyle(el)
        return { whiteSpace: cs.whiteSpace, textOverflow: cs.textOverflow }
      })
    expect(firstDescStyle.whiteSpace).toBe('nowrap')
    expect(firstDescStyle.textOverflow).toBe('ellipsis')
    // 至少一个简介是非空真实文案（不是 '\u00A0' 占位）：
    const nonBlank = await firstGrid(page)
      .locator('.nav-site-desc')
      .evaluateAll((els) => els.filter((el) => (el.textContent ?? '').trim().length > 0).length)
    expect(nonBlank).toBeGreaterThan(0)
  })
})

test.describe('display-mode: narrow container + columns', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const converged = await waitForHomeMarker(page, SEED_MARKER, true, CONVERGE_MS)
    expect(converged, '种子导航在收敛窗口内未生效').toBe(true)
    await waitForHomeReady(page)
    await expectGrid(page, { layout: 'card', surface: 'minimal', density: 'standard' })
  })

  test('列数读法：data-grid-cols 与模板解析一致；launchpad 列数多于 card；list 单列', async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 1440
    const cardCols = await gridColumnCounts(page)
    expect(cardCols.reported, 'data-grid-cols 未写回').toBeGreaterThan(0)
    expect(cardCols.parsed, '模板解析与观察者写回不一致').toBe(cardCols.reported)

    await openPanel(page)
    await selectLayout(page, 'launchpad')
    const launchpadCols = await gridColumnCounts(page)
    expect(launchpadCols.parsed).toBe(launchpadCols.reported)
    if (width >= 1024) {
      expect(launchpadCols.reported).toBeGreaterThan(cardCols.reported)
    } else {
      // 390px：card 1 列（grid-cols-1 基线）；launchpad 2 列，不是 3 列：
      // launchpad 的窄模板是 icon-wall narrowGridClass
      // 'grid grid-cols-2 gap-2.5 @sm:grid-cols-3'，@sm 指容器 ≥640px，
      // 390px 视口下主区容器仅 390px 宽，@sm 不生效，基线 grid-cols-2 生效
      // （探针实测：gridW 340px、模板 '165px 165px'、data-grid-cols=2）。
      // launchpad（2）仍多于 card（1），“多于 card”的意图不变。
      expect(cardCols.reported).toBe(1)
      expect(launchpadCols.reported).toBe(2)
    }

    await openPanel(page)
    await selectLayout(page, 'list')
    const listCols = await gridColumnCounts(page)
    expect(listCols.parsed).toBe(listCols.reported)
    expect(listCols.reported).toBe(1)
  })

  test('窄容器：390px 下 list 标签在 DOM 里但不可见（容器规则隐标签）', async ({ page }) => {
    test.skip(
      (page.viewportSize()?.width ?? 1440) >= 640,
      '窄容器规则只在 <640px 容器内生效，本用例只跑窄视口',
    )
    await openPanel(page)
    await selectLayout(page, 'list')
    // 网格仍是 list（resolver 不做视口降级），卡片按 mobileFallback 渲染为
    // standard（带标签节点），但 @container site-grid (max-width: 639px)
    // 规则把标签 display:none：DOM 有、可见无。
    await expectGrid(page, { layout: 'list' })
    expect(await fieldCount(page, '.nav-site-tags')).toBeGreaterThan(0)
    expect(await visibleFieldCount(page, '.nav-site-tags')).toBe(0)
  })
})


/** 触屏开抽屉：与 openPanel 同口径轮询点按——触发器是懒加载占位，
 * 首 tap 可能丢在未水合的占位按钮上（点击无响应），单 tap 后等 15s
 * 会假红（2026-12-09 CI 分片 4/4 实证：892 首 tap 丢、重试同丢）。
 * 每次 tap 前先看面板是否已出现，避免把刚打开的抽屉又点关；
 * 30s 兜底后仍按原口径断言可见，断言不放宽。 */
async function tapTriggerUntilPanel(page: Page) {
  const panel = page.getByTestId('display-panel')
  const trigger = page.locator('[data-testid="site-display-mode-trigger"]:visible').first()
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await panel.isVisible().catch(() => false)) return
    await openToolbarMore(page).catch(() => {})
    // 与 openPanel 同口径：真触发器是 toggle，aria-expanded=true 时
    // 再 tap 会把刚打开的抽屉点关，陷入开/关奇偶竞态。
    const expanded = await trigger.getAttribute('aria-expanded').catch(() => null)
    if (expanded !== 'true') {
      await trigger.tap({ timeout: 5_000 }).catch(() => {})
    }
    try {
      await expect(panel).toBeVisible({ timeout: 5_000 })
      return
    } catch {
      // 未出现：首 tap 丢了或切换器仍在加载；继续轮询。
    }
  }
  await expect(panel).toBeVisible({ timeout: 15_000 })
}

test.describe('display-mode: bottom sheet @touch', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const converged = await waitForHomeMarker(page, SEED_MARKER, true, CONVERGE_MS)
    expect(converged, '种子导航在收敛窗口内未生效').toBe(true)
    await waitForHomeReady(page)
    await expectGrid(page, { layout: 'card', surface: 'minimal', density: 'standard' })
  })

  test('抽屉几何固定在 46vh、顶部高于 35% 视口；轻触上半屏收起且不穿透', async ({
    page,
  }) => {
    const viewport = page.viewportSize()
    expect(viewport?.width).toBe(390)
    expect(viewport?.height).toBe(844)

    await tapTriggerUntilPanel(page)
    const panel = page.getByTestId('display-panel')
    await expect(panel).toBeVisible({ timeout: 15_000 })

    // 预览区几何须固定：Sheet 是 h-[46vh] 定高（AdaptiveContainer），
    // 不是随内容伸缩的 max-h。
    const box = await panel.boundingBox()
    expect(box, '抽屉无几何').not.toBeNull()
    expect(box!.y, '抽屉顶部须高于 35% 视口高').toBeGreaterThan(844 * 0.35)
    expect(box!.height, '抽屉高度须固定在 46vh 附近').toBeGreaterThan(844 * 0.46 - 6)
    expect(box!.height, '抽屉高度须固定在 46vh 附近').toBeLessThan(844 * 0.46 + 6)
    const boxAgain = await panel.boundingBox()
    // 两次 boundingBox().height 用 toBeCloseTo 而非 toBe：同一布局的
    // 两次读值也会有浮点尾差（Phase D 实测 388.234375 vs
    // 388.2343444824219，相差约 3e-5px），严格相等是过度断言；
    // toBeCloseTo(x, 0) 允许 |差| < 0.5px，0.5px 内即同一几何。
    expect(boxAgain?.height).toBeCloseTo(box!.height, 0)

    // 轻触上半屏（抽屉外的遮罩区）：收起抽屉，且不穿透到底层元素。
    await page.touchscreen.tap(195, 160)
    await expect(panel).toBeHidden({ timeout: 10_000 })
    expect(page.url()).not.toContain('/site/')
    await expect(page.locator('[role="dialog"][data-state="open"]')).toHaveCount(0)
    // 焦点回到调用入口：展示触发器在「更多」菜单内，抽屉关闭后菜单
    // 一并收起（触发器随之卸载），焦点归还「更多」按钮；若轻触穿透到
    // 底层卡片/搜索框，焦点会落在别的元素上。
    await expect(page.getByRole('button', { name: '更多', exact: true })).toBeFocused()
  })

  test('触屏点选骨架提交：点 layout-opt-list 即切换并收起抽屉', async ({ page }) => {
    await tapTriggerUntilPanel(page)
    await expect(page.getByTestId('display-panel')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('layout-opt-list').tap()
    await expect(page.getByTestId('display-panel')).toBeHidden({ timeout: 10_000 })
    await expectGrid(page, { layout: 'list' })
  })
})

test.describe('display-mode: scroll anchor', () => {
  // reducedMotion 只在用例级启用（配置层不自动给）。
  test.use({ reducedMotion: 'reduce' })

  test('切换骨架后锚点卡片回到原视口位置（规避 smooth 滚动）', async ({ page }) => {
    test.skip(
      (page.viewportSize()?.width ?? 1440) < 768,
      '锚点回正只在桌面端测：移动 Sheet 的滚动锁定时序与桌面 Popover 不同',
    )
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const converged = await waitForHomeMarker(page, SEED_MARKER, true, CONVERGE_MS)
    expect(converged, '种子导航在收敛窗口内未生效').toBe(true)
    await waitForHomeReady(page)
    await expectGrid(page, { layout: 'card', surface: 'minimal', density: 'standard' })

    const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight)
    test.skip(pageHeight < 1600, `页面高度 ${pageHeight}px < 1600，锚点无滚动空间`)

    // 滚到中部，抓一个视口内锚点（吸顶栏下方、视口中部）。
    await page.evaluate(() => window.scrollTo({ top: 900, behavior: 'instant' }))
    // 先开面板再取锚：.cv-auto-section（content-visibility: auto）的
    // 展开是离散台阶式的——滚入视口后各分段在约 1~4s 内先后由占位尺寸
    // 展开为真实高度，每步之间卡片位置能稳定数百毫秒；2026-11-30 电脑
    // 实测（PROBE-A5）：锚点卡 e2e-display-site-03-05 在面板打开后
    // 1.2s 才从 50.75 一步跳到 24.75（-26px），而 header 高（57）与
    // scrollY（900）全程不变。旧写法在面板打开前取锚、两次读值只隔
    // 250ms，正好落在台阶间的稳定空隙里，取到的是展开前的旧值
    // 50.75；应用在提交时才 capture，读到的是已展开的 24.75，回正
    // 本身是准的（插桩 delta 0.25），测试却拿旧值比对出 -26/-37
    // 的假残留。所以取锚必须等面板打开（懒加载切换器完成、展开走完
    // 大半程）之后，且两次读值间隔拉到 1s——台阶若落在这 1s 内，
    // 两次读值必不一致、轮询重试；只有完整 1s 无台阶才采信。
    await openPanel(page)
    // 取锚口径必须与应用的 useScrollAnchor.capture 完全一致（首个
    // bottom > 101 且 top 在视口内的卡片，见 useScrollAnchor.ts）：
    // 2026-11-30 电脑实测，测试此前取的是视口中部卡片（top ∈ [150,500]），
    // 而应用锚的是顶部首张可见卡——两卡分属不同分类，切换骨架后两卡间距
    // 本身会变 12~37px（行高/段间距随骨架变），只锚其一时另一卡不可能
    // 回到原位（实测残留恒为 -13.5/-12/-37）；断言必须量应用所锚的那张卡。
    const findAnchor = () =>
      page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-site-id]'))
        const found = cards.find((el) => {
          const r = el.getBoundingClientRect()
          return r.bottom > 101 && r.top < window.innerHeight
        })
        if (!found) return null
        const rect = found.getBoundingClientRect()
        return {
          siteId: found.getAttribute('data-site-id')!,
          viewportTop: rect.top,
          scrollY: window.scrollY,
        }
      })
    let anchor: { siteId: string; viewportTop: number; scrollY: number } | null = null
    const anchorDeadline = Date.now() + 15_000
    while (Date.now() < anchorDeadline) {
      const first = await findAnchor()
      if (first) {
        await page.waitForTimeout(1000)
        const second = await findAnchor()
        if (
          second &&
          second.siteId === first.siteId &&
          Math.abs(second.viewportTop - first.viewportTop) <= 1
        ) {
          anchor = second
          break
        }
      } else {
        await page.waitForTimeout(200)
      }
    }
    expect(anchor, '中部未找到可作锚点的视口内卡片').not.toBeNull()
    // 列数读法不滚屏（false）：滚屏会移动页面、破坏锚点位置；
    // repeat(N, …) 解析器在视口外模板上同样成立。
    const colsBefore = (await gridColumnCounts(page, false)).reported

    await selectLayout(page, 'launchpad')
    // 等滚动稳定：连续两次读 scrollY 不变。
    await expect
      .poll(
        async () => {
          const a = await page.evaluate(() => window.scrollY)
          await page.waitForTimeout(120)
          const b = await page.evaluate(() => window.scrollY)
          return Math.abs(a - b) < 1
        },
        { timeout: 15_000 },
      )
      .toBe(true)

    // 布局确实重排过（列数变了），锚点仍回到原视口位置：回正不是「没动」。
    // 列数读法同样不滚屏（false），否则读完列数页面已被滚走。
    const colsAfter = (await gridColumnCounts(page, false)).reported
    expect(colsAfter).not.toBe(colsBefore)
    const topAfter = await page.evaluate((siteId) => {
      const el = document.querySelector<HTMLElement>(`[data-site-id="${CSS.escape(siteId)}"]`)
      return el ? el.getBoundingClientRect().top : null
    }, anchor!.siteId)
    expect(topAfter, '锚点卡片未回到原视口位置').not.toBeNull()
    expect(Math.abs(topAfter! - anchor!.viewportTop)).toBeLessThanOrEqual(3)
  })
})

test.describe('display-mode: density / surface / keyboard / persistence', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const converged = await waitForHomeMarker(page, SEED_MARKER, true, CONVERGE_MS)
    expect(converged, '种子导航在收敛窗口内未生效').toBe(true)
    await waitForHomeReady(page)
    await expectGrid(page, { layout: 'card', surface: 'minimal', density: 'standard' })
  })

  test('间距 pill 提交密度：网格 data-density 与 <html> data-density 联动', async ({
    page,
  }) => {
    await openPanel(page)
    await selectDensity(page, '紧凑')
    await expectGrid(page, { density: 'compact' })
    await expect(page.locator('html')).toHaveAttribute('data-density', 'dense')
    await selectDensity(page, '宽松')
    await expectGrid(page, { density: 'relaxed' })
    await expect(page.locator('html')).toHaveAttribute('data-density', 'spacious')
  })

  test('质感提交后面板保持打开、骨架不变；恢复默认一键回 card × minimal / standard', async ({
    page,
  }) => {
    await openPanel(page)
    await selectSurface(page, 'glow')
    await expectGrid(page, { layout: 'card', surface: 'glow', density: 'standard' })

    await page.getByRole('button', { name: '恢复默认' }).click()
    await expectGrid(page, { layout: 'card', surface: 'minimal', density: 'standard' })
    await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable')
    await expect(page.getByTestId('field-toggle-desc')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('field-toggle-tags')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('field-toggle-health')).toHaveAttribute('aria-checked', 'true')
  })

  test('键盘：方向键漫游触发预览、Enter 确认关闭面板', async ({ page }) => {
    test.skip(
      (page.viewportSize()?.width ?? 1440) < 768,
      '键盘漫游断言依赖桌面 Popover 的「预览：…」标题（Sheet 内无此标题）',
    )
    await openPanel(page)
    // 打开面板时游标自动对准当前骨架并聚焦（控制器 open effect）。
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.getAttribute('data-testid')), {
        timeout: 15_000,
      })
      .toBe('layout-opt-card')
    await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId('layout-opt-launchpad')).toBeFocused()
    await expect(page.getByText('预览：启动台')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('display-panel')).toBeHidden({ timeout: 10_000 })
    await expectGrid(page, { layout: 'launchpad' })
  })

  test('Cookie 持久化：editorial × glow 提交后 nav_view_mode=rich，reload 后保持', async ({
    page,
  }) => {
    await openPanel(page)
    await selectSurface(page, 'glow')
    await selectLayout(page, 'editorial')
    expect(await page.evaluate(() => document.cookie)).toContain('nav_view_mode=rich')
    await expect(page.locator('#main-content')).toHaveAttribute('data-card-mode', 'rich')

    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForHomeReady(page)
    // 密度未动过：editorial × glow / standard（不是 relaxed）。
    await expectGrid(page, { layout: 'editorial', surface: 'glow', density: 'standard' })
    await expect(page.locator('#main-content')).toHaveAttribute('data-card-mode', 'rich')
  })

  test('终端质感：list × terminal 卡片标题前有 ">_ " 前缀', async ({ page }) => {
    await openPanel(page)
    await selectSurface(page, 'terminal')
    await selectLayout(page, 'list')
    await expectGrid(page, { layout: 'list', surface: 'terminal' })
    // TerminalRowItemView 的新增样式：标题前 ">_ " 前缀（旧的 › 字形保留）。
    await expect(firstGrid(page).locator('[data-site-id]').first()).toContainText('>_')
  })
})
