import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  USER_CENTER_NAV_ITEMS,
  type PrimaryNavKey,
} from '../apps/web-overlay/src/config/userCenterNav'

/**
 * 用户中心跨页一致性巡检（user-center-audit）。
 *
 * 一次遍历全部 6 个一级路由，锁定五大核心基线：顶栏零跳动、激活态精准、
 * 无冗余返回链接、首屏高度预算、移动端防溢出。
 *
 * 落点说明（按 main 基底 d8bf8eaf 的研究结论，规格原文路径已按实际调整）：
 * - 本文件在仓库 E2E 目录 `e2e/`（playwright.config.ts 的 testDir 是 './e2e'，
 *   `tests/e2e/` 不会被配置收录、CI 也跑不到），不是 `tests/e2e/`。
 * - 路由表复用壳层线拥有的 `apps/web-overlay/src/config/userCenterNav.ts`
 *  （overlay 是源码唯一事实源，`apps/web` 由 `pnpm mirror:web` 生成；
 *   `src/config` 已在 globals.css 的 @source 扫描枚举里）。
 *   该文件在 main 基底上尚不存在——本分支不重造它，待壳层线
 *   （fix/me-consistency-shell-1130）落盘后本脚本才能加载；若其落点不同，
 *   只改下面这一行 import。
 * - 锚点（uc-topbar / uc-nav-{key} / uc-main-container / uc-hero-slot /
 *   uc-page-body / uc-sub-tabs / uc-back-home / activity-heatmap-card）
 *   由 UserCenterShell 提供，同样待壳层线 / 概览线落盘。
 * - 运行命令（仓库实情：project 名是 desktop-chromium / mobile-narrow，
 *   没有 `chromium` 这个 project；BASE_URL 见下方解析）：
 *     BASE_URL=http://localhost:3002 npx playwright test e2e/user-center-audit.spec.ts --project=desktop-chromium
 *   或走仓库本地入口（自动挑空闲端口对、起本次分支代码的 dev-all，E2E 库隔离）：
 *     node scripts/e2e-local.mjs e2e/user-center-audit.spec.ts --project=desktop-chromium
 * - 登录态：/me/* 与 /favorites 在 main 上均可匿名访问（e2e/user-center.spec.ts
 *   已覆盖匿名态），且仓库不存在 playwright/.auth/user.json，storageState
 *   快照无从复用、也不需要；需要登录态的用例按仓库惯例走 e2e/helpers.ts 的
 *   loginViaAdmin，本巡检不挂 storageState。
 * - BASE_URL 解析：显式 BASE_URL 优先（本地定向跑本分支另起的开发服务器，
 *   如 :3002，绝不对常驻 :3005 跑）；否则沿用 Playwright 配置的 baseURL
 *  （PLAYWRIGHT_TEST_BASE_URL / PLAYWRIGHT_BASE_URL / NAVHUB_WEB_PORT 推导），
 *   未显式指定时才回落到 http://localhost:3005。
 */

function resolveBaseUrl(): string | undefined {
  // 无显式覆盖时返回 undefined，走 Playwright 配置的 baseURL（相对路径）。
  // 曾回落写死 http://localhost:3005：CI 与本地 E2E 栈都在 :3000，
  // goto 直接 ERR_CONNECTION_REFUSED（2026-12-09 门槛①复现）。
  return (
    process.env.BASE_URL ||
    process.env.PLAYWRIGHT_TEST_BASE_URL ||
    process.env.PLAYWRIGHT_BASE_URL ||
    (process.env.NAVHUB_WEB_PORT ? `http://localhost:${process.env.NAVHUB_WEB_PORT}` : undefined)
  )
}

const BASE_URL = resolveBaseUrl()

/** 各路由 Hero 槽位最大允许高度 px（缺省 180）。 */
const HERO_HEIGHT_BUDGET: Record<PrimaryNavKey, number> = {
  overview: 120,
  growth: 196,
  favorites: 140,
  plugins: 160,
  preferences: 140,
  account: 140,
}

const DEFAULT_HERO_HEIGHT_BUDGET = 180

/** 顶栏标称高度 px（±1px 容差）与纵坐标上限 px。 */
const TOPBAR_HEIGHT = 56
const TOPBAR_HEIGHT_TOLERANCE = 1
const TOPBAR_Y_MAX = 1

/** 主容器宽度相对 /me 的最大允许偏差 px。 */
const MAIN_WIDTH_TOLERANCE = 2

/** 主内容起点纵坐标上限 px。 */
const PAGE_BODY_Y_MAX = 360

/** 横向溢出允许量 px。 */
const OVERFLOW_TOLERANCE = 1

/** 遍历类用例的单测超时：首访 6 路由要逐个冷编译，90s 默认预算不够（见 e2e/helpers.ts D3）。 */
const TRAVERSAL_TIMEOUT_MS = 180_000

/** 可见 + boundingBox 非空，否则后续几何断言无意义。 */
async function requireBox(locator: Locator) {
  // 客户端导航后 Next 会把旧页保留在 DOM 里（display:none 的离屏树，
  // 2026-12-09 门槛①实测：旧 uc-topbar 高度 0、display:none 长期驻留），
  // 同名锚点 DOM 数恒为 2。巡检要验的是「用户只看到一条顶栏」：
  // 先等可见匹配收敛为 1 再量框，断言面不变（单可见顶栏 + 框稳定）。
  const visible = locator.filter({ visible: true })
  await expect(visible).toHaveCount(1)
  await expect(visible).toBeVisible()
  const box = await visible.boundingBox()
  expect(box).not.toBeNull()
  return box!
}

/** goto + networkidle，等顶栏与主容器可见。 */
async function waitPageReady(page: Page, href: string) {
  await page.goto(BASE_URL ? `${BASE_URL}${href}` : href, {
    waitUntil: 'networkidle',
    timeout: 120_000,
  })
  await expect(page.getByTestId('uc-topbar')).toBeVisible()
  await expect(page.getByTestId('uc-main-container')).toBeVisible()
}

function stripTrailingSlash(pathname: string) {
  return pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname
}

test.describe('用户中心跨页一致性巡检', () => {
  test.describe('桌面 1280×800', () => {
    test.use({ viewport: { width: 1280, height: 800 } })

    test('Case 1 全量遍历 6 路由：顶栏零跳动 / 激活态精准 / 无冗余返回 / 首屏控高 / 二级样式防平权', async ({
      page,
    }) => {
      test.setTimeout(TRAVERSAL_TIMEOUT_MS)
      let baselineTopbarHeight: number | undefined
      let baselineMainWidth: number | undefined

      for (const item of USER_CENTER_NAV_ITEMS) {
        await waitPageReady(page, item.href)

        // A. 顶栏零跳动与容器宽度对齐
        const topbar = page.getByTestId('uc-topbar')
        const topbarBox = await requireBox(topbar)
        expect(topbarBox.y).toBeLessThanOrEqual(TOPBAR_Y_MAX)
        expect(topbarBox.height).toBeGreaterThanOrEqual(TOPBAR_HEIGHT - TOPBAR_HEIGHT_TOLERANCE)
        expect(topbarBox.height).toBeLessThanOrEqual(TOPBAR_HEIGHT + TOPBAR_HEIGHT_TOLERANCE)
        const mainBox = await requireBox(page.getByTestId('uc-main-container'))
        if (baselineTopbarHeight === undefined || baselineMainWidth === undefined) {
          baselineTopbarHeight = topbarBox.height
          baselineMainWidth = mainBox.width
        } else {
          expect(Math.abs(topbarBox.height - baselineTopbarHeight)).toBeLessThanOrEqual(
            TOPBAR_HEIGHT_TOLERANCE,
          )
          expect(Math.abs(mainBox.width - baselineMainWidth)).toBeLessThanOrEqual(
            MAIN_WIDTH_TOLERANCE,
          )
        }

        // B. 一级导航激活态精准：顶栏 nav 内 aria-current="page" 唯一，且命中当前项
        await expect(topbar.locator('nav [aria-current="page"]')).toHaveCount(1)
        await expect(
          page.getByTestId(`uc-nav-${item.key}`).filter({ visible: true }),
        ).toHaveAttribute('aria-current', 'page')

        // C. 无冗余返回链接：全页 uc-back-home 恰好 1 个，主容器内「返回用户中心」链接为 0
        await expect(page.getByTestId('uc-back-home')).toHaveCount(1)
        await expect(
          page
            .getByTestId('uc-main-container')
            .getByRole('link', { name: /←\s*用户中心|返回用户中心/ }),
        ).toHaveCount(0)

        // D. 首屏高度预算：Hero 槽位存在时不超预算，主内容起点 y ≤ 360
        const heroSlot = page.getByTestId('uc-hero-slot')
        if ((await heroSlot.count()) > 0) {
          const heroBox = await requireBox(heroSlot)
          expect(heroBox.height).toBeLessThanOrEqual(
            HERO_HEIGHT_BUDGET[item.key] ?? DEFAULT_HERO_HEIGHT_BUDGET,
          )
        }
        const pageBodyBox = await requireBox(page.getByTestId('uc-page-body'))
        expect(pageBodyBox.y).toBeLessThanOrEqual(PAGE_BODY_Y_MAX)

        // E. 二级导航样式防平权：激活项背景透明、底边框至少 2px
        const subTabs = page.getByTestId('uc-sub-tabs')
        if ((await subTabs.count()) > 0) {
          const activeSub = subTabs.locator('[aria-current="page"]').first()
          await expect(activeSub).toBeVisible()
          const subStyle = await activeSub.evaluate((el) => {
            const cs = getComputedStyle(el)
            return { backgroundColor: cs.backgroundColor, borderBottomWidth: cs.borderBottomWidth }
          })
          expect(subStyle.backgroundColor).toBe('rgba(0, 0, 0, 0)')
          expect(parseFloat(subStyle.borderBottomWidth)).toBeGreaterThanOrEqual(2)
        }
      }
    })

    test('Case 2 连续点击顶栏切换全部 6 页：URL 与激活态跟随、顶栏不动、无 pageerror', async ({
      page,
    }) => {
      test.setTimeout(TRAVERSAL_TIMEOUT_MS)
      const pageErrors: Error[] = []
      page.on('pageerror', (error) => pageErrors.push(error))

      await waitPageReady(page, USER_CENTER_NAV_ITEMS[0].href)
      const initialTopbarBox = await requireBox(page.getByTestId('uc-topbar'))

      for (const item of USER_CENTER_NAV_ITEMS) {
        await page.getByTestId(`uc-nav-${item.key}`).filter({ visible: true }).click()
        await page.waitForURL(
          (url) => stripTrailingSlash(url.pathname) === item.href,
          { timeout: 30_000 },
        )
        await expect(page.getByTestId('uc-topbar').filter({ visible: true })).toHaveCount(1)
        await expect(page.getByTestId('uc-topbar').filter({ visible: true })).toBeVisible()
        await expect(
          page.getByTestId(`uc-nav-${item.key}`).filter({ visible: true }),
        ).toHaveAttribute('aria-current', 'page')
        const topbarBox = await requireBox(page.getByTestId('uc-topbar'))
        expect(Math.abs(topbarBox.height - initialTopbarBox.height)).toBeLessThanOrEqual(
          TOPBAR_HEIGHT_TOLERANCE,
        )
        expect(Math.abs(topbarBox.y - initialTopbarBox.y)).toBeLessThanOrEqual(
          TOPBAR_HEIGHT_TOLERANCE,
        )
      }

      expect(pageErrors).toEqual([])
    })

    test('Case 4 跨页职责边界抽检：概览页不重复铺开完整热力图', async ({ page }) => {
      await waitPageReady(page, '/me')
      await expect(page.getByTestId('activity-heatmap-card')).toHaveCount(0)
      await expect(page.getByText('近 4 周活跃日历')).toHaveCount(0)
    })
  })

  test.describe('移动端 390×844', () => {
    test.use({ viewport: { width: 390, height: 844 } })

    test('Case 3 移动端全站防横向溢出且顶栏可流畅切换', async ({ page }) => {
      test.setTimeout(TRAVERSAL_TIMEOUT_MS)
      for (const item of USER_CENTER_NAV_ITEMS) {
        await waitPageReady(page, item.href)
        const topbarBox = await requireBox(page.getByTestId('uc-topbar'))
        expect(topbarBox.height).toBeGreaterThanOrEqual(TOPBAR_HEIGHT - TOPBAR_HEIGHT_TOLERANCE)
        expect(topbarBox.height).toBeLessThanOrEqual(TOPBAR_HEIGHT + TOPBAR_HEIGHT_TOLERANCE)
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        )
        expect(overflow).toBeLessThanOrEqual(OVERFLOW_TOLERANCE)
      }
    })
  })
})
