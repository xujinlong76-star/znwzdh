/**
 * hubGetProbe 单飞 + 孤儿封顶守卫（2026-12-24 单 B）。
 *
 * 病灶：治慢小步 3（ae0bc55db）仅给 hubGet 补了 inflight 单飞登记，
 * 同文件的 hubGetProbe（被 site/[id]、plugin-detail、plugin-author、brief、scenes
 * 调用）在 revalidate > 0 && timeoutMs > 0 时仍靠无信号 race，超时后重复调用叠加孤儿 fetch。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

async function loadHub() {
  vi.resetModules()
  return import('@/lib/server/hub')
}

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: null,
    arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(data)).buffer,
  } as unknown as Response
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('hubGetProbe 单飞与孤儿封顶', () => {
  it('并发 20 次同 path（缓存读）只发 1 次 fetch', async () => {
    let fetchCount = 0
    vi.stubGlobal('fetch', async () => {
      fetchCount += 1
      await new Promise((resolve) => setTimeout(resolve, 30))
      return jsonResponse({ id: 'site-1' })
    })
    const { hubGetProbe } = await loadHub()
    const results = await Promise.all(
      Array.from({ length: 20 }, () => hubGetProbe('/api/sites/site-1', 60, 1000)),
    )
    expect(fetchCount).toBe(1)
    for (const r of results) expect(r).toEqual({ status: 'ok', data: { id: 'site-1' } })
  })

  it('不同 path 或不同 revalidate 不合并', async () => {
    let fetchCount = 0
    vi.stubGlobal('fetch', async () => {
      fetchCount += 1
      await new Promise((resolve) => setTimeout(resolve, 20))
      return jsonResponse({ ok: 1 })
    })
    const { hubGetProbe } = await loadHub()
    await Promise.all([
      hubGetProbe('/api/sites/a', 60, 1000),
      hubGetProbe('/api/sites/b', 60, 1000),
      hubGetProbe('/api/sites/a', 300, 1000),
    ])
    expect(fetchCount).toBe(3)
  })

  it('首发挂死超时后二次调用复用同一在途请求不新发；结算后清除登记可再发', async () => {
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
    const { hubGetProbe } = await loadHub()

    await expect(hubGetProbe('/api/scenes/slow', 60, 30)).resolves.toEqual({ status: 'failed' })
    expect(fetchCount).toBe(1)

    await expect(hubGetProbe('/api/scenes/slow', 60, 30)).resolves.toEqual({ status: 'failed' })
    expect(fetchCount).toBe(1)

    const third = hubGetProbe('/api/scenes/slow', 60, 1000)
    release?.(jsonResponse({ ok: 1 }))
    await expect(third).resolves.toEqual({ status: 'ok', data: { ok: 1 } })
    expect(fetchCount).toBe(1)

    await expect(hubGetProbe('/api/scenes/slow', 60, 1000)).resolves.toEqual({
      status: 'ok',
      data: { ok: 2 },
    })
    expect(fetchCount).toBe(2)
  })

  it('404（miss）结算后清除登记，下一次调用正常新发', async () => {
    let fetchCount = 0
    vi.stubGlobal('fetch', async () => {
      fetchCount += 1
      return jsonResponse({}, fetchCount === 1 ? 404 : 200)
    })
    const { hubGetProbe } = await loadHub()
    await expect(hubGetProbe('/api/sites/maybe', 60, 1000)).resolves.toEqual({ status: 'miss' })
    await expect(hubGetProbe('/api/sites/maybe', 60, 1000)).resolves.toEqual({
      status: 'ok',
      data: {},
    })
    expect(fetchCount).toBe(2)
  })
})
