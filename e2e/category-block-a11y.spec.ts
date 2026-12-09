import { expect, test } from '@playwright/test'

// project 去重：逐用例 setViewportSize，单 project 覆盖四视口
test.beforeEach(async ({}, testInfo) => {
  test.skip(!['desktop-chromium'].includes(testInfo.project.name), 'project 去重');
});

import { acquireNavReadLock, ensureBaselineHome } from './helpers';
import { revealHomeSections } from './helpers'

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

/**
 * 首页分类区块回归守卫（2026-11-21）。
 *
 * 三处曾被判为 P0 的结构问题：
 *  1. 折叠态预览张数与真实列数不联动 → 4 列下 6 张 = 4+2 孤儿行；
 *  2. 子分类轨首尾各渲染一个 [全部 (N)] → 键盘 Tab 顺序里同一动作出现两次；
 *  3. 分类头小图标只有裸 title，无 Tooltip/aria-label 区分。
 *
 * 这些断言只看**可观测的结构**（data 属性 / DOM 数量 / 无障碍名），
 * 不依赖具体像素，避免布局微调就红。
 */


/** 等渐进渲染揭示完成：占位 section 从 SSR 的 2 个变多（与 card-keyboard 同一信号） */
async function waitForReveal(page: import('@playwright/test').Page) {
  // 播种单分类首页占位段 ≤2，「>2」信号永不成立：走 helpers 的滚动揭示
  // （占位清零/滚到底同样算揭示完成），再等 deferred 卡落地
  await revealHomeSections(page)
  await page.waitForFunction(
    () => document.querySelectorAll('.nav-card-deferred').length > 0,
    undefined,
    { timeout: 30_000 },
  )
}

const VIEWPORTS = [
  { width: 1024, height: 768, label: '1024×768' },
  { width: 1280, height: 800, label: '1280×800' },
  { width: 1440, height: 900, label: '1440×900' },
  { width: 1920, height: 1080, label: '1920×1080' },
]

for (const vp of VIEWPORTS) {
  test(`分类卡片数与列数联动、无孤儿行 @ ${vp.label}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: vp.width, height: vp.height })
    await page.goto('/')
    await page.waitForLoadState('networkidle')
    await revealHomeSections(page)

    // data-grid-cols 由 ResizeObserver 异步写入：必须先等它落地再断言，
    // 否则会在「列数还是 undefined」的首帧上误判成孤儿行（实测 1440/1920
    // 两个档位曾因此假红，而真实浏览器里 0 个违规分组）。
    await page.waitForFunction(
      () => {
        const grids = Array.from(document.querySelectorAll('[data-nav-grid]'))
        return grids.length > 0 && grids.every((g) => Number(g.dataset.gridCols) > 0)
      },
      undefined,
      { timeout: 60_000 },
    )

    /*
     * 2026-11-22：data-grid-cols 由 ResizeObserver 写入后，React 还要再渲染一帧
     * 才会按新列数切片卡片。只等属性写入会在中间态抓到「cols 已更新、卡片数
     * 还是旧值」的 5 卡孤儿假象——实测等一帧后同档位稳定为 6 卡（3 的整倍数）。
     * 2026-12-05：CI 负载下渐进渲染更慢，一帧不够——改为轮询到「至少一组
     * 达到预览上限且连续两次采样 counts 不变」再断言（上限 30s）。
     */
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )
    let prevSampleKey = ''
    await expect
      .poll(
        async () => {
          const sample = await page.evaluate(() => {
            const grids = Array.from(document.querySelectorAll('[data-nav-grid]')).filter(
              (g) => g.hasAttribute('data-grid-folded') && g.querySelectorAll(':scope > .nav-card-deferred').length > 0,
            )
            const cols = grids[0] ? Number(grids[0].dataset.gridCols) || 0 : 0
            const counts = grids.map((g) => g.querySelectorAll(':scope > .nav-card-deferred').length)
            return { cols, counts }
          })
          if (sample.cols <= 0) return false
          const reached = sample.counts.some((n) => n >= sample.cols * 2)
          const orphanFree = sample.counts.every((n) => n < sample.cols * 2 || n % sample.cols === 0)
          const key = `${sample.cols}|${sample.counts.join(',')}`
          const stable = key === prevSampleKey
          prevSampleKey = key
          return reached && orphanFree && stable
        },
        { timeout: 60_000 },
      )
      .toBe(true)

    const stats = await page.evaluate(() => {
      const grids = Array.from(document.querySelectorAll('[data-nav-grid]')).filter(
        (g) => g.hasAttribute('data-grid-folded') && g.querySelectorAll(':scope > .nav-card-deferred').length > 0,
      )
      const first = grids[0]
      const cols = first ? Number(first.dataset.gridCols) || 0 : 0
      const counts = grids.map((g) => g.querySelectorAll(':scope > .nav-card-deferred').length)
      return { cols, counts }
    })

    expect(stats.cols, '列数应被 ResizeObserver 写入 data-grid-cols').toBeGreaterThan(0)
    expect(stats.counts.length, '至少应有一个折叠预览的分类分组').toBeGreaterThan(0)

    // 只检查折叠预览网格；完整展开组按数据总量渲染，不应为凑整倍数丢卡。
    const previewTarget = stats.cols * 2
    for (const n of stats.counts) {
      if (n < previewTarget) continue
      expect(
        n % stats.cols,
        `${vp.label}: 列数 ${stats.cols} 下出现 ${n} 张卡（${n}+${n % stats.cols} 孤儿行）`,
      ).toBe(0)
    }
    // 守卫有效性：至少有一个分组达到预览上限，否则断言形同虚设
    expect(
      stats.counts.some((n) => n >= previewTarget),
      `${vp.label}: 没有任何分组达到预览上限 ${previewTarget}`,
    ).toBe(true)
  })
}

test('子分类轨只有一个「全部」按钮（无双渲染）', async ({ page }) => {
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await waitForReveal(page)

  const railAllCounts = await page.evaluate(() => {
    const rails = Array.from(document.querySelectorAll('[aria-label*="子分类快速切换"]'))
    return rails.map(
      (rail) =>
        Array.from(rail.querySelectorAll('button[role="tab"]')).filter((btn) =>
          btn.textContent?.trim().startsWith('全部'),
        ).length,
    )
  })

  expect(railAllCounts.length, '应有子分类轨被渲染').toBeGreaterThan(0)
  for (const n of railAllCounts) {
    // 首位那个「全部」是复位入口，条尾不应再有第二个
    expect(n, '子分类轨里出现了多个「全部」按钮').toBe(1)
  }
})

test('分类头辅助图标都有可读的无障碍名', async ({ page }) => {
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await waitForReveal(page)

  const names = await page.evaluate(() => {
    const firstCategory = document.querySelector('[data-feature-id] h2')?.closest('section') ?? document.body
    const buttons = Array.from(
      firstCategory.querySelectorAll('button[aria-label], a[aria-label]'),
    )
    return buttons
      .map((el) => el.getAttribute('aria-label')?.trim() ?? '')
      .filter((label) => label.length > 0)
  })

  // 复制链接 / 生态图谱 / 类目筛选 三类操作都应有明确动词短语
  expect(names.some((n) => n.includes('复制'))).toBe(true)
  expect(names.some((n) => n.includes('图谱'))).toBe(true)
  expect(names.some((n) => n.includes('筛选'))).toBe(true)
})
