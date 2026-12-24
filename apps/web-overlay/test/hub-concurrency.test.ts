/**
 * hubGet 出站限并发守卫（2026-12-24，107 线规格实施）。
 *
 * 病灶：hubGet 故意不用 guardedFetch（保 Next Data Cache 的
 * next.revalidate/tags），走 undici 默认 fetch、无并发上限；#1501 单飞只封
 * 「同键」叠加，不同键（分类/计数/精选/各详情 probe/搜索词）在缓存过期
 * 再生轮次与洪峰并发再生叠加时同时涌向 api，api 越慢、孤儿越多。
 * hubGetProbe 更无单飞登记，是绕过一切上限的旁路。
 *
 * 修复口径：hub.ts 内 leader-only 信号量（默认并发 8、FIFO 队列 24、
 * 排队等待上限 2s、队满/等超时立即降级 last-good 旧值或既有 null/failed、
 * 同键拒绝冷却 1s、槽位租约 15s 防孤儿毒化）；单飞 follower 不占槽不入队；
 * probe 共用同一信号量且拒绝判 failed 不判 miss；hubGetWithRetry 对
 * 排队拒绝不重试。公开签名与 null/failed 降级语义零改动。
 *
 * 先红证据：在未改 hub.ts（main 9d280553fa）上本文件断言应红——旧代码
 * 忽略 NAVHUB_HUBGET_* env、无信号量（峰值=并发数、probe 直发、retry
 * 发第二枪、无 last-good、无租约/stats）。实施后转绿。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

async function loadHub(env: Record<string, string> = {}) {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('hubGet 限并发：信号量峰值与排队降级', () => {
  it('并发峰值不超上限：上限 3 时 20 个不同 path 峰值 ≤3 且全部拿到结果', async () => {
    let fetchCount = 0
    let active = 0
    let peak = 0
    vi.stubGlobal('fetch', async () => {
      fetchCount += 1
      active += 1
      peak = Math.max(peak, active)
      await sleep(30)
      active -= 1
      return jsonResponse({ ok: 1 })
    })
    const { hubGet } = await loadHub({ NAVHUB_HUBGET_MAX_CONCURRENCY: '3' })
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => hubGet(`/api/p${i}`, 60, 5000)),
    )
    expect(peak).toBeLessThanOrEqual(3)
    expect(fetchCount).toBe(20)
    for (const r of results) expect(r).toEqual({ ok: 1 })
  })

  it('队满/等超时降级不抛错：上限 2、队列 2、等 100ms，挂死时后 4 个快速 null 且只发 2 次 fetch', async () => {
    let fetchCount = 0
    const releases: Array<(res: Response) => void> = []
    vi.stubGlobal('fetch', (url: string) => {
      fetchCount += 1
      if (String(url).includes('/api/after')) {
        return Promise.resolve(jsonResponse({ ok: 2 }))
      }
      return new Promise<Response>((resolve) => releases.push(resolve))
    })
    const { hubGet } = await loadHub({
      NAVHUB_HUBGET_MAX_CONCURRENCY: '2',
      NAVHUB_HUBGET_QUEUE_MAX: '2',
      NAVHUB_HUBGET_QUEUE_WAIT_MS: '100',
    })
    const started = Date.now()
    const pending = Array.from({ length: 6 }, (_, i) => hubGet(`/api/h${i}`, 60, 5000))
    const degraded = await Promise.all(pending.slice(2))
    const elapsed = Date.now() - started
    // 队满 2 个立即降级、排队 2 个等满 100ms 降级：都不发 fetch、不 reject
    expect(degraded).toEqual([null, null, null, null])
    expect(elapsed).toBeLessThan(400)
    expect(fetchCount).toBe(2)
    // 释放挂死请求后槽位回收，新调用可正常取数
    for (const release of releases) release(jsonResponse({ ok: 1 }))
    await expect(Promise.all(pending.slice(0, 2))).resolves.toEqual([{ ok: 1 }, { ok: 1 }])
    await expect(hubGet('/api/after', 60, 1000)).resolves.toEqual({ ok: 2 })
    expect(fetchCount).toBe(3)
  })

  it('单飞不被限流打穿：上限 1、队列 0 时同键 20 并发只发 1 次 fetch，异键降级 null', async () => {
    let fetchCount = 0
    vi.stubGlobal('fetch', async () => {
      fetchCount += 1
      await sleep(30)
      return jsonResponse({ ok: 1 })
    })
    const { hubGet } = await loadHub({
      NAVHUB_HUBGET_MAX_CONCURRENCY: '1',
      NAVHUB_HUBGET_QUEUE_MAX: '0',
    })
    const same = Array.from({ length: 20 }, () => hubGet('/api/categories', 60, 1000))
    const other = hubGet('/api/other', 60, 1000)
    // follower 不占槽不入队：队列 0 时同键后 19 个若占槽会降级，本断言证伪该错误实现
    await expect(other).resolves.toBeNull()
    const results = await Promise.all(same)
    expect(fetchCount).toBe(1)
    for (const r of results) expect(r).toEqual({ ok: 1 })
  })
})

describe('hubGet 限并发：probe 共用信号量、retry 不放大', () => {
  it('probe 共用信号量且拒绝判 failed 不判 miss', async () => {
    let fetchCount = 0
    let release: ((res: Response) => void) | undefined
    vi.stubGlobal('fetch', () => {
      fetchCount += 1
      return new Promise<Response>((resolve) => {
        release = resolve
      })
    })
    const { hubGet, hubGetProbe } = await loadHub({
      NAVHUB_HUBGET_MAX_CONCURRENCY: '1',
      NAVHUB_HUBGET_QUEUE_MAX: '0',
    })
    const occupying = hubGet('/api/occupy', 60, 5000)
    await sleep(10)
    await expect(hubGetProbe('/api/site/x', 60, 1000)).resolves.toEqual({ status: 'failed' })
    expect(fetchCount).toBe(1)
    release?.(jsonResponse({ ok: 1 }))
    await expect(occupying).resolves.toEqual({ ok: 1 })
  })

  it('retry 对排队拒绝不重试：占满后 hubGetWithRetry 快速 null 且 fetch 总数不变', async () => {
    let fetchCount = 0
    let release: ((res: Response) => void) | undefined
    vi.stubGlobal('fetch', () => {
      fetchCount += 1
      return new Promise<Response>((resolve) => {
        release = resolve
      })
    })
    const { hubGet, hubGetWithRetry } = await loadHub({
      NAVHUB_HUBGET_MAX_CONCURRENCY: '1',
      NAVHUB_HUBGET_QUEUE_MAX: '0',
    })
    const occupying = hubGet('/api/occupy', 60, 5000)
    await sleep(10)
    const started = Date.now()
    await expect(hubGetWithRetry('/api/hot', 60, 1000, 10)).resolves.toBeNull()
    expect(Date.now() - started).toBeLessThan(300)
    expect(fetchCount).toBe(1)
    release?.(jsonResponse({ ok: 1 }))
    await expect(occupying).resolves.toEqual({ ok: 1 })
  })
})

describe('hubGet 限并发：last-good 旧值与身份隔离', () => {
  it('饱和时同 path 拿旧值；带 extraHeaders 不取旧值；probe 判 failed', async () => {
    let fetchCount = 0
    let release: ((res: Response) => void) | undefined
    vi.stubGlobal('fetch', (url: string) => {
      fetchCount += 1
      if (String(url).includes('/api/occupy')) {
        return new Promise<Response>((resolve) => {
          release = resolve
        })
      }
      return Promise.resolve(jsonResponse({ items: [1, 2] }))
    })
    const { hubGet, hubGetProbe } = await loadHub({
      NAVHUB_HUBGET_MAX_CONCURRENCY: '1',
      NAVHUB_HUBGET_QUEUE_MAX: '0',
    })
    // 先成功取数入 last-good
    await expect(hubGet('/api/categories', 60, 1000)).resolves.toEqual({ items: [1, 2] })
    expect(fetchCount).toBe(1)
    // 占满唯一槽位
    const occupying = hubGet('/api/occupy', 60, 5000)
    await sleep(10)
    // 同 path 排队拒绝 → last-good 旧值，不发 fetch
    await expect(hubGet('/api/categories', 60, 1000)).resolves.toEqual({ items: [1, 2] })
    // 身份请求绝不取旧值（防跨用户串数据）
    await expect(
      hubGet('/api/categories', 60, 1000, { 'x-identity': 'user-1' }),
    ).resolves.toBeNull()
    // probe 永不取旧值（存在性判定不许用旧数据），且不伪造 miss
    await expect(hubGetProbe('/api/categories', 60, 1000)).resolves.toEqual({
      status: 'failed',
    })
    expect(fetchCount).toBe(2)
    release?.(jsonResponse({ ok: 1 }))
    await expect(occupying).resolves.toEqual({ ok: 1 })
  })
})

describe('hubGet 限并发：槽位租约与孤儿封顶', () => {
  it('租约到期释放槽、孤儿达上限后新缓存读快速降级，实时读仍可接纳', async () => {
    let fetchCount = 0
    const releases: Array<(res: Response) => void> = []
    vi.stubGlobal('fetch', (url: string) => {
      fetchCount += 1
      if (String(url).includes('/api/live')) {
        return Promise.resolve(jsonResponse({ ok: 'live' }))
      }
      return new Promise<Response>((resolve) => releases.push(resolve))
    })
    const hub = await loadHub({
      NAVHUB_HUBGET_MAX_CONCURRENCY: '2',
      NAVHUB_HUBGET_QUEUE_MAX: '0',
      NAVHUB_HUBGET_LEASE_MS: '100',
    })
    const { hubGet } = hub
    const stats = (hub as { hubGetConcurrencyStats?: () => unknown })
      .hubGetConcurrencyStats
    expect(typeof stats).toBe('function')

    const hung = [hubGet('/api/hung-a', 60, 5000), hubGet('/api/hung-b', 60, 5000)]
    await sleep(180)
    // 租约 100ms 到期：槽已释放、2 个孤儿登记
    expect(stats?.()).toMatchObject({ active: 0, orphans: 2 })
    // 实时读自带 AbortSignal 有界，不受孤儿封顶限制
    await expect(hubGet('/api/live', 0, 1000)).resolves.toEqual({ ok: 'live' })
    // 孤儿达上限（2）：新缓存读直接降级，不再制造孤儿、不发 fetch
    const before = fetchCount
    await expect(hubGet('/api/new-cached', 60, 1000)).resolves.toBeNull()
    expect(fetchCount).toBe(before)
    // 孤儿底层结算后计数回收
    for (const release of releases) release(jsonResponse({ ok: 1 }))
    await expect(Promise.all(hung)).resolves.toEqual([{ ok: 1 }, { ok: 1 }])
    expect(stats?.()).toMatchObject({ orphans: 0 })
  })
})
