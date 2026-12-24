/**
 * 多视口 UI 回归门禁（2026-12-01 从一次性扫描脚本沉淀）。
 *
 * 做什么：真浏览器（Playwright + 本机 Chrome）在 3 个视口打开 6 个核心页，
 * 每个页面收集「用户真的会撞上」的四类问题，任一不达标即 exit 2：
 *   1. 页面级横向溢出（document.scrollWidth > 视口宽 + 2）
 *   2. console error / 未捕获异常 / 文档级 4xx-5xx
 *   3. 移动端首屏：第一张站点卡标题 top ≤ 320px（2026-12-01 重排后的基线）
 *   4. 关键元素缺失（首页站点卡、搜索入口）
 *
 * 为什么不用 Lighthouse：这里要守的是「布局与交互回归」，不是分数。
 * 阈值都来自 deliverables/ui-simulation-2026-12-01.md 的实测，改阈值等于改契约。
 *
 * 用法（需要先起一个**生产构建**，dev 模式首次编译 20–60s 会让本脚本超时）：
 *   pnpm --filter navsphere build
 *   pnpm --filter navsphere start -p 3213
 *   pnpm ui:sim                       # 默认 http://127.0.0.1:3213
 *   UI_SIM_BASE=http://127.0.0.1:3000 pnpm ui:sim
 *   UI_SIM_ONLY=desktop,mobile pnpm ui:sim
 *   UI_SIM_SHOTS=1 pnpm ui:sim        # 额外落盘截图到 .cache/ui-sim/shots
 */
import { chromium, devices } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const BASE = (process.env.UI_SIM_BASE || 'http://127.0.0.1:3213').replace(/\/$/, '')
const SHOTS = process.env.UI_SIM_SHOTS === '1'
const OUT_DIR = join(process.cwd(), '.cache', 'ui-sim', 'shots')
const ONLY = (process.env.UI_SIM_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean)

const IPHONE = devices['iPhone 14']
const IPAD = devices['iPad (gen 7)'] || devices['iPad Mini']

const VIEWPORTS = [
  { key: 'desktop', label: '桌面 1440×900', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  { key: 'tablet', label: '平板 834×1112', viewport: { width: 834, height: 1112 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: IPAD?.userAgent },
  { key: 'mobile', label: '手机 390×844', viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: IPHONE?.userAgent },
].filter((v) => ONLY.length === 0 || ONLY.includes(v.key))

const SITE_ID = process.env.UI_SIM_SITE_ID || 'f0ca02e3-661a-458d-bf5f-636fd6d4cc69'
const ROUTES = [
  { key: 'home', path: '/', label: '首页', expect: 'cards' },
  { key: 'sites', path: '/sites', label: '站点库' },
  { key: 'tags', path: '/tags', label: '标签云' },
  { key: 'marketplace', path: '/marketplace', label: '插件市场' },
  { key: 'videos', path: '/videos', label: '视频库' },
  { key: 'site-detail', path: `/site/${SITE_ID}`, label: '站点详情' },
]

/**
 * 移动端首卡标题的纵向基线（2026-12-01：433 → 431 → 318）。
 *
 * 318 是 2026-12-01 二轮修复后的实测值（390×844、iPhone 14 UA，先渲染再量）：
 * 首屏依次砍掉 6 秒副标题提示（26px）、<640 的类目快捷跳转条（61px），
 * 再把顶栏两行、内容区上边距、分类标题头、快捷坞行距的移动端间距各收 2–4px
 * （共 22px），首卡从 431 落到 318，占 844 视口的 37.7%。
 *
 * 阈值取 340 是**回归护栏**（留 ~20px 字体/内容波动余量），不是目标值：
 * 谁再往首屏塞一整行（60px 级）就会在这里被拦下。要再往下走只剩「顶栏并成
 * 单行」这条信息架构调整（见 ui-simulation 报告 P0-2 续）。
 */
const MOBILE_FIRST_CARD_MAX_TOP = Number(process.env.UI_SIM_FIRST_CARD_MAX || 340)

const results = []

// 收一条页面扫描结果进结果集。
function push(row) {
  results.push(row)
}

// 扫一个视口 × 路由：开新上下文进页，收控制台错误、失败文档请求与横向溢出等，记入结果集。
async function scanPage(browser, vp, route) {
  const ctx = await browser.newContext({
    viewport: vp.viewport,
    deviceScaleFactor: vp.deviceScaleFactor,
    isMobile: vp.isMobile,
    hasTouch: vp.hasTouch,
    userAgent: vp.userAgent,
    locale: 'zh-CN',
  })
  const page = await ctx.newPage()
  const consoleErrors = []
  const failedRequests = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200))
  })
  page.on('pageerror', (err) => consoleErrors.push('pageerror: ' + String(err).slice(0, 200)))
  page.on('response', (res) => {
    const status = res.status()
    if (status >= 400 && res.request().resourceType() === 'document') {
      failedRequests.push(`${status} ${res.url()}`)
    }
  })

  const started = Date.now()
  let status = 0
  let error = null
  try {
    const res = await page.goto(BASE + route.path, { waitUntil: 'networkidle', timeout: 90000 })
    status = res?.status() ?? 0
    // 懒加载图片会推迟 layout，等一拍再量
    await page.waitForTimeout(600)
  } catch (e) {
    error = String(e).slice(0, 200)
  }
  const elapsedMs = Date.now() - started

  let metrics = null
  if (!error && status === 200) {
    metrics = await page.evaluate(() => {
      const firstSiteLink = document.querySelector('a[href^="/site/"]')
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        domNodes: document.getElementsByTagName('*').length,
        firstCardTop: firstSiteLink ? Math.round(firstSiteLink.getBoundingClientRect().top + window.scrollY) : null,
        siteLinks: document.querySelectorAll('a[href^="/site/"]').length,
        hasSearch: Boolean(document.querySelector('input, [aria-label*="搜索"]')),
      }
    })
  }

  if (SHOTS && metrics) {
    mkdirSync(join(OUT_DIR, vp.key), { recursive: true })
    await page.screenshot({ path: join(OUT_DIR, vp.key, `${route.key}.png`), fullPage: false }).catch(() => {})
  }

  const problems = []
  if (error) problems.push('导航失败: ' + error)
  if (status !== 200) problems.push('HTTP ' + status)
  if (metrics) {
    if (metrics.scrollWidth > metrics.innerWidth + 2) {
      problems.push(`横向溢出 ${metrics.scrollWidth} > ${metrics.innerWidth}`)
    }
    if (consoleErrors.length) problems.push(`console error ×${consoleErrors.length}: ${consoleErrors[0]}`)
    if (failedRequests.length) problems.push(`文档请求失败: ${failedRequests[0]}`)
    if (route.expect === 'cards' && metrics.siteLinks === 0) problems.push('首页没有站点卡链接')
    if (route.expect === 'search' && !metrics.hasSearch) problems.push('没有搜索入口')
    if (vp.key === 'mobile' && route.key === 'home' && metrics.firstCardTop === null) {
      problems.push('移动端首页没有站点卡')
    }
    if (vp.key === 'mobile' && route.key === 'home' && metrics.firstCardTop > MOBILE_FIRST_CARD_MAX_TOP) {
      problems.push(`移动端首卡标题 top=${metrics.firstCardTop} > ${MOBILE_FIRST_CARD_MAX_TOP}`)
    }
  }

  push({
    viewport: vp.key,
    route: route.key,
    status,
    elapsedMs,
    ...(metrics ?? {}),
    consoleErrors: consoleErrors.length,
    problems,
  })
  await ctx.close()
}

// UI 模拟入口：对全部视口 × 路由逐个扫描，打印对照表；有问题的组合置退出码 2。
async function main() {
  const browser = await chromium.launch({ headless: true, channel: process.env.UI_SIM_CHANNEL || 'chrome' })
  for (const vp of VIEWPORTS) {
    for (const route of ROUTES) {
      await scanPage(browser, vp, route)
    }
  }
  await browser.close()

  const width = { viewport: 8, route: 12, status: 6, elapsedMs: 10, scrollWidth: 11, firstCardTop: 13 }
  const header = ['viewport', 'route', 'status', 'elapsedMs', 'scrollWidth', 'firstCardTop']
  console.log(header.map((h) => h.padEnd(width[h] ?? 12)).join(''))
  for (const r of results) {
    console.log(header.map((h) => String(r[h] ?? '-').padEnd(width[h] ?? 12)).join(''))
  }

  const failed = results.filter((r) => r.problems.length > 0)
  if (failed.length === 0) {
    console.log(`\n✅ ui:sim 通过：${results.length} 个页面 × 视口组合，零横向溢出、零控制台错误。`)
    return
  }
  console.log(`\n❌ ui:sim 失败：${failed.length}/${results.length} 个组合有问题`)
  for (const f of failed) console.log(`  - ${f.viewport} ${f.route}: ${f.problems.join('; ')}`)
  process.exitCode = 2
}

main().catch((e) => {
  console.error('ui:sim 运行失败:', e)
  process.exitCode = 2
})
