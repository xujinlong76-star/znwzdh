/**
 * hubGet 缓存读有界等待回归（2026-12-11 构建事故）：
 * 中枢地址被黑洞（TCP 连上不回包）时，不带 AbortSignal 的缓存读 fetch
 * 无限挂住，generateStaticParams/预渲染被拖到构建超时、整站构建失败
 * （.next 缺 preview-props.json，Web 启动即崩）。
 * 修复口径：缓存读用 Promise.race 界定等待（不给 fetch 加信号，
 * Cache Components 可缓存性不变），超时收敛 null 走既有降级。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

async function loadHub() {
  vi.resetModules()
  return import('@/lib/server/hub')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('raceWithTimeout：有界等待竞速语义', () => {
  it('快结算返回原值', async () => {
    const { raceWithTimeout } = await loadHub()
    await expect(raceWithTimeout(Promise.resolve(42), 1000)).resolves.toBe(42)
  })

  it('慢结算超时返回 null', async () => {
    const { raceWithTimeout } = await loadHub()
    const slow = new Promise((resolve) => setTimeout(() => resolve('late'), 200))
    await expect(raceWithTimeout(slow, 30)).resolves.toBeNull()
  })
})

describe('hubGet 缓存读：黑洞上游不得无限挂住', () => {
  it('revalidate>0 且 fetch 永不回包时，超时返回 null（不带 signal）', async () => {
    const inits: RequestInit[] = []
    vi.stubGlobal('fetch', (_input: unknown, init?: RequestInit) => {
      inits.push(init ?? {})
      return new Promise(() => {})
    })
    const { hubGet } = await loadHub()
    const started = Date.now()
    const result = await hubGet('/api/categories', 3600, 50)
    expect(result).toBeNull()
    expect(Date.now() - started).toBeLessThan(2000)
    // Cache Components 约束：缓存读不得带 AbortSignal
    expect(inits[0]?.signal).toBeUndefined()
  })

  it('revalidate>0 且上游快响应时正常返回数据', async () => {
    vi.stubGlobal('fetch', async () => {
      return {
        ok: true,
        status: 200,
        body: null,
        arrayBuffer: async () => new TextEncoder().encode(JSON.stringify({ ok: 1 })).buffer,
      } as unknown as Response
    })
    const { hubGet } = await loadHub()
    await expect(hubGet('/api/categories', 3600, 1000)).resolves.toEqual({ ok: 1 })
  })

  it('hubGetProbe 缓存读超时按 failed 降级（不误判 miss）', async () => {
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    const { hubGetProbe } = await loadHub()
    await expect(hubGetProbe('/api/sites/x', 60, 50)).resolves.toEqual({ status: 'failed' })
  })

  // 2026-12-24：hubGetProbe 旧默认 timeoutMs=0 无界，详情/OG/插件/作者/
  // 简报等调用方均未传值，中枢停滞时 RSC/ISR 无限挂住。默认须与 hubGet
  // 同为 10s 有界；显式传 0 仍可关闭（health 3s/scenes 15s 不受影响）。
  it('hubGetProbe 未传超时时默认 10s 有界（缓存读 race，不带 signal）', async () => {
    vi.useFakeTimers()
    try {
      const inits: RequestInit[] = []
      vi.stubGlobal('fetch', (_input: unknown, init?: RequestInit) => {
        inits.push(init ?? {})
        return new Promise(() => {})
      })
      const { hubGetProbe } = await loadHub()
      const pending = hubGetProbe('/api/sites/x', 60)
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(pending).resolves.toEqual({ status: 'failed' })
      expect(inits[0]?.signal).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('hubGetProbe 未传超时时实时读带 AbortSignal；显式 0 关闭', async () => {
    const inits: RequestInit[] = []
    vi.stubGlobal('fetch', async (_input: unknown, init?: RequestInit) => {
      inits.push(init ?? {})
      return {
        ok: true,
        status: 200,
        body: null,
        arrayBuffer: async () => new TextEncoder().encode(JSON.stringify({ ok: 1 })).buffer,
      } as unknown as Response
    })
    const { hubGetProbe } = await loadHub()
    await expect(hubGetProbe('/api/compare/shares/x', 0)).resolves.toEqual({
      status: 'ok',
      data: { ok: 1 },
    })
    expect(inits[0]?.signal).toBeInstanceOf(AbortSignal)
    await expect(hubGetProbe('/api/compare/shares/x', 0, 0)).resolves.toEqual({
      status: 'ok',
      data: { ok: 1 },
    })
    expect(inits[1]?.signal).toBeUndefined()
  })
})
