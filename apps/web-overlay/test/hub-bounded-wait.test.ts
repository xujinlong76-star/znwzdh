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
})
