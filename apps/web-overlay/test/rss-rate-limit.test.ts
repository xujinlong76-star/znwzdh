/**
 * /api/rss 限流回归测试（R101，2026-12-05 安全审计，Low）。
 *
 * 钉住的两件事：
 *  1. 全局兜底预算：轮换伪造 X-Forwarded-For / X-Real-IP 换限流桶后，
 *     全局每分钟上限仍生效（与 weather 的 300/min 同口径，默认 300；
 *     测试用 NAVHUB_RSS_GLOBAL_MAX_PER_MIN 下调）；
 *  2. fresh=1 每 URL 冷却：同一 URL 在 60 秒内第二次带 fresh=1 时不重新
 *     抓取上游，直接复用缓存（cached:true，上游调用次数不变）。
 *
 * 路由通过 guardedFetch 出网（不经过 globalThis.fetch），测试边界只桩掉出网
 * 动作：保留真实的响应读取、SSRF URL 校验与 feed 解析，不访问真实外网。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { guardedFetch } from '@/lib/ssrf-guard'

vi.mock('@/lib/ssrf-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ssrf-guard')>()
  return { ...actual, guardedFetch: vi.fn() }
})

afterAll(() => {
  vi.resetModules()
})

const calls: string[] = []

const FEED_XML =
  '<?xml version="1.0" encoding="UTF-8"?>' +
  '<rss version="2.0"><channel><title>Test Feed</title>' +
  '<link>https://example.com/</link><description>test</description>' +
  '<item><title>Item 1</title><link>https://example.com/1</link>' +
  '<description>desc 1</description></item>' +
  '</channel></rss>'

function feedResponse(): Response {
  return new Response(FEED_XML, {
    status: 200,
    headers: { 'content-type': 'application/rss+xml' },
  })
}

/** 上游桩：只记录调用的 URL，恒回同一份合法 RSS。 */
function stubUpstream(): void {
  vi.mocked(guardedFetch).mockImplementation(async (url) => {
    calls.push(url)
    return { response: feedResponse(), finalUrl: url }
  })
}

async function getRss(
  route: { GET: (req: Request) => Promise<Response> },
  feedUrl: string,
  headers?: Record<string, string>,
  fresh = false,
) {
  const u = `http://localhost/api/rss?url=${encodeURIComponent(feedUrl)}${fresh ? '&fresh=1' : ''}`
  const res = await route.GET(new Request(u, { headers }))
  return { status: res.status, body: (await res.json()) as Record<string, any> }
}

beforeEach(() => {
  calls.length = 0
  vi.mocked(guardedFetch).mockReset()
})

afterEach(() => {
  vi.mocked(guardedFetch).mockReset()
})

describe('/api/rss 基础取数（桩上游回归锚点）', () => {
  it('合法 RSS 正常解析：200 + 1 条 + 不带 fresh 时第二次走缓存不再打上游', async () => {
    stubUpstream()
    const route = await import('../src/app/api/rss/route')
    const feedUrl = 'https://example.com/feed.xml'
    const first = await getRss(route, feedUrl, { 'x-forwarded-for': '203.0.113.9' })
    expect(first.status).toBe(200)
    expect(first.body.ok).toBe(true)
    expect(first.body.items).toHaveLength(1)
    expect(first.body.cached).toBe(false)
    expect(calls).toHaveLength(1)
    const second = await getRss(route, feedUrl, { 'x-forwarded-for': '203.0.113.9' })
    expect(second.status).toBe(200)
    expect(second.body.cached).toBe(true)
    expect(calls).toHaveLength(1)
  })
})

describe('/api/rss R101 全局兜底预算', () => {
  it('轮换伪造 XFF / X-Real-IP 换桶后，全局上限仍生效：前 5 个 200，第 6 个 429', async () => {
    try {
      process.env.NAVHUB_RSS_GLOBAL_MAX_PER_MIN = '5'
      vi.resetModules()
      const ssrfMod = await import('@/lib/ssrf-guard')
      vi.mocked(ssrfMod.guardedFetch).mockImplementation(async (url) => {
        calls.push(url)
        return { response: feedResponse(), finalUrl: url }
      })
      const freshRoute = await import('../src/app/api/rss/route')
      const statuses: number[] = []
      let blockedReason: unknown
      for (let i = 0; i < 6; i++) {
        // 每个请求换一个 feed URL（避开缓存）+ 换一个伪造 IP（换单 IP 桶），
        // 若只有单 IP 桶，6 次全都会是 200；全局桶在第 6 次必须拦住。
        const { status, body } = await getRss(
          freshRoute,
          `https://example.com/feed${i}.xml`,
          {
            'x-real-ip': `198.51.101.${i + 1}`,
            'x-forwarded-for': `203.0.114.${i + 1}`,
          },
          true,
        )
        statuses.push(status)
        if (status === 429) blockedReason = body.reason
      }
      expect(statuses).toEqual([200, 200, 200, 200, 200, 429])
      expect(blockedReason).toBe('rate_limited')
    } finally {
      delete process.env.NAVHUB_RSS_GLOBAL_MAX_PER_MIN
    }
  })
})

describe('/api/rss R101 fresh=1 每 URL 冷却', () => {
  it('同一 URL 60 秒内第二次 fresh=1 不重新抓取：cached:true，上游调用次数不变', async () => {
    vi.resetModules()
    const ssrfMod = await import('@/lib/ssrf-guard')
    vi.mocked(ssrfMod.guardedFetch).mockImplementation(async (url) => {
      calls.push(url)
      return { response: feedResponse(), finalUrl: url }
    })
    const freshRoute = await import('../src/app/api/rss/route')
    const feedUrl = 'https://example.com/cooldown-feed.xml'
    const headers = { 'x-forwarded-for': '203.0.113.77' }
    const first = await getRss(freshRoute, feedUrl, headers, true)
    expect(first.status).toBe(200)
    expect(first.body.ok).toBe(true)
    expect(first.body.cached).toBe(false)
    expect(calls).toHaveLength(1)
    // 紧接着第二次 fresh=1：冷却期内，必须复用缓存而不是再抓一次上游。
    const second = await getRss(freshRoute, feedUrl, headers, true)
    expect(second.status).toBe(200)
    expect(second.body.ok).toBe(true)
    expect(second.body.cached).toBe(true)
    expect(second.body.items).toHaveLength(1)
    expect(calls).toHaveLength(1)
  })
})
