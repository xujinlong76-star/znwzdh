/**
 * hub-read-proxy 资源上限与清理守卫（2026-12-24 单 B）。
 *
 * 病灶：
 * ① stale 路径 Promise.race 的 setTimeout 未在 pending 结算时清除；
 * ② stale 路径在 pending 快速完成时 deadline（30s）未被清除（if (!stale) deadline.clear()）；
 * ③ stale 路径无单飞，慢上游窗口内 N 次并发会派生 N 条后台 guardedFetch 各自缓冲响应体；
 * ④ 缓存只按 text.length（UTF-16 字符数，V8 占 2 字节/字符）限单条 2M、上限 64 条，
 *    无总字节预算，理论可膨胀至 ~256MiB 堆内存（768MiB 容器占比 1/3）。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const guardedFetchMock = vi.fn()

vi.mock('@/lib/ssrf-guard', async () => {
  const actual = await vi.importActual<typeof import('@/lib/ssrf-guard')>('@/lib/ssrf-guard')
  return {
    ...actual,
    guardedFetch: (...args: unknown[]) => guardedFetchMock(...args),
  }
})

import {
  proxyHubRead,
  __resetHubReadCacheForTests,
  __getHubReadCacheStatsForTests,
} from '@/lib/hub-read-proxy'

function okJson(data: unknown): { response: Response; finalUrl: string } {
  return {
    response: new Response(JSON.stringify(data), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'max-age=60' },
    }),
    finalUrl: 'http://127.0.0.1:8787/api/sites',
  }
}

const prevStorageBaseUrl = process.env.NAVHUB_STORAGE_BASE_URL

beforeEach(() => {
  guardedFetchMock.mockReset()
  __resetHubReadCacheForTests()
  process.env.NAVHUB_STORAGE_BASE_URL = 'http://127.0.0.1:8787'
  process.env.NAVHUB_HUB_READ_FRESH_MS = '5'
  process.env.NAVHUB_HUB_READ_STALE_WAIT_MS = '5000'
  process.env.NAVHUB_HUB_TIMEOUT_MS = '15000'
})

afterEach(() => {
  delete process.env.NAVHUB_HUB_READ_FRESH_MS
  delete process.env.NAVHUB_HUB_READ_STALE_WAIT_MS
  delete process.env.NAVHUB_HUB_TIMEOUT_MS
  vi.restoreAllMocks()
})

afterAll(() => {
  if (prevStorageBaseUrl === undefined) delete process.env.NAVHUB_STORAGE_BASE_URL
  else process.env.NAVHUB_STORAGE_BASE_URL = prevStorageBaseUrl
  vi.resetModules()
})

describe('hub-read-proxy 定时器清理、stale 单飞与总字节预算', () => {
  it('stale 快速回源后清理 race 定时器与 deadline 定时器，不泄漏 Timeout 句柄', async () => {
    guardedFetchMock.mockImplementation(async () => okJson({ sites: [{ id: 's1' }] }))
    const makeReq = () => new Request('http://localhost:3000/api/sites?limit=5')
    await proxyHubRead(makeReq(), ['sites'])
    await new Promise((r) => setTimeout(r, 15))

    const countTimeouts = () =>
      process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length
    const before = countTimeouts()
    for (let i = 0; i < 15; i++) {
      await proxyHubRead(makeReq(), ['sites'])
      await new Promise((r) => setTimeout(r, 10))
    }
    const after = countTimeouts()
    expect(after - before).toBeLessThanOrEqual(0)
  })

  it('stale 窗口内 10 个并发同键请求只发起 1 次后台回源（单飞）', async () => {
    let release!: () => void
    let call = 0
    guardedFetchMock.mockImplementation(async () => {
      call++
      if (call === 1) return okJson({ sites: [{ id: 'v1' }] })
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return okJson({ sites: [{ id: 'v2' }] })
    })

    const makeReq = () => new Request('http://localhost:3000/api/sites?limit=10')
    await proxyHubRead(makeReq(), ['sites'])
    await new Promise((r) => setTimeout(r, 15))

    process.env.NAVHUB_HUB_READ_STALE_WAIT_MS = '30'
    const results = await Promise.all(
      Array.from({ length: 10 }, () => proxyHubRead(makeReq(), ['sites'])),
    )
    expect(call).toBe(2) // 1 次预热 + 1 次合并后台回源
    for (const r of results) {
      expect(r.headers.get('x-hub-cache')).toBe('stale')
    }
    release()
    await new Promise((r) => setTimeout(r, 20))
  })

  it('总字节预算封顶：写入大响应后自动淘汰旧项，estimatedBytes 不超预算', async () => {
    const bigPad = 'a'.repeat(1_800_000) // UTF-16 约 3.6MB/条
    guardedFetchMock.mockImplementation(async () => okJson({ pad: bigPad }))
    for (let i = 0; i < 16; i++) {
      await proxyHubRead(new Request(`http://localhost:3000/api/sites?page=${i}`), ['sites'])
    }
    const stats = __getHubReadCacheStatsForTests()
    expect(stats.estimatedBytes).toBeLessThanOrEqual(stats.maxTotalBytes)
    expect(stats.entries).toBeLessThan(16)
  })
})
