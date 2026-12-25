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
  // 网络层失败（连接重置/abort 等）没有 response 事件：不监听就会漏判，
  // 图标真加载失败只剩 naturalWidth 兜底且无失败 URL 留痕。一并计入
  // failedLocalAssets，404 与网络失败都必须真红。
  page.on('requestfailed', (r) => {
    const url = r.url()
    if (url.includes('/assets/images/logos/') || url.includes('/brand-icons/')) {
      failedLocalAssets.push(`${r.failure()?.errorText ?? 'requestfailed'} ${url}`)
    }
  })
  // 不等 networkidle（P1-2，B+C+D）：首页 235 个请求涓流批次到达
  // （115 个 lazy 图标、decision-batch、prefetch、crdt、猫挂件），
  // 负载下凑不出 500ms 静默窗，30s 超时与图标本身无关——首败截图里
  // 图标已显示，本地 /brand-icons/volcengine-2.png 200/10ms。
  // 同仓先例 home-bottom-occlusion-probe / home-cat-widget-occlusion
  // 已改 domcontentloaded + 确定性等待；本例的就绪判据就是下方
  // 三合一 poll 本身，不靠网络空闲猜页面好了没有。
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  // 渐进渲染下豆包卡可能晚到：90s 轮询三合一——滚动触发揭示 +
  // img 入 DOM + 图片真解码（complete && naturalWidth > 0），
  // 不用固定 3s。只等入 DOM 会在图标未加载完时抢跑下方断言；
  // 404/abort 时 naturalWidth 恒 0，poll 超时真红，不放行。
  let clickedSubTab = false
  await expect
    .poll(
      async () => {
        if (!clickedSubTab) {
          // 豆包大模型位于「AI 工具 / 模型与数据集」第 26 位（共 66 站），
          // 默认预览裁剪态只渲染前 N 张；先切到对应子分类标签触发全量展开。
          const subTab = page.getByRole('tab', { name: /模型与数据集/ }).first()
          if ((await subTab.count()) > 0) {
            await subTab.scrollIntoViewIfNeeded().catch(() => undefined)
            const selected = await subTab.getAttribute('aria-selected')
            if (selected !== 'true') {
              await subTab.click({ timeout: 5_000 }).catch(() => undefined)
            }
            clickedSubTab = true
          }
        }
        return page.evaluate(() => {
          const card = [...document.querySelectorAll('a,article,div')].find(
            (el) => el.children.length < 30 && (el.textContent ?? '').includes('豆包大模型'),
          )
          if (card) card.scrollIntoView({ block: 'center' })
          else window.scrollBy(0, Math.floor(window.innerHeight * 0.8))
          const img = document.querySelector('img[alt="豆包大模型 图标"]') as HTMLImageElement | null
          return !!img && img.complete && img.naturalWidth > 0
        })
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
  // 缓存命中口径（已批准）：「200 响应或缓存解码证据」。暖缓存下图标
  // 可能直接由浏览器缓存解码、不再产生 200 response 事件，此时上方
  // complete && naturalWidth > 0 + 下方 failedLocalAssets 为空即是
  // 真加载证据；冷缓存则必须见到 volcengine-2.png 的 200。
  // 404/abort 两条路都走不通：前者进 failedLocalAssets，后者
  // naturalWidth 恒 0 在 poll 处已真红。
  const sawVolcengine200 = doubaoRequests.some(
    (u) => u.startsWith('200') && u.includes('/brand-icons/volcengine-2.png'),
  )
  const cacheDecodeEvidence = doubao!.complete && doubao!.naturalWidth > 0
  expect(sawVolcengine200 || cacheDecodeEvidence).toBe(true)
  expect(failedLocalAssets).toEqual([])
})
