import { expect, test } from '@playwright/test'
import { acquireNavReadLock, ensureBaselineHome } from './helpers';

// 回归：豆包本地图标缺失导致首页 404。
// 根因：LOCAL_LOGO_MAP 里 doubao.com / www.doubao.com 指向
// /assets/images/logos/doubao.png，但 apps/web/public/assets/images/logos/ 并无此文件
//（且覆盖层该目录被镜像排除，补文件也同步不过来）。
// 修复：豆包官方 CDN 的 64x64 PNG 放入覆盖层 public/brand-icons/doubao.png，
// 映射改指 /brand-icons/doubao.png（与 npm/pnpm/vite/vue 同例）。
// 2026-12-05 数据轮后该站更名为「豆包大模型」、图标字段改为
// /brand-icons/volcengine-2.png（文件在仓内）；断言随数据对齐，
// 意图不变：本地品牌图标真实加载且无 /assets/images/logos/ 404。

// 导航读锁：settings 单分类播种 / degrade 降级桩窗口内首页数据被改写，
// 本文件让行等待（写者恢复基线后放行），避免读到中途数据假红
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

test.use({ viewport: { width: 1920, height: 1080 } })

test('品牌图标：豆包本地图标加载成功且无本地图标 404', async ({ page }) => {
  test.setTimeout(180_000)
  const failedLocalAssets: string[] = []
  const doubaoRequests: string[] = []
  page.on('response', (r) => {
    const url = r.url()
    if ((url.includes('/assets/images/logos/') || url.includes('/brand-icons/')) && r.status() >= 400) {
      failedLocalAssets.push(`${r.status()} ${url}`)
    }
    if (url.includes('doubao') || url.includes('volcengine-2')) doubaoRequests.push(`${r.status()} ${url}`)
  })
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  // 渐进渲染下豆包卡可能晚到：轮询等图标入 DOM（滚动触发揭示），不用固定 3s
  await expect
    .poll(
      async () => {
        // 移动布局下卡片在折叠分类内：先把含「豆包大模型」的卡滚入视口触发揭示，
        // 再退回整页步进滚动（桌面端行为不变）
        await page.evaluate(() => {
          const card = [...document.querySelectorAll('a,article,div')].find(
            (el) => el.children.length < 30 && (el.textContent ?? '').includes('豆包大模型'),
          )
          if (card) card.scrollIntoView({ block: 'center' })
          else window.scrollBy(0, Math.floor(window.innerHeight * 0.8))
        })
        return page.evaluate(() => !!document.querySelector('img[alt="豆包大模型 图标"]'))
      },
      { timeout: 90_000, intervals: [1_000] },
    )
    .toBe(true)

  const doubao = await page.evaluate(() => {
    const img = document.querySelector('img[alt="豆包大模型 图标"]') as HTMLImageElement | null
    return img
      ? { src: img.getAttribute('src'), currentSrc: img.currentSrc, naturalWidth: img.naturalWidth, complete: img.complete }
      : null
  })
  expect(doubao, '应渲染豆包卡片图标').not.toBeNull()
  expect(doubao!.src).toBe('/brand-icons/volcengine-2.png')
  expect(doubao!.complete).toBe(true)
  expect(doubao!.naturalWidth).toBeGreaterThan(0)
  expect(doubaoRequests.some((u) => u.includes('/assets/images/logos/doubao.png'))).toBe(false)
  expect(doubaoRequests.some((u) => u.startsWith('200') && u.includes('/brand-icons/volcengine-2.png'))).toBe(true)
  expect(failedLocalAssets).toEqual([])
})
