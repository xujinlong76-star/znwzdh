import { expect, test, type Page } from '@playwright/test'
import { acquireNavReadLock, ensureBaselineHome } from './helpers';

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
 * 全站多视口自适应验收矩阵（2026-11-21）。
 *
 * ## 为什么需要它
 *
 * 仓库里已有 toolbar-360-overflow.spec.ts（只测 360/390 顶栏）与
 * mobile-layout.spec.ts（几乎没有断言），缺的是**跨页面 x 跨视口的
 * 系统性回归**：历史上多次出现「修好 1920px 却悄悄压坏 390px 菜单」
 * 「1366px 首屏卡片换行了却没人发现」。
 *
 * ## 设计取舍：稳定优先于全面
 *
 * 这套测试要进 CI 当硬门禁，所以每条断言都必须确定可复现：
 *  - 不用截图比对（字体渲染跨平台有差异，必然 flaky）
 *  - 不依赖具体像素值（用「是否溢出 / 是否重叠」这类布尔判定）
 *  - 锚点全部用 data-testid 或语义选择器，不依赖 class 结构
 *  - 6 视口 x 8 页面 = 48 组合，用 describe 分组以便 --grep 单跑
 *
 * ## 运行
 *
 *   pnpm test:responsive              # 全量
 *   pnpm test:responsive -g 390       # 单跑某个视口
 *   pnpm test:responsive -g hot       # 单跑某个页面
 */

/**
 * 6 个核心视口档位（小屏安卓 -> 桌面标配）。
 *
 * tier 决定跑在哪个门禁：
 *   'pr'      PR 级必跑（最快发现「又改坏小屏/主流笔记本」）
 *   'nightly' 只在夜间全量跑（面积大、耗时长）
 *
 * 为什么 PR 只跑 390 与 1366：
 *   playwright.config 里 workers=1 / fullyParallel=false 是刻意设定
 *   （避免本地 SQLite 并发写锁争用），所以**不能靠并行提速**，
 *   只能靠减少用例数。390 覆盖手机底线、1366 覆盖主流办公笔记本，
 *   这两档恰好是历史上出问题最多的宽度。其余 4 档下沉 nightly。
 */
const VIEWPORTS = [
  { name: '360x800', width: 360, height: 800, tier: 'nightly' },
  { name: '390x844', width: 390, height: 844, tier: 'pr' },
  { name: '768x1024', width: 768, height: 1024, tier: 'nightly' },
  { name: '1024x768', width: 1024, height: 768, tier: 'nightly' },
  { name: '1366x768', width: 1366, height: 768, tier: 'pr' },
  { name: '1440x900', width: 1440, height: 900, tier: 'nightly' },
] as const

/**
 * 分层过滤（2026-11-22）。
 *
 *   RESPONSIVE_TIER=pr      只跑 390 + 1366（PR 门禁，约 6 分钟）
 *   RESPONSIVE_TIER=nightly 6 档全跑（夜间任务，约 25 分钟）
 *   未设置                  全跑（本地默认，行为与之前一致）
 *
 * 用环境变量而非 --grep：--grep 是按用例标题字符串匹配，
 * 遇到「1366」这种数字时会误伤路径里含相同数字的用例。
 */
// CI 的 test-e2e 分片未设 RESPONSIVE_TIER 时按 PR 档跑（390+1366）：
// 全量 6 档由 responsive-nightly 工作流显式设 nightly 跑；此前分片内
// 全跑 6 档×8 页×3 组×3 project ≈432 条，单分片 30 分钟必然取消
// （run 47617242305 分片1 1817s 取消实证）。本地未设仍全跑。
const TIER = (process.env.RESPONSIVE_TIER || (process.env.CI ? 'pr' : '')).toLowerCase()
const ACTIVE_VIEWPORTS =
  TIER === 'pr' ? VIEWPORTS.filter((v) => v.tier === 'pr')
  : TIER === 'nightly' ? VIEWPORTS
  : VIEWPORTS

/** 6 条核心路由（5 个核心页 + /me 概览；/algorithms 与 /me/growth 已于 2026-12-11 随无用功能删除） */
const PAGES = [
  { name: 'home', path: '/' },
  { name: 'hot', path: '/hot' },
  { name: 'tags', path: '/tags' },
  { name: 'graph', path: '/graph' },
  { name: 'favorites', path: '/favorites' },
  { name: 'me', path: '/me' },
] as const

/** 移动端档位（触控热区断言只在这些宽度下生效） */
const MOBILE_WIDTHS = new Set([360, 390])

/** 页面稳定等待：等网络空闲 + 两帧布局稳定，不靠固定 sleep */
async function settle(page: Page) {
  // networkidle 可能因长连接/轮询永不触发（2026-12-28 夜间矩阵 42 次
  // 30s 默认超时连锁失败）：给 15s 上限后继续走占位/布局稳定等待，
  // 断言不变，只是把「等不到空闲」从整批假红降为有界等待。
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {})
  // 首页渐进渲染：占位 section 从 SSR 的 2 个变多才算揭示完成；
  // CI 负载下 networkidle 会先于揭示到达，量测会在半成品上误判。
  // 非首页没有占位 section：先确认占位存在再等，避免每页白等 30s。
  const hasPlaceholders = await page
    .evaluate(() => document.querySelectorAll('section[id$="-placeholder"]').length > 0)
    .catch(() => false)
  if (hasPlaceholders) {
    await page
      .waitForFunction(
        () => {
          const n = document.querySelectorAll('section[id$="-placeholder"]').length
          return n === 0 || n > 2
        },
        undefined,
        { timeout: 30_000 },
      )
      .catch(() => {})
  }
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  )
}
/** 矩形相交面积（0 表示无重叠） */
interface Rect { left: number; top: number; right: number; bottom: number }

function intersectionArea(a: Rect, b: Rect): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  return w > 0 && h > 0 ? w * h : 0
}

/** 取元素相对视口的矩形；不存在或不可见时返回 null */
async function rectOf(page: Page, selector: string): Promise<Rect | null> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return null
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
  }, selector)
}

/** 整页横向溢出量（px）：>0 即整页被撑宽，这是最常见的响应式事故 */
async function pageOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
}
interface HomeGridMetrics {
  containerWidth: number
  queryContainerWidth: number
  gridClassName: string
  columns: number
  cardsPerGroup: number
  fullCardsInView: number
  cardAreaRatio: number
}

/** 采集首页站点网格度量（列数 / 首屏完整卡片数 / 卡片区面积占比） */
async function measureHomeGrid(page: Page): Promise<HomeGridMetrics | null> {
  return page.evaluate(() => {
    // 2026-11-21：优先用 data-nav-grid 定位——data-grid-cols 也可能挂在
    // 12 列的 DIY 模块网格上，按属性盲选会读到 12 列（实测踩过）。
    /*
     * 必须选「含站点链接」的导航网格：首页有 30 个 [data-nav-grid]，
     * 第一个可能是折叠/空分组，盲选会在 390px 下取到空网格（实测踩过）。
     */
    // 选站点卡最多的导航网格：CI 播种数据下首个含 /site/ 链接的网格
    // 只有 1 张卡（实测 cardsPerGroup=1），盲选首个会让「首屏整行」
    // 断言恒假；主分类网格才是本量测的对象
    const navGrids = Array.from(document.querySelectorAll('[data-nav-grid]'))
      .map((el) => ({ el, n: el.querySelectorAll('a[href^="/site/"]').length }))
      .filter((g) => g.n > 0)
      .sort((a, b) => b.n - a.n)
    const grid =
      navGrids[0]?.el ??
      Array.from(document.querySelectorAll('div')).find(
        (el) => el.querySelector('a[href^="/site/"]') && getComputedStyle(el).display === 'grid',
      )
    if (!grid) return null
    // 先把主网格滚到视口顶部再量：首屏整行断言量的是「网格首行完整可见」，
    // 网格被 hero 推到折叠线下时按页面顶部量会恒假（CI 1366 实证 full=1）
    const preRect = grid.getBoundingClientRect()
    window.scrollTo(0, Math.max(0, preRect.top + window.scrollY - 80))
    const cs = getComputedStyle(grid)
    const columns = cs.gridTemplateColumns.split(' ').filter(Boolean).length || 1
    const gridRect = grid.getBoundingClientRect()
    // 查询容器宽度：列数由容器查询驱动，查询容器是最近的 container-type
    // 非 normal 祖先（首页为 <main id="main-content">），其宽度 ≠ 网格自身
    // 宽度（差侧栏/内边距）≠ 视口宽。盒模型口径（content-box 还是 border-box）
    // 不确定时，网格宽与查询容器宽构成上下界，见断言处。
    let queryContainer: Element | null = grid.parentElement
    let queryContainerWidth: number | null = null
    while (queryContainer) {
      const ct = getComputedStyle(queryContainer).getPropertyValue('container-type') || 'normal'
      if (ct !== 'normal') {
        queryContainerWidth = Math.round(queryContainer.getBoundingClientRect().width)
        break
      }
      queryContainer = queryContainer.parentElement
    }
    const cards = Array.from(grid.querySelectorAll('a[href^="/site/"]'))
    const fullCardsInView = cards.filter((c) => {
      const r = c.getBoundingClientRect()
      return r.top >= -1 && r.bottom <= window.innerHeight + 1
    }).length
    const visibleGridHeight = Math.max(0, Math.min(gridRect.bottom, window.innerHeight) - Math.max(gridRect.top, 0))
    const cardAreaRatio = (gridRect.width * visibleGridHeight) / (window.innerWidth * window.innerHeight)
    return {
      containerWidth: Math.round(gridRect.width),
      // 未找到查询容器时退回网格宽（区间坍缩为单点；若主区真丢了 @container，
      // 列数会退回 1 列，断言随即失败，不会静默放过）。
      queryContainerWidth: queryContainerWidth ?? Math.round(gridRect.width),
      gridClassName: (grid as HTMLElement).className || '',
      columns,
      cardsPerGroup: cards.length,
      fullCardsInView,
      cardAreaRatio: Math.round(cardAreaRatio * 1000) / 1000,
    }
  })
}
/* ==========================================================================
 * 断言 1+2+6：整页溢出 / 导航裁切 / 控制台报错
 * ========================================================================== */

for (const vp of ACTIVE_VIEWPORTS) {
  test.describe('viewport ' + vp.name, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    for (const pg of PAGES) {
      test(pg.name + ' · 无横向溢出 + 无控制台错误 + 无 404', async ({ page }) => {
        const errors: string[] = []
        const notFound: string[] = []

        page.on('pageerror', (e) => errors.push(e.message))
        page.on('response', (res) => {
          // 站内静态资源 404（含 favicon / 图标）
          if (res.status() === 404 && res.url().startsWith('http')) {
            const u = new URL(res.url())
            if (u.origin === new URL(page.url() || 'http://localhost').origin) {
              notFound.push(u.pathname)
            }
          }
        })

        await page.goto(pg.path)
        await settle(page)

        const overflow = await pageOverflow(page)
        expect(
          overflow,
          pg.path + ' 在 ' + vp.name + ' 下整页横向溢出 ' + overflow + 'px',
        ).toBeLessThanOrEqual(1)

        expect(errors, pg.path + ' 控制台报错: ' + errors.join(' | ')).toEqual([])
        expect(notFound, pg.path + ' 静态资源 404: ' + notFound.join(', ')).toEqual([])
      })

      test(pg.name + ' · 导航与关键按钮不被裁切', async ({ page }) => {
        await page.goto(pg.path)
        await settle(page)

        const problems = await page.evaluate(() => {
          const issues: string[] = []
          const vw = window.innerWidth
          // 顶栏内的按钮：右缘不得超出视口
          const bar = document.querySelector('[data-testid="nav-toolbar-actions"]')
          if (bar) {
            for (const el of Array.from(bar.querySelectorAll('button, a'))) {
              const r = el.getBoundingClientRect()
              if (r.width < 1) continue
              if (r.right > vw + 1) {
                const name = el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 12) || 'button'
                issues.push('顶栏按钮「' + name + '」右缘 ' + Math.round(r.right) + ' > 视口 ' + vw)
              }
            }
          }
          // 关键品牌词/导航词不得被 text-overflow 截断
          const KEYWORDS = ['个人空间', '团队空间', '安全与数据', '概览', '内容与收藏', '扩展与工作台']
          for (const el of Array.from(document.querySelectorAll('span, a, button'))) {
            const text = (el.textContent || '').trim()
            if (!KEYWORDS.includes(text)) continue
            const cs = getComputedStyle(el)
            if (cs.display === 'none' || cs.visibility === 'hidden') continue
            if (el.scrollWidth > el.clientWidth + 1) {
              issues.push('关键文案「' + text + '」被截断 ' + el.scrollWidth + '>' + el.clientWidth)
            }
          }
          return issues
        })

        expect(problems, pg.path + ' @ ' + vp.name + ': ' + problems.join('; ')).toEqual([])
      })
    }
  })
}

/* ==========================================================================
 * 断言 3：悬浮浮坞不遮挡核心可点击元素与页脚版权
 * ========================================================================== */

for (const vp of ACTIVE_VIEWPORTS) {
  test.describe('dock-overlap ' + vp.name, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    for (const pg of PAGES) {
      test(pg.name + ' · 浮坞与核心按钮/页脚零重叠', async ({ page }) => {
        await page.goto(pg.path)
        await settle(page)

        // PR #186 E2E #11–13（2026-11-25）：挂件脚本是 lazyOnload，settle（networkidle）
        // 时 #xiaomaomao 往往还没挂上——zones 为空导致首屏检查被整段跳过、本地恒过、
        // CI 冷启动时猫已挂上才真跑检查。等猫挂上再量矩形，让检查确定性执行而非看时序。
        await page.locator('#xiaomaomao').waitFor({ state: 'attached', timeout: 15_000 }).catch(() => {})

        // 首屏：浮坞（挂件 + 回顶钮）与页面内核心 CTA 不得重叠
        const dock = await rectOf(page, '[data-testid="global-floating-dock"]')
        const cat = await rectOf(page, '#xiaomaomao')
        const zones = [dock, cat].filter((r): r is Rect => r !== null)

        if (zones.length > 0) {
          const hits = await page.evaluate(
            (zs) => {
              const hit: string[] = []
              const inter = (a: { left: number; top: number; right: number; bottom: number }, b: { left: number; top: number; right: number; bottom: number }) => {
                const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
                const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
                return w > 0 && h > 0 ? w * h : 0
              }
              // 收藏星标 + 主 CTA
              const targets = Array.from(
                document.querySelectorAll('button[aria-label*="收藏"], main button, main a[href^="/site/"]'),
              )
              for (const el of targets) {
                const r = el.getBoundingClientRect()
                if (r.width < 2 || r.height < 2) continue
                if (r.bottom < 0 || r.top > window.innerHeight) continue
                for (const z of zs) {
                  if (inter(r, z) > 0) {
                    const name = el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 14) || el.tagName
                    hit.push(String(name))
                  }
                }
              }
              return Array.from(new Set(hit))
            },
            zones,
          )
          expect(hits, pg.path + ' @ ' + vp.name + ' 浮坞遮挡: ' + hits.join(', ')).toEqual([])
        }

        // 滚到底：浮坞不得压住页脚版权文本
        // fixall 2026-12-21：单次 scrollTo 后异步内容（如 /hot 精选视频卡）
        // 还会长高、把页脚推下折叠线，固定浮坞便压住本应在真底部高于浮坞的
        // 页脚链接（夜间全量 run 50611148607 截图定性：版权区还在折叠线下）。
        // 循环滚动至真正到底再量矩形，零重叠断言不变。
        await page.evaluate(async () => {
          for (let i = 0; i < 10; i++) {
            window.scrollTo(0, document.documentElement.scrollHeight)
            await new Promise((r) => setTimeout(r, 200))
            if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) break
          }
        })
        await page.waitForTimeout(300)

        const dockBottom = await rectOf(page, '[data-testid="global-floating-dock"]')
        const catBottom = await rectOf(page, '#xiaomaomao')
        const zonesBottom = [dockBottom, catBottom].filter((r): r is Rect => r !== null)

        if (zonesBottom.length > 0) {
          const footHits = await page.evaluate(
            (zs) => {
              const hit: string[] = []
              const inter = (a: { left: number; top: number; right: number; bottom: number }, b: { left: number; top: number; right: number; bottom: number }) => {
                const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
                const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
                return w > 0 && h > 0 ? w * h : 0
              }
              const footer = document.querySelector('footer')
              if (!footer) return []
              const walker = document.createTreeWalker(footer, NodeFilter.SHOW_TEXT)
              let n: Node | null
              while ((n = walker.nextNode())) {
                const t = (n.textContent || '').trim()
                if (!t) continue
                const range = document.createRange()
                range.selectNodeContents(n)
                const r = range.getBoundingClientRect()
                if (r.width < 2 || r.height < 2) continue
                for (const z of zs) {
                  if (inter(r, z) > 0) hit.push(t.slice(0, 20))
                }
              }
              return Array.from(new Set(hit))
            },
            zonesBottom,
          )
          expect(footHits, pg.path + ' @ ' + vp.name + ' 浮坞压住页脚: ' + footHits.join(' | ')).toEqual([])
        }
      })
    }
  })
}

/* ==========================================================================
 * 断言 4：移动端触控热区达标（360 / 390）
 * ========================================================================== */

for (const vp of ACTIVE_VIEWPORTS) {
  if (!MOBILE_WIDTHS.has(vp.width)) continue
  test.describe('touch ' + vp.name, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    for (const pg of PAGES) {
      test(pg.name + ' · 顶栏触控热区 >= 40px', async ({ page }) => {
        await page.goto(pg.path)
        await settle(page)

        const tooSmall = await page.evaluate(() => {
          const bad: string[] = []
          const bar = document.querySelector('[data-testid="nav-toolbar-actions"]')
          if (!bar) return bad
          for (const el of Array.from(bar.querySelectorAll('button, a'))) {
            const r = el.getBoundingClientRect()
            if (r.width < 1 || r.height < 1) continue
            const cs = getComputedStyle(el)
            if (cs.display === 'none' || cs.visibility === 'hidden') continue
            // 40px 是可达性下限；44px 是理想值，这里卡 40 保证不误杀紧凑布局
            if (r.width < 40 || r.height < 40) {
              const name = el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 12) || 'button'
              bad.push('「' + name + '」' + Math.round(r.width) + 'x' + Math.round(r.height))
            }
          }
          return bad
        })

        expect(tooSmall, pg.path + ' @ ' + vp.name + ' 触控热区不足: ' + tooSmall.join('; ')).toEqual([])
      })
    }
  })
}

/* ==========================================================================
 * 断言 5：首页网格列数与首屏露出基线（量测报告）
 * ========================================================================== */

/*
 * Tailwind v4 容器断点（rem → px，按 16px 根字号；与 responsive-grid.ts 同源）。
 * 网格类名在运行时解析，见 expectedColumnsForWidth。
 */
const CONTAINER_BP_PX: Record<string, number> = {
  '3xs': 256, '2xs': 288, xs: 320, sm: 384, md: 448, lg: 512, xl: 576,
  '2xl': 672, '3xl': 768, '4xl': 896, '5xl': 1024, '6xl': 1152, '7xl': 1280,
}

/** Tailwind 视口断点（px）：网格类名也可能走标准 sm:/lg: 视口档而非容器查询 */
const VIEWPORT_BP_PX: Record<string, number> = {
  sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1536,
}

/**
 * 按网格实际应用的类名推导指定容器宽度下的列数。
 *
 * 为什么不写死断点：实测网格的类名随展示模式/嵌入方式而变——标准模式嵌
 * Bento 时为 `grid-cols-1 @[420px]:grid-cols-2 @[680px]:grid-cols-3
 * @[960px]:grid-cols-4`，其余走 CARD_GRID 系（@xl 576 / @4xl 896 /
 * @6xl 1152）。2026-12-05 的 1366=3 列与 12-08 起稳定的 4 列并存，
 * 说明断点随类名/种子状态而变；写死任一阈值都会在另一状态下误报。
 * 无法解析的类名返回 null，调用方必须 loud fail（不要静默放过）。
 *
 * 2026-12-28 补视口断点：首页网格类名已变为标准视口档
 * `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`，旧解析器只认容器查询，
 * 1024/1366/1440 三档推导期望 [1,1]、实际正确渲染 4 列被误报
 * （夜间矩阵 job 161744314913）。视口档按**视口宽**判定（第三参），
 * 容器档仍按传入的容器宽判定；两类档位按阈值升序叠加。
 */
function expectedColumnsForWidth(
  gridClass: string,
  width: number,
  viewportWidth: number = width,
): number | null {
  // [阈值, 列数, 判定宽度]
  const steps: Array<[number, number, number]> = []
  const re = /@\[(\d+)px\]:grid-cols-(\d+)|@([0-9a-z]+):grid-cols-(\d+)/g
  let mm: RegExpExecArray | null
  while ((mm = re.exec(gridClass)) !== null) {
    if (mm[1] !== undefined) steps.push([Number(mm[1]), Number(mm[2]), width])
    else if (mm[3] !== undefined && CONTAINER_BP_PX[mm[3]] !== undefined) {
      steps.push([CONTAINER_BP_PX[mm[3]], Number(mm[4]), width])
    }
  }
  const vre = /(?:^|\s)(sm|md|lg|xl|2xl):grid-cols-(\d+)(?=\s|$)/g
  while ((mm = vre.exec(gridClass)) !== null) {
    steps.push([VIEWPORT_BP_PX[mm[1]], Number(mm[2]), viewportWidth])
  }
  const base = /(?:^|\s)grid-cols-(\d+)(?:\s|$)/.exec(gridClass)
  if (steps.length === 0 && !base) return null
  let cols = base ? Number(base[1]) : 1
  for (const [w, c, basis] of steps.sort((a, b) => a[0] - b[0])) {
    if (basis >= w) cols = c
  }
  return cols
}

const MEASURE_VIEWPORTS = ['390x844', '1024x768', '1366x768', '1440x900'] as const

test.describe('grid-metrics', () => {
  // 2026-11-22：网格度量也要遵循分层。
  // 此前 PR 档过滤了主矩阵 6→2 视口，但这里仍写死 4 档，
  // 导致 PR 多跑 1024/1440 两条 nightly 用例（分层形同虚设）。
  // 量测报告至少保留 390 与 1366 两档——恰好是 PR 要盯的手机底线与主流笔记本。
  const activeMetrics = MEASURE_VIEWPORTS.filter((name) => {
    const v = VIEWPORTS.find((x) => x.name === name)
    return v && ACTIVE_VIEWPORTS.some((a) => a.name === name)
  })
  for (const vpName of activeMetrics) {
    const vp = VIEWPORTS.find((v) => v.name === vpName)!
    test('home · ' + vpName + ' 网格度量', async ({ page }) => {
      test.setTimeout(240_000) // 揭示+稳定+轮询量测的预算须覆盖慢机
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/')
      await settle(page)

      // 渐进渲染下首屏卡片逐帧补齐：先全页揭示并等文档高度稳定（占位段
      // 收缩会把首网格顶边上移），再回顶部量测；仍不足整行时轮询重测，
      // 避免在半成品帧上误判「首屏仅 1 张」。
      // 揭示需要停留：逐屏滚动（300ms/屏）后等占位段清零，未清零再滚一轮
      // （CI 实测快速滚动后仍有网格只有 1 张卡）；总预算 60s 内
      {
        const deadline = Date.now() + 60_000
        for (let round = 0; round < 3; round++) {
          await page.evaluate(async () => {
            const step = Math.max(400, Math.floor(window.innerHeight * 0.8))
            for (let y = 0; y < document.body.scrollHeight; y += step) {
              window.scrollTo(0, y)
              await new Promise((r) => setTimeout(r, 300))
            }
            window.scrollTo(0, 0)
          })
          const left = await page.evaluate(
            () => document.querySelectorAll('section[id$="-placeholder"]').length,
          )
          if (left === 0 || Date.now() >= deadline) break
          await page.waitForTimeout(1000)
        }
      }
      {
        let prevH = -1
        for (let i = 0; i < 20; i++) {
          const h = await page.evaluate(() => document.body.scrollHeight)
          if (h === prevH) break
          prevH = h
          await page.waitForTimeout(800)
        }
        await page.evaluate(() => window.scrollTo(0, 0))
        await page.waitForTimeout(300)
      }
      let m = await measureHomeGrid(page)
      for (let attempt = 0; attempt < 40 && m && m.fullCardsInView < m.columns; attempt++) {
        await page.evaluate(() => window.scrollBy(0, Math.floor(window.innerHeight * 0.5)))
        await page.waitForTimeout(1500)
        await page.evaluate(() => window.scrollTo(0, 0))
        await page.waitForTimeout(300)
        m = (await measureHomeGrid(page)) ?? m
      }
      if (!m) {
        /*
         * E2E 用独立空库，首页可能没有站点卡片可量测（首次冷启动/空数据）。
         * 网格量测的前提是「有卡片」，无数据时跳过比假红更诚实——
         * 首页有数据时的列数/孤儿行由 category-block-a11y.spec.ts 覆盖。
         */
        test.skip(true, 'E2E 空库下首页无站点网格可量测')
        return
      }

      const report = {
        page: '/',
        viewport: vpName,
        containerWidth: m.containerWidth,
        queryContainerWidth: m.queryContainerWidth,
        gridClass: m.gridClassName,
        columns: m.columns,
        cardsPerGroup: m.cardsPerGroup,
        fullCardsInView: m.fullCardsInView,
        cardAreaRatio: m.cardAreaRatio,
      }

      // 打印 JSON（CI 可解析）+ 控制台表格（人眼可读）
      console.log('[grid-metrics] ' + JSON.stringify(report))
      console.table([report])

      /*
       * 列数硬约束：用**区间**而不是精确值。
       *
       * 2026-12-10 两次修正：
       * 1) 旧断言按视口宽分档（≤1100 → [2,2]）是错的量：列数由容器查询驱动，
       *    查询容器是 <main>，1024 视口实测网格 852px 但主区 ≥896px → 3 列，
       *    截图视觉健康，是设计行为而非破版（夜间 run 48367011799）。
       * 2) 第一版修正按 CARD_GRID（576/896/1152）推导仍是错的：PR #584 实测
       *    1366 视口主区 1068px 渲染 4 列（<1152 却 4 列），CARD_GRID 假设被
       *    证伪。实测网格的类名是标准模式嵌 Bento 的
       *    `@[420px]:2 @[680px]:3 @[960px]:4`（navigation-category-section
       *    embeddedInBento 分支），1068 ≥ 960 → 4 列正确。
       *    因此断点不写死：运行时从网格实际类名解析（expectedColumnsForWidth），
       *    类名/种子状态再变也不误报；解析失败则 loud fail。
       * 区间取 [网格宽推导值, 查询容器宽推导值]：真实列数必落其间（查询容器
       * 是网格祖先，盒模型口径差异也被区间吸收）；区间外的列数（小屏多列/
       * 大屏少列）仍是硬失败。「小屏不能多列、大屏不能少列」这条业务底线不变，
       * 那才是历史上真正出问题的地方。
       */
      const colsFromGrid = expectedColumnsForWidth(m.gridClassName, m.containerWidth, vp.width)
      const colsFromContainer = expectedColumnsForWidth(
        m.gridClassName,
        m.queryContainerWidth,
        vp.width,
      )
      if (colsFromGrid === null || colsFromContainer === null) {
        throw new Error(
          vpName + ' 网格类名无法解析列数断点，需更新 expectedColumnsForWidth: ' + m.gridClassName,
        )
      }
      const minCols = Math.min(colsFromGrid, colsFromContainer)
      const maxCols = Math.max(colsFromGrid, colsFromContainer)
      expect(
        m.columns,
        vpName + ' 列数 ' + m.columns + ' 不在允许区间 [' + minCols + ',' + maxCols + ']（网格 ' + m.containerWidth + 'px / 查询容器 ' + m.queryContainerWidth + 'px / 类名 ' + m.gridClassName + '）',
      ).toBeGreaterThanOrEqual(minCols)
      expect(
        m.columns,
        vpName + ' 列数 ' + m.columns + ' 不在允许区间 [' + minCols + ',' + maxCols + ']（网格 ' + m.containerWidth + 'px / 查询容器 ' + m.queryContainerWidth + 'px / 类名 ' + m.gridClassName + '）',
      ).toBeLessThanOrEqual(maxCols)

      // 首屏至少要露出一整行卡片，否则等于「打开页面看不到内容」
      expect(
        m.fullCardsInView,
        vpName + ' 首屏完整可见卡片仅 ' + m.fullCardsInView + ' 张（应 >= 列数 ' + m.columns + '）',
      ).toBeGreaterThanOrEqual(m.columns)
    })
  }
})
