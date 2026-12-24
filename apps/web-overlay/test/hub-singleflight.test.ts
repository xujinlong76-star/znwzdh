/**
 * hubGet 单飞 + 孤儿封顶守卫（2026-12-24 治慢小步 3）。
 *
 * 病灶：缓存读靠 Promise.race 界定等待、底层 fetch 不带 AbortSignal，
 * race 超时后底层 fetch 成孤儿继续占 socket；降级结果 cacheLife 只有 5s，
 * api 持续慢时每轮再生再发一批孤儿，无上限叠加（见
 * verify-logs/slow-emergency-1224/maxlisteners-research.md 第 4 节）。
 * 修复口径：模块级 inflight 登记，同键并发合并为一次 fetch；race 超时
 * 不清登记，底层结算前同键调用复用同一孤儿、不新发；结算后清除。
 * 键含 path + revalidate + extraHeaders（身份头不同绝不合并，防跨用户串数据）；
 * 实时读（revalidate<=0）的 timeoutMs 是 fetch 的 AbortSignal 界，同样入键，
 * 缓存读的 timeoutMs 只是各调用方自己的 race 等待界，不入键。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

async function loadHub() {
  vi.resetModules()
  return import('@/lib/server/hub')
}

function jsonResponse(data: unknown) {
  return {
    ok: true,
    status: 200,
    body: null,
    arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(data)).buffer,
  } as unknown as Response
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('hubGet 单飞：并发同键只发一次 fetch', () => {
  it('并发 20 次同 path（缓存读）只发 1 次 fetch，全部拿到同一结果', async () => {
    let fetchCount = 0
    vi.stubGlobal('fetch', async () => {
      fetchCount += 1
      await new Promise((resolve) => setTimeout(resolve, 30))
      return jsonResponse({ ok: 1 })
    })
    const { hubGet } = await loadHub()
    const results = await Promise.all(
      Array.from({ length: 20 }, () => hubGet('/api/categories', 60, 1000)),
    )
    expect(fetchCount).toBe(1)
    for (const r of results) expect(r).toEqual({ ok: 1 })
  })

  it('不同 path 不合并', async () => {
    let fetchCount = 0
    vi.stubGlobal('fetch', async () => {
      fetchCount += 1
      await new Promise((resolve) => setTimeout(resolve, 20))
      return jsonResponse({ ok: 1 })
    })
    const { hubGet } = await loadHub()
    await Promise.all([hubGet('/api/a', 60, 1000), hubGet('/api/b', 60, 1000)])
    expect(fetchCount).toBe(2)
  })

  it('同 path 不同 revalidate / 不同 extraHeaders 不合并', async () => {
    let fetchCount = 0
    vi.stubGlobal('fetch', async () => {
      fetchCount += 1
      await new Promise((resolve) => setTimeout(resolve, 20))
      return jsonResponse({ ok: 1 })
    })
    const { hubGet } = await loadHub()
    await Promise.all([
      hubGet('/api/a', 60, 1000),
      hubGet('/api/a', 300, 1000),
      hubGet('/api/a', 60, 1000, { 'x-identity': 'user-1' }),
      hubGet('/api/a', 60, 1000, { 'x-identity': 'user-2' }),
    ])
    expect(fetchCount).toBe(4)
  })
})

describe('hubGet 孤儿封顶：race 超时后同键复用、不新发', () => {
  it('首发挂死超时后二次调用不新增 fetch；底层结算后登记清除、可再发', async () => {
    let fetchCount = 0
    let release: ((res: Response) => void) | undefined
    vi.stubGlobal('fetch', () => {
      fetchCount += 1
      if (fetchCount === 1) {
        return new Promise<Response>((resolve) => {
          release = resolve
        })
      }
      return Promise.resolve(jsonResponse({ ok: 2 }))
    })
    const { hubGet } = await loadHub()

    // 首发：底层挂死，race 30ms 超时收敛 null（既有降级语义不变）
    await expect(hubGet('/api/slow', 60, 30)).resolves.toBeNull()
    expect(fetchCount).toBe(1)

    // 二次调用（降级 5s 缓存过期后的再生）：复用同一孤儿，不新发 fetch，
    // 自己的 race 界到时同样收敛 null
    await expect(hubGet('/api/slow', 60, 30)).resolves.toBeNull()
    expect(fetchCount).toBe(1)

    // 三次调用等待界更长，期间底层结算 → 直接拿到孤儿的结果，仍不新发
    const third = hubGet('/api/slow', 60, 1000)
    release?.(jsonResponse({ ok: 1 }))
    await expect(third).resolves.toEqual({ ok: 1 })
    expect(fetchCount).toBe(1)

    // 底层已结算、登记已清除：下一次调用正常新发
    await expect(hubGet('/api/slow', 60, 1000)).resolves.toEqual({ ok: 2 })
    expect(fetchCount).toBe(2)
  })

  it('底层失败结算后登记清除，下一次调用可重试新发', async () => {
    let fetchCount = 0
    vi.stubGlobal('fetch', async () => {
      fetchCount += 1
      if (fetchCount === 1) throw new Error('conn reset')
      return jsonResponse({ ok: 1 })
    })
    const { hubGet } = await loadHub()
    await expect(hubGet('/api/flaky', 60, 1000)).resolves.toBeNull()
    await expect(hubGet('/api/flaky', 60, 1000)).resolves.toEqual({ ok: 1 })
    expect(fetchCount).toBe(2)
  })
})
