import { afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  afterAll } from 'vitest'

const { safeFetchMock } = vi.hoisted(() => ({
  safeFetchMock: vi.fn(),
}))

vi.mock('@/lib/ssrf-guard', async () => {
  const actual = await vi.importActual<typeof import('../src/lib/ssrf-guard')>('../src/lib/ssrf-guard')
  return {
    ...actual,
    safeFetch: safeFetchMock,
  }
})

vi.mock('@/lib/github', () => ({
  getFileContent: vi.fn(),
  commitFile: vi.fn(),
}))

import {
  getBiliSessionCookie,
  invalidateWbiCache,
  resetWbiCacheForTest,
} from '../src/lib/bilibili-wbi'
import { harvestVideosForTopic } from '../src/lib/video-harvester'

function jsonResp(payload: unknown) {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    body: new TextEncoder().encode(JSON.stringify(payload)),
    finalUrl: 'https://api.bilibili.com/',
  }
}

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

describe('B 站匿名 buvid3 缓存与 -352 风控自动刷新重试', () => {
  const origCookie = process.env.NAVHUB_BILI_COOKIE

  beforeEach(() => {
    vi.clearAllMocks()
    resetWbiCacheForTest()
    delete process.env.NAVHUB_BILI_COOKIE
  })

  afterEach(() => {
    if (origCookie === undefined) delete process.env.NAVHUB_BILI_COOKIE
    else process.env.NAVHUB_BILI_COOKIE = origCookie
  })

  it('优先使用环境变量 NAVHUB_BILI_COOKIE 且不请求 spi 接口', async () => {
    process.env.NAVHUB_BILI_COOKIE = 'buvid3=ENV-B3; SESSDATA=abc'
    const cookie = await getBiliSessionCookie()
    expect(cookie).toBe('buvid3=ENV-B3; SESSDATA=abc')
    expect(safeFetchMock).not.toHaveBeenCalled()
  })

  it('未配置 env 时从 /x/frontend/finger/spi 拉取并缓存 buvid3/buvid4，invalidateWbiCache 后重拉', async () => {
    safeFetchMock.mockResolvedValueOnce(jsonResp({ code: 0, data: { b_3: 'B3-FIRST', b_4: 'B4-FIRST' } }))
    const c1 = await getBiliSessionCookie()
    expect(c1).toBe('buvid3=B3-FIRST; buvid4=B4-FIRST')
    expect(safeFetchMock).toHaveBeenCalledTimes(1)
    expect(safeFetchMock.mock.calls[0]?.[1]).toMatchObject({
      allowedHosts: ['api.bilibili.com'],
      allowBenchmarkNet: true,
    })

    // 命中缓存
    const c2 = await getBiliSessionCookie()
    expect(c2).toBe('buvid3=B3-FIRST; buvid4=B4-FIRST')
    expect(safeFetchMock).toHaveBeenCalledTimes(1)

    // 主动失效后重新拉取
    invalidateWbiCache()
    safeFetchMock.mockResolvedValueOnce(jsonResp({ code: 0, data: { b_3: 'B3-SECOND', b_4: 'B4-SECOND' } }))
    const c3 = await getBiliSessionCookie()
    expect(c3).toBe('buvid3=B3-SECOND; buvid4=B4-SECOND')
    expect(safeFetchMock).toHaveBeenCalledTimes(2)
  })

  it('搜索首跳遇 code=-352 时自动失效缓存、重拉 WBI 与 buvid3 并重试 1 次成功入库', async () => {
    let navCalls = 0
    let spiCalls = 0
    let searchCalls = 0

    safeFetchMock.mockImplementation(async (url: string, init?: { headers?: Record<string, string> }) => {
      if (url.includes('/x/web-interface/nav')) {
        navCalls++
        return jsonResp({
          code: 0,
          data: {
            wbi_img: {
              img_url: `https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077${navCalls}.png`,
              sub_url: `https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac4${navCalls}.png`,
            },
          },
        })
      }
      if (url.includes('/x/frontend/finger/spi')) {
        spiCalls++
        return jsonResp({ code: 0, data: { b_3: `B3-${spiCalls}`, b_4: `B4-${spiCalls}` } })
      }
      if (url.includes('/x/web-interface/wbi/search/type')) {
        searchCalls++
        if (searchCalls === 1) {
          expect(init?.headers?.Cookie).toBe('buvid3=B3-1; buvid4=B4-1')
          return jsonResp({ code: -352, message: '风控校验失败' })
        }
        expect(init?.headers?.Cookie).toBe('buvid3=B3-2; buvid4=B4-2')
        return jsonResp({
          code: 0,
          data: {
            result: [
              {
                bvid: 'BV1RetrySuccess99',
                aid: 123456,
                title: 'Next.js <em>完整实战</em>教程',
                description: '系统讲解 App Router 与工程架构',
                pic: '//i0.hdslb.com/cover.jpg',
                author: '资深前端',
                mid: 42,
                duration: '24:30',
                play: 150000,
                like: 8500,
                video_review: 600,
                favorites: 9200,
                pubdate: Math.floor(Date.now() / 1000) - 86400,
              },
            ],
          },
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const failures: Array<{ keyword: string; reason: string }> = []
    const videos = await harvestVideosForTopic(['Next.js'], {
      platforms: ['bilibili'],
      minDurationSec: 180,
      limitPerKeyword: 3,
      failures,
    })

    expect(navCalls).toBe(2)
    expect(spiCalls).toBe(2)
    expect(searchCalls).toBe(2)
    expect(failures).toEqual([])
    expect(videos).toHaveLength(1)
    expect(videos[0]?.videoConfig?.bvid).toBe('BV1RetrySuccess99')
  })
})
