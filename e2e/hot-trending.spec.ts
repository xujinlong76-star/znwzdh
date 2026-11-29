/**
 * /hot 全网热榜“有数据换榜”E2E（2026-11-29 真实热榜轮收尾，E3）。
 *
 * 播种方案（W2 底稿定稿）：只 mock 传输层——page.route 拦截浏览器侧
 * 唯一取数口 /api/hub/hotlist。真实接口在 E2E 里恒为空
 * （NAVHUB_JOBS_ENABLED=0、E2E 库每轮清空），不走真实接口、不写 DB。
 * SSR 首帧仍走真实空库（诚实空态），30 秒客户端轮询的真实链路保留，
 * mock 只换数据不换行为。
 *
 * fixture 形状复用 apps/web-overlay/test/hot-client-polling.test.ts:49
 * 的 hotlist() 工厂（generatedAt + sources）；每份 5 个有数据主源
 * （微博/百度/头条/抖音/B站，各 3 条）+ 知乎空源 + 快手未覆盖。
 * 知乎 E2E 默认无密钥恒为空：断言写“5 源有数据 + 知乎空”，
 * 不断言 6 源满榜。
 */
import { test, expect, type Page } from '@playwright/test'

interface HotlistItem {
  rank: number
  title: string
  url: string
  hotValue: number | null
  hotLabel: string | null
}

interface HotlistSource {
  id: string
  name: string
  homeUrl: string
  status: 'ok' | 'stale' | 'empty'
  fetchedAt: number | null
  items: HotlistItem[]
}

interface HubHotlist {
  ok: true
  generatedAt: number | null
  sources: HotlistSource[]
  uncovered: Array<{ id: string; name: string; homeUrl: string; reason: string }>
}

/** 快手未覆盖原因：原文照抄 apps/api/src/hotlist/sources.ts 注册表。 */
const KUAISHOU_REASON =
  '快手无官方公开热榜接口、无免登录取数路径：官网为前端渲染、GraphQL 需会话凭据，2026-11-11 实测连接失败；2026-11-12 复核仍无官方开放接口，只有付费第三方聚合（SandBase / TikHub / Scavio，按调用约 $0.001–0.002/次、需另购 key），未接入——暂未覆盖，等官方开放接口再补'

const SOURCE_DEFS = [
  { id: 'weibo', name: '微博热搜', homeUrl: 'https://s.weibo.com/top/summary' },
  { id: 'baidu', name: '百度热搜', homeUrl: 'https://top.baidu.com/board?tab=realtime' },
  { id: 'toutiao', name: '今日头条热榜', homeUrl: 'https://www.toutiao.com/hot-board/all/' },
  { id: 'douyin', name: '抖音热榜', homeUrl: 'https://www.douyin.com/hot' },
  { id: 'bilibili', name: 'B站热搜', homeUrl: 'https://www.bilibili.com/v/popular/rank/all' },
] as const

const SOURCE_SHORT: Record<string, string> = {
  weibo: '微博',
  baidu: '百度',
  toutiao: '头条',
  douyin: '抖音',
  bilibili: 'B站',
}

/**
 * 造一份榜单：tag 区分 A/B 两榜（标题可区分），generatedAt 由调用方定。
 * 每主源 3 条（15 条整榜），不必 50 条——50 条只测计数，不测换榜。
 * B 榜 generatedAt 取 A + 1 小时：“更新于”时钟随之变化，且不触发
 * 60 分钟过期横幅（B 的时间戳在未来，龄为负）。
 */
function hotlist(tag: 'A' | 'B', generatedAt: number): HubHotlist {
  return {
    ok: true,
    generatedAt,
    sources: [
      ...SOURCE_DEFS.map((def) => ({
        id: def.id,
        name: def.name,
        homeUrl: def.homeUrl,
        status: 'ok' as const,
        fetchedAt: generatedAt,
        items: [1, 2, 3].map((n) => ({
          rank: n,
          title: `${tag}-${SOURCE_SHORT[def.id]}-热词-0${n}`,
          url: `${def.homeUrl}#e2e-${tag}-${def.id}-${n}`,
          hotValue: def.id === 'weibo' ? 100 : null,
          hotLabel: null,
        })),
      })),
      {
        id: 'zhihu',
        name: '知乎热榜',
        homeUrl: 'https://www.zhihu.com/hot',
        status: 'empty' as const,
        fetchedAt: null,
        items: [],
      },
    ],
    uncovered: [
      {
        id: 'kuaishou',
        name: '快手热榜',
        homeUrl: 'https://www.kuaishou.com/?isHome=1',
        reason: KUAISHOU_REASON,
      },
    ],
  }
}

/** 只 mock 浏览器侧取数口；SSR 首帧（服务端直连中枢）不受影响。 */
async function mockHotlist(page: Page, handler: (call: number) => HubHotlist) {
  let calls = 0
  await page.route('**/api/hub/hotlist', async (route) => {
    calls += 1
    await route.fulfill({ json: handler(calls) })
  })
}

test.describe('/hot 全网热榜：有数据换榜', () => {
  test('轮询接管空态出首榜：SSR 诚实空态 → 首个 30 秒 tick 后出 A 榜', async ({ page }) => {
    const now = Date.now()
    const listA = hotlist('A', now)
    await mockHotlist(page, () => listA)

    await page.goto('/hot')
    // SSR 首帧走真实空库：证明 mock 没污染首帧。
    await expect(page.getByText('全网热榜还在等第一次抓取')).toBeVisible()

    // 首个 30 秒轮询 tick 后，mock 数据接管页面。
    await expect(page.getByText('A-微博-热词-01')).toBeVisible({ timeout: 45_000 })
    for (const def of SOURCE_DEFS) {
      await expect(page.locator(`section[aria-label="${def.name}"]`)).toBeVisible()
    }
    await expect(page.getByText('全网热榜 15 条')).toBeVisible()
    await expect(page.getByText(/更新于/)).toBeVisible()
  })

  test('按调用次数换 payload：A 榜 → 下一 tick 出 B 榜，时钟随之变化', async ({ page }) => {
    const now = Date.now()
    const listA = hotlist('A', now)
    const listB = hotlist('B', now + 3_600_000)
    await mockHotlist(page, (call) => (call === 1 ? listA : listB))

    await page.goto('/hot')
    await expect(page.getByText('A-微博-热词-01')).toBeVisible({ timeout: 45_000 })
    const clockA = await page.getByText(/更新于/).textContent()

    // 第二个 30 秒 tick 取回 B 榜：A 标题消失、B 标题出现、时钟变化。
    // 两 tick 约 60 秒，在 90 秒单用例上限内。
    await expect(page.getByText('B-微博-热词-01')).toBeVisible({ timeout: 45_000 })
    await expect(page.getByText('A-微博-热词-01')).toBeHidden()
    const clockB = await page.getByText(/更新于/).textContent()
    expect(clockB).not.toBe(clockA)
    await expect(page.getByText('全网热榜 15 条')).toBeVisible()
  })

  test('五源齐全 + 知乎空态 + 快手未覆盖 + 筛选不串源', async ({ page }) => {
    const now = Date.now()
    await mockHotlist(page, () => hotlist('A', now))

    await page.goto('/hot')
    await expect(page.getByText('A-微博-热词-01')).toBeVisible({ timeout: 45_000 })

    // 5 个有数据主源各有条目。
    for (const def of SOURCE_DEFS) {
      const section = page.locator(`section[aria-label="${def.name}"]`)
      await expect(section).toBeVisible()
      await expect(section.getByText(`A-${SOURCE_SHORT[def.id]}-热词-01`)).toBeVisible()
    }
    // 知乎空源：如实出空体，不静默丢弃。
    const zhihu = page.locator('section[aria-label="知乎热榜"]')
    await expect(zhihu).toBeVisible()
    await expect(zhihu.getByText('首次抓取按小时跑，跑完这里就有内容了。')).toBeVisible()
    // 快手在 uncovered 里，带原因原文。
    await expect(page.getByText('暂未覆盖的平台')).toBeVisible()
    await expect(page.getByText(/快手无官方公开热榜接口/)).toBeVisible()

    // 筛选“ A-微博”：只剩微博列有条目，其它源标题消失，不串源。
    await page.getByLabel('在全网热榜中筛选热词').fill('A-微博')
    await expect(page.getByText('A-微博-热词-01')).toBeVisible()
    await expect(page.getByText('A-百度-热词-01')).toBeHidden()
    await expect(page.getByText('A-抖音-热词-01')).toBeHidden()
    const countText = await page.getByText(/条热词/).textContent()
    expect(countText).toContain('3 / 15')
  })
})
