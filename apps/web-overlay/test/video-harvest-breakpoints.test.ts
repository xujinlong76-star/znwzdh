/**
 * 采集链路断点回归锁（2026-11-14，收获修复轮）：
 * 1. WBI 拿不到 key 时不发无签名请求（直接短路，记 degraded，不浪费预算）；
 * 2. 单条解析两路（官方 view + 星之阁）都失败时直接拒绝，不返回无 stats、
 *    无分数的占位条目（占位条目带 pinned: true 会绕过入库守卫）；
 * 3. 轮换上限就是策略上限：分类满了走替换，不再无限膨胀。
 */
import { describe, expect, it, vi, beforeEach, afterEach, afterAll } from 'vitest'
import {
  harvestVideosForTopic,
  resolveVideoUrl,
  runVideoHarvestAndRotation,
} from '../src/lib/video-harvester'
import { commitFile, getFileContent, readStorageFresh } from '../src/lib/github'
import type { NavigationData, NavigationSubItem } from '../src/types/navigation'

const { mockGetWbiMixinKey } = vi.hoisted(() => ({
  mockGetWbiMixinKey: vi.fn(),
}))

vi.mock('@/lib/bilibili-wbi', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/lib/bilibili-wbi')>()
  return { ...orig, getWbiMixinKey: mockGetWbiMixinKey }
})

vi.mock('@/lib/github', () => ({
  getFileContent: vi.fn(),
  commitFile: vi.fn().mockResolvedValue({ success: true }),
  readStorageFresh: vi.fn(),
  getStorageVersionStrict: vi.fn().mockResolvedValue(1),
}))

/**
 * 2026-12-05 R71（W4b）：采集链的 view 接口与 wbi 搜索已改走 ssrf-guard 的
 * safeFetch（node:http 直连），桩全局 fetch 再也打不到出站层。这里在模块边界
 * 把守卫换成「转发当前全局 fetch」的薄壳：每次调用都读 globalThis.fetch
 * （不用模块加载时的快照），各用例的桩才能生效；断点 3 的桩返回纯
 * { ok, json() } 对象（无 arrayBuffer/body），壳要能从 json() 拼出
 * SafeFetchResult.body。SSRF 五道防线由 ssrf-* 测试单独覆盖。
 */
vi.mock('@/lib/ssrf-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ssrf-guard')>()
  type ForwardStubResponse = {
    ok: boolean
    status?: number
    headers?: Headers
    body?: { cancel?: () => Promise<void> }
    arrayBuffer?: () => Promise<ArrayBuffer>
    json?: () => Promise<unknown>
    text?: () => Promise<string>
  }
  async function forwardSafeBody(response: ForwardStubResponse): Promise<Uint8Array> {
    if (typeof response.arrayBuffer === 'function') {
      return new Uint8Array(await response.arrayBuffer())
    }
    if (typeof response.json === 'function') {
      return new TextEncoder().encode(JSON.stringify(await response.json()))
    }
    if (typeof response.text === 'function') {
      return new TextEncoder().encode(await response.text())
    }
    return new Uint8Array(0)
  }
  return {
    ...actual,
    safeFetch: async (
      rawUrl: string,
      options: { method?: string; headers?: Record<string, string>; signal?: AbortSignal } = {},
    ) => {
      const response = (await globalThis.fetch(rawUrl, {
        method: options.method,
        headers: options.headers,
        signal: options.signal,
        redirect: 'manual',
      })) as unknown as ForwardStubResponse
      return {
        ok: response.ok,
        status: response.status ?? (response.ok ? 200 : 500),
        headers: response.headers ?? new Headers(),
        body: await forwardSafeBody(response),
        finalUrl: rawUrl,
        pinnedIp: null,
        redirects: [],
      }
    },
    guardedFetch: async (
      rawUrl: string,
      options: { maxRedirects?: number; allowedHosts?: readonly string[]; signal?: AbortSignal } = {},
      init: RequestInit = {},
    ) => {
      let current = rawUrl
      const maxRedirects = options.maxRedirects ?? 3
      const signal = options.signal ?? init.signal ?? undefined
      for (let hop = 0; hop <= maxRedirects; hop++) {
        const response = (await globalThis.fetch(current, {
          ...init,
          signal,
          redirect: 'manual',
        })) as unknown as ForwardStubResponse
        if ([301, 302, 303, 307, 308].includes(response.status ?? 0)) {
          const location = response.headers?.get?.('location')
          if (!location) return { response, finalUrl: current }
          await response.body?.cancel?.().catch(() => {})
          if (hop >= maxRedirects) {
            throw new actual.SsrfBlockedError(`重定向次数超过上限 (${maxRedirects})`)
          }
          const next = new URL(location, current)
          const hopHost = next.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
          if (!actual.isHostAllowed(hopHost, options.allowedHosts)) {
            throw new actual.SsrfBlockedError(`主机 ${hopHost} 不在域名白名单内`)
          }
          current = next.toString()
          continue
        }
        return { response, finalUrl: current }
      }
      throw new actual.SsrfBlockedError(`重定向次数超过上限 (${maxRedirects})`)
    },
  }
})

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

describe('断点 1：WBI 拿不到 key 不发无签名请求', () => {
  it('记 degraded、返回空，且一次 B 站搜索请求都不发', async () => {
    mockGetWbiMixinKey.mockResolvedValue(null)
    const fetchSpy = vi.fn().mockRejectedValue(new Error('must not fetch'))
    vi.stubGlobal('fetch', fetchSpy)

    const failures: Array<{ keyword: string; reason: string }> = []
    const results = await harvestVideosForTopic(['AI'], {
      platforms: ['bilibili'],
      failures,
    })

    expect(results).toEqual([])
    expect(failures.some((f) => f.reason.includes('wbi'))).toBe(true)
    expect(failures.some((f) => f.reason.includes('不发无签名请求'))).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('断点 2：单条解析失败直接拒绝，不给占位条目', () => {
  it('官方 view 接口与星之阁都不可用时抛错', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))
    await expect(
      resolveVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD'),
    ).rejects.toThrow('解析失败')
  })
})

describe('断点 3：轮换上限就是策略上限，满了走替换', () => {
  it('分类已有 maxItems 条旧内容时，新候选替换最旧的一条而不是继续增加', async () => {
    mockGetWbiMixinKey.mockResolvedValue('0123456789abcdef0123456789abcdef')

    const stale = (bvid: string): NavigationSubItem => ({
      id: `old_${bvid}`,
      title: `旧教程 ${bvid} 2020`,
      href: `https://www.bilibili.com/video/${bvid}`,
      enabled: true,
      videoConfig: {
        type: 'bilibili',
        bvid,
        author: '旧UP',
        durationSec: 600,
        publishedAt: '2020-01-01T00:00:00.000Z',
        qualityScore: 10,
        sourceType: 'auto_trend',
        pinned: false,
        healthStatus: 'healthy',
      },
    })

    const data: NavigationData = {
      navigationItems: [
        {
          id: 'cat_test',
          title: '测试分类',
          enabled: true,
          items: [stale('BV1old000001'), stale('BV1old000002')],
          subCategories: [],
          harvestPolicy: {
            enabled: true,
            keywords: ['AI'],
            maxItems: 2,
            minDurationSec: 180,
            autoReplaceOutdated: true,
          },
        },
      ],
    }
    vi.mocked(readStorageFresh).mockResolvedValue(data)
    vi.mocked(getFileContent).mockResolvedValue(data)

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url.includes('wbi/search/type')) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                code: 0,
                data: {
                  result: [
                    {
                      bvid: 'BV1new000001',
                      title: '新教程 AI 实战',
                      description: '全新',
                      pic: '',
                      play: 120000,
                      like: 5000,
                      video_review: 300,
                      favorites: 1000,
                      duration: '10:00',
                      pubdate: Math.floor(Date.now() / 1000) - 86400,
                      aid: 123,
                      author: '新UP',
                    },
                  ],
                },
              }),
          })
        }
        return Promise.reject(new Error(`Unexpected fetch: ${url}`))
      }),
    )

    const report = await runVideoHarvestAndRotation({
      dryRun: true,
      forceKeywords: ['AI'],
      platforms: ['bilibili'],
    })

    // 旧 Math.max(maxItems, 当前条数 + 50) 下这里会是新增 +1、替换 0（库无限膨胀）；
    // 上限修成策略上限后，满了必须走替换。
    expect(report.totalAddedCount).toBe(0)
    expect(report.totalReplacedCount).toBe(1)
    expect(report.categorySummaries[0]?.replacedCount).toBe(1)
  })

  it('替换不触发缩水守卫误报：实写（dryRun=false）时替换后仍能落盘', async () => {
    mockGetWbiMixinKey.mockResolvedValue('0123456789abcdef0123456789abcdef')

    const stale = (bvid: string): NavigationSubItem => ({
      id: `old_${bvid}`,
      title: `旧教程 ${bvid} 2020`,
      href: `https://www.bilibili.com/video/${bvid}`,
      enabled: true,
      videoConfig: {
        type: 'bilibili',
        bvid,
        author: '旧UP',
        durationSec: 600,
        publishedAt: '2020-01-01T00:00:00.000Z',
        qualityScore: 10,
        sourceType: 'auto_trend',
        pinned: false,
        healthStatus: 'healthy',
      },
    })

    const data: NavigationData = {
      navigationItems: [
        {
          id: 'cat_test',
          title: '测试分类',
          enabled: true,
          items: [stale('BV1old000001'), stale('BV1old000002')],
          subCategories: [],
          harvestPolicy: {
            enabled: true,
            keywords: ['AI'],
            maxItems: 2,
            minDurationSec: 180,
            autoReplaceOutdated: true,
          },
        },
        // 填充分类：120 条已入库内容，只为把 existingExternalIds 的基数推过
        // 缩水守卫的 100 条阈值——否则小库上守卫根本不触发，测不到这个 bug。
        // 它不启用采集策略， harvest 时会被跳过，只影响集合大小。
        {
          id: 'cat_filler',
          title: '填充分类',
          enabled: true,
          items: Array.from({ length: 120 }, (_, i) => ({
            id: `fill_${i}`,
            title: `填充 ${i}`,
            href: `https://www.bilibili.com/video/BV1fill${String(i).padStart(5, '0')}`,
            enabled: true,
            videoConfig: {
              type: 'bilibili' as const,
              bvid: `BV1fill${String(i).padStart(5, '0')}`,
            },
          })),
          subCategories: [],
          harvestPolicy: { enabled: false, keywords: [] },
        },
      ],
    }
    vi.mocked(readStorageFresh).mockResolvedValue(data)
    vi.mocked(getFileContent).mockResolvedValue(data)
    const mockCommit = vi.mocked(commitFile)
    mockCommit.mockResolvedValue({ ok: true } as never)

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url.includes('wbi/search/type')) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                code: 0,
                data: {
                  result: [
                    {
                      bvid: 'BV1new000001',
                      title: '新教程 AI 实战',
                      description: '全新',
                      pic: '',
                      play: 120000,
                      like: 5000,
                      video_review: 300,
                      favorites: 1000,
                      duration: '10:00',
                      pubdate: Math.floor(Date.now() / 1000) - 86400,
                      aid: 123,
                      author: '新UP',
                    },
                  ],
                },
              }),
          })
        }
        return Promise.reject(new Error(`Unexpected fetch: ${url}`))
      }),
    )

    // 旧 bug：替换时旧 key 仍留在 existingExternalIds 里，集合大小变成
    // 初始 122 + 新增 0 + 替换 1 = 123，写盘守卫拿 123 > 写后总数 122 误报缩减抛错。
    // 修好后集合大小应为 122（1 旧出库、1 新入库），写盘正常进行。
    const report = await runVideoHarvestAndRotation({
      dryRun: false,
      forceKeywords: ['AI'],
      platforms: ['bilibili'],
    })
    expect(report.totalReplacedCount).toBe(1)
    expect(mockCommit).toHaveBeenCalled()
  })
})

describe('断点 4：非 B 站平台慢不饿死 B 站采集（第 36 轮采集修复）', () => {
  it('Dailymotion/YouTube 挂起时 B 站结果仍在预算内返回', async () => {
    mockGetWbiMixinKey.mockResolvedValue('0123456789abcdef0123456789abcdef')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url.includes('wbi/search/type')) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                code: 0,
                data: {
                  result: [
                    {
                      bvid: 'BV1fast00001',
                      title: '快教程 AI 实战',
                      description: '全新',
                      pic: '',
                      play: 120000,
                      like: 5000,
                      video_review: 300,
                      favorites: 1000,
                      duration: '10:00',
                      pubdate: Math.floor(Date.now() / 1000) - 86400,
                      aid: 123,
                      author: '新UP',
                    },
                  ],
                },
              }),
          })
        }
        // 非 B 站平台全部挂起 30 秒（模拟超时烧预算）
        return new Promise((resolve) => setTimeout(() => resolve({ ok: false, status: 504, json: () => Promise.resolve({}) }), 30_000))
      }),
    )

    const failures: Array<{ keyword: string; reason: string }> = []
    const t0 = Date.now()
    const results = await harvestVideosForTopic(['AI'], {
      platforms: ['bilibili', 'dailymotion', 'youtube'],
      totalBudgetMs: 3_000,
      failures,
    })
    const elapsed = Date.now() - t0

    expect(results.some((r) => r.href.includes('BV1fast00001'))).toBe(true)
    // 旧实现先 await 非 B 站再跑 B 站：挂起 30s 会把总耗时拖到 30s+ 且 B 站被 deadline 挡下
    expect(elapsed).toBeLessThan(15_000)
  }, 60_000)
})

describe('断点 5：B 站 -352 时刷新 wbi 密钥重试一次', () => {
  it('首次 -352 后 forceRefresh 换钥重试成功采到', async () => {
    mockGetWbiMixinKey
      .mockResolvedValueOnce('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      .mockResolvedValue('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
    let searchCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url.includes('wbi/search/type')) {
          searchCalls++
          if (searchCalls === 1) {
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ code: -352, message: '风控校验失败' }) })
          }
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                code: 0,
                data: {
                  result: [
                    {
                      bvid: 'BV1retry0001',
                      title: '重试教程 AI 实战',
                      description: '全新',
                      pic: '',
                      play: 120000,
                      like: 5000,
                      video_review: 300,
                      favorites: 1000,
                      duration: '10:00',
                      pubdate: Math.floor(Date.now() / 1000) - 86400,
                      aid: 123,
                      author: '新UP',
                    },
                  ],
                },
              }),
          })
        }
        return Promise.reject(new Error(`Unexpected fetch: ${url}`))
      }),
    )

    const failures: Array<{ keyword: string; reason: string }> = []
    const results = await harvestVideosForTopic(['AI'], { platforms: ['bilibili'], failures })

    expect(results.some((r) => r.href.includes('BV1retry0001'))).toBe(true)
    expect(mockGetWbiMixinKey).toHaveBeenCalledWith(expect.objectContaining({ forceRefresh: true }))
  })
})

describe('断点 6：指定 categoryId 时 totalCheckedCategories 只数实际处理分类', () => {
  it('两分类数据只跑一个时报告为 1', async () => {
    mockGetWbiMixinKey.mockResolvedValue('0123456789abcdef0123456789abcdef')
    const cat = (id: string) => ({
      id,
      title: `分类 ${id}`,
      enabled: true,
      items: [],
      subCategories: [],
      harvestPolicy: { enabled: true, keywords: ['AI'], maxItems: 5, minDurationSec: 180, autoReplaceOutdated: true },
    })
    const data: NavigationData = { navigationItems: [cat('cat_one'), cat('cat_two')] }
    vi.mocked(readStorageFresh).mockResolvedValue(data)
    vi.mocked(getFileContent).mockResolvedValue(data)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url.includes('wbi/search/type')) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ code: 0, data: { result: [] } }) })
        }
        return Promise.reject(new Error(`Unexpected fetch: ${url}`))
      }),
    )

    const report = await runVideoHarvestAndRotation({
      dryRun: true,
      categoryId: 'cat_one',
      platforms: ['bilibili'],
    })
    expect(report.totalCheckedCategories).toBe(1)
    expect(report.categorySummaries).toHaveLength(1)
  })
})
