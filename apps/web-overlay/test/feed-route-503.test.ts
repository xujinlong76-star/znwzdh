import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * feed.xml 503 行为级守卫（2026-12-26 P1，5368/5389 四旅程）。
 *
 * 背景：此前只有字符串断言（feed-last-good.test.ts），GET 三条旅程
 * 从未真跑；两处裸 catch 零日志，hub-null 与 empty-active 无从区分，
 * 冷启动无快照必 503。本文件 mock 取数/origin/落盘面，真跑 GET：
 * J1 origin 失败、J2 hub-null 无快照、J3 成功后失败（含空集子例）、
 * J4 冷启动读盘。buildSiteFeedXml 用真实现（纯函数）。
 */

const mocks = vi.hoisted(() => ({
  hubGetWithRetry: vi.fn(),
  siteOrigin: vi.fn(),
  getFileContent: vi.fn(),
  persistFeedLastGood: vi.fn(),
  loadFeedLastGood: vi.fn(),
}))

vi.mock('next/cache', () => ({ cacheLife: vi.fn(), cacheTag: vi.fn() }))
vi.mock('@/lib/server/hub', () => ({ hubGetWithRetry: mocks.hubGetWithRetry }))
vi.mock('@/lib/seo/origin', () => ({ siteOrigin: mocks.siteOrigin }))
vi.mock('@/lib/github', () => ({ getFileContent: mocks.getFileContent }))
// metadata 依赖链含 site-config-source 等，路由只用 normalizeBrandName，整面 mock 防具名导出缺失
vi.mock('@/lib/seo/metadata', () => ({ normalizeBrandName: (name: string) => name }))
vi.mock('@/lib/seo/feed-last-good-disk', () => ({
  persistFeedLastGood: mocks.persistFeedLastGood,
  loadFeedLastGood: mocks.loadFeedLastGood,
}))

const ORIGIN = 'https://www.58q8.com'
const ACTIVE_SITE = {
  id: 's1',
  slug: 's1',
  url: 'https://example.com',
  title: '示例站',
  tags: [],
  categoryId: 'c1',
  status: 'active',
}

let errorSpy: { mock: { calls: unknown[][] }; mockRestore: () => void }

function feedLogs(): Array<Record<string, unknown>> {
  return errorSpy.mock.calls
    .map((call: unknown[]) => {
      try {
        return JSON.parse(String(call[0])) as Record<string, unknown>
      } catch {
        return null
      }
    })
    .filter((entry): entry is Record<string, unknown> => entry?.event === 'feed_unavailable')
}

/** 每旅程重置模块：清单例 last-good 与日志节流表，旅程间互不串扰。 */
async function loadRoute() {
  vi.resetModules()
  return import('../src/app/feed.xml/route')
}

beforeEach(() => {
  vi.clearAllMocks()
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.siteOrigin.mockResolvedValue(ORIGIN)
  mocks.getFileContent.mockResolvedValue(null)
  mocks.persistFeedLastGood.mockResolvedValue(undefined)
  mocks.loadFeedLastGood.mockResolvedValue(null)
  mocks.hubGetWithRetry.mockResolvedValue({ hits: [{ site: ACTIVE_SITE }] })
})

afterEach(() => {
  errorSpy.mockRestore()
})

describe('feed 路由 503 四旅程', () => {
  it('J1 origin 抛错 → 503 origin 文案，不打中枢，日志 reason=origin 且不含错误 message', async () => {
    mocks.siteOrigin.mockRejectedValue(new Error('NAVHUB_SITE_URL 非法: https://secret.example'))
    const { GET } = await loadRoute()
    const res = await GET()
    expect(res.status).toBe(503)
    expect(await res.text()).toBe('feed origin unavailable')
    expect(res.headers.get('retry-after')).toBe('300')
    expect(mocks.hubGetWithRetry).not.toHaveBeenCalled()
    const logs = feedLogs()
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ reason: 'origin', hasLastGood: false, errName: 'Error' })
    expect(JSON.stringify(logs)).not.toContain('secret')
  })

  it('J1b origin 解析为空（未抛错）→ 同样 503 并留痕 reason=origin', async () => {
    mocks.siteOrigin.mockResolvedValue(null)
    const { GET } = await loadRoute()
    const res = await GET()
    expect(res.status).toBe(503)
    expect(await res.text()).toBe('feed origin unavailable')
    expect(mocks.hubGetWithRetry).not.toHaveBeenCalled()
    expect(feedLogs()[0]).toMatchObject({ reason: 'origin', hasLastGood: false })
  })

  it('J2 hub-null 且无快照 → 503 temporarily，重试档位恰调用一次，日志 hub-null', async () => {
    mocks.hubGetWithRetry.mockResolvedValue(null)
    const { GET } = await loadRoute()
    const res = await GET()
    expect(res.status).toBe(503)
    expect(await res.text()).toBe('feed temporarily unavailable')
    expect(res.headers.get('retry-after')).toBe('300')
    // 重试在 hubGetWithRetry 函数内，路由层恰调用一次；档位与 /hot 先例对齐
    expect(mocks.hubGetWithRetry).toHaveBeenCalledTimes(1)
    expect(mocks.hubGetWithRetry).toHaveBeenCalledWith('/api/rank/new?limit=50', 0, 3000, 250)
    expect(feedLogs()[0]).toMatchObject({ reason: 'hub-null', hasLastGood: false })
  })

  it('J3 成功后 hub-null → 200 旧版逐字同 + s-maxage=300；空集子例 reason=empty-active', async () => {
    const { GET } = await loadRoute()
    const ok = await GET()
    expect(ok.status).toBe(200)
    const xml = await ok.text()
    expect(xml).toContain('示例站')
    expect(ok.headers.get('cache-control')).toContain('s-maxage=3600')
    expect(mocks.persistFeedLastGood).toHaveBeenCalledWith(ORIGIN, xml)

    mocks.hubGetWithRetry.mockResolvedValue(null)
    const stale = await GET()
    expect(stale.status).toBe(200)
    expect(await stale.text()).toBe(xml)
    expect(stale.headers.get('cache-control')).toContain('s-maxage=300')
    expect(stale.headers.get('x-feed-last-good-age')).not.toBeNull()
    expect(feedLogs()[feedLogs().length - 1]).toMatchObject({ reason: 'hub-null', hasLastGood: true })

    // 取到数据但全非 active：与 hub-null 区分，仍回旧版不生成空 feed
    mocks.hubGetWithRetry.mockResolvedValue({
      hits: [{ site: { ...ACTIVE_SITE, status: 'broken' } }],
    })
    const empty = await GET()
    expect(empty.status).toBe(200)
    expect(await empty.text()).toBe(xml)
    expect(feedLogs()[feedLogs().length - 1]).toMatchObject({ reason: 'empty-active', hasLastGood: true })
  })

  it('J3b 落盘失败不拖垮成功响应', async () => {
    mocks.persistFeedLastGood.mockRejectedValue(new Error('disk full'))
    const { GET } = await loadRoute()
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('示例站')
  })

  it('J4 冷启动内存空、读盘有快照 → 200 磁盘版；读盘无快照即 J2 的 503', async () => {
    const diskXml = '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel /></rss>\n'
    mocks.hubGetWithRetry.mockResolvedValue(null)
    mocks.loadFeedLastGood.mockResolvedValue({ xml: diskXml, storedAt: Date.now() - 60_000 })
    const { GET } = await loadRoute()
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(diskXml)
    expect(res.headers.get('cache-control')).toContain('s-maxage=300')
    expect(mocks.loadFeedLastGood).toHaveBeenCalledWith(ORIGIN)
    expect(feedLogs()[0]).toMatchObject({ reason: 'hub-null', hasLastGood: true })
  })
})
