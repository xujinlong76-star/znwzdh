import { describe, it, expect, afterEach, vi, afterAll } from 'vitest'
import { probeVideoAvailability, sweepVideoHealth } from '../src/lib/video-deadlink-sweeper'
import type { NavigationData, NavigationSubItem } from '../src/types/navigation'

/**
 * 2026-12-05 R64/R71（W4b）：探活已改走 ssrf-guard（safeFetch/guardedFetch，
 * node:http 直连），桩全局 fetch 再也打不到出站层。这里在模块边界把守卫换成
 * 「转发当前全局 fetch」的薄壳：业务的状态判定仍按桩 Response 被测，SSRF 五道
 * 防线由 ssrf-* 测试单独覆盖。
 * 壳每次调用都读 globalThis.fetch（不用模块加载时的快照），各用例的桩才能生效；
 * 纯 { ok, json() } 桩对象（无 arrayBuffer/body）也要能拼出 SafeFetchResult.body；
 * 重定向按真实守卫口径模拟（仅 301/302/303/307/308 跟随，每跳调实际
 * isHostAllowed，不合规即抛 SsrfBlockedError）。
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

/**
 * 回归守卫：探活必须是三态（healthy / dead / unverified），且「不可判定」不删内容。
 *
 * 历史实现：
 *   catch (err) { return { healthy: false, reason: err.message } }
 *   const autoPrune = options?.autoPrune ?? true
 *   if (autoPrune && brokenIds.size > 0) { …filter 掉… }
 *
 * 后果：B 站接口抖动一次（超时/429/5xx），条目就被永久删除，且 replacementRecords
 * 永远是空数组 —— 没有任何回滚凭据。这与本仓「超时 = 不可判定」的口径直接冲突。
 */

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

function videoItem(id: string, bvid: string): NavigationSubItem {
  return {
    id,
    title: `视频 ${id}`,
    href: `https://www.bilibili.com/video/${bvid}`,
    enabled: true,
    videoConfig: {
      type: 'bilibili',
      bvid,
      healthStatus: 'healthy',
    },
  } as NavigationSubItem
}

function navData(items: NavigationSubItem[]): NavigationData {
  return {
    navigationItems: [{ id: 'cat1', title: '分类一', enabled: true, items, subCategories: [] }],
  } as NavigationData
}

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

describe('probeVideoAvailability — 三态判定', () => {
  it('超时/网络中断 → unverified（不是 dead）', async () => {
    globalThis.fetch = (async () => {
      const err = new Error('The operation was aborted')
      err.name = 'AbortError'
      throw err
    }) as unknown as typeof fetch

    const res = await probeVideoAvailability(videoItem('v1', 'BV1aaaaaaaaa'), 50)
    expect(res.state).toBe('unverified')
    expect(res.healthy).toBe(false)
    expect(res.reason).toContain('确认状态')
  })

  it('HTTP 404 → dead（平台明确说没有）', async () => {
    globalThis.fetch = (async () =>
      new Response('not found', { status: 404 })) as unknown as typeof fetch

    const res = await probeVideoAvailability(videoItem('v2', 'BV1bbbbbbbbb'))
    expect(res.state).toBe('dead')
  })

  it('HTTP 429 / 风控 412 → unverified（限流不等于视频没了）', async () => {
    for (const status of [429, 412, 503]) {
      globalThis.fetch = (async () =>
        new Response('blocked', { status })) as unknown as typeof fetch
      const res = await probeVideoAvailability(videoItem('v3', 'BV1ccccccccc'))
      expect(res.state, `HTTP ${status} 不应被判 dead`).toBe('unverified')
    }
  })

  it('B 站业务码 -404 / 62002 → dead；其它 code → unverified', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ code: -404, message: '啥都木有' }), { status: 200 })) as unknown as typeof fetch
    expect((await probeVideoAvailability(videoItem('v4', 'BV1ddddddddd'))).state).toBe('dead')

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ code: -352, message: '风控校验失败' }), { status: 200 })) as unknown as typeof fetch
    const risk = await probeVideoAvailability(videoItem('v5', 'BV1eeeeeeeee'))
    expect(risk.state).toBe('unverified')
    expect(risk.reason).toContain('风控')
  })
})

describe('sweepVideoHealth — 删除策略', () => {
  it('默认不删除任何条目（autoPrune 默认为 false）', async () => {
    const data = navData([videoItem('v1', 'BV1aaaaaaaaa')])
    const { report, updatedData } = await sweepVideoHealth(data, {
      prober: async (item) => ({
        videoId: item.id,
        title: item.title,
        platform: 'bilibili',
        healthy: false,
        state: 'dead',
        reason: '平台确认已删除',
        latencyMs: 1,
      }),
    })

    expect(report.brokenCount).toBe(1)
    // 关键：标记了，但没删
    expect(report.prunedCount ?? 0).toBe(0)
    expect(updatedData.navigationItems[0].items?.length).toBe(1)
  })

  it('即使显式开启 autoPrune，unverified 也不进删除候选', async () => {
    const prober = async (item: NavigationSubItem) => ({
      videoId: item.id,
      title: item.title,
      platform: 'bilibili' as const,
      healthy: false,
      state: item.id === 'dead1' ? ('dead' as const) : ('unverified' as const),
      reason: 'test',
      latencyMs: 1,
    })

    const first = await sweepVideoHealth(
      navData([videoItem('dead1', 'BV1aaaaaaaaa'), videoItem('flaky1', 'BV1bbbbbbbbb')]),
      { autoPrune: true, prober }
    )
    expect(first.report.brokenCount).toBe(1)
    expect(first.report.unverifiedCount).toBe(1)

    // 跑第二轮再断言结果，而不是只看第一轮 —— 因为「删不删」的口径可能变
    // （见 video-deadlink-sweeper：删除候选现在是「连续失败达阈值」，一次失败只标记）。
    // 两种口径下最终状态一致：旧口径第一轮就删掉 dead1，第二轮只剩 flaky1 可探；
    // 新口径第二轮把 dead1 的连击数推到阈值后才删。这样本用例守的是
    // 「unverified 不该被删」这件事本身，不绑定具体阈值实现。
    const second = await sweepVideoHealth(first.updatedData, { autoPrune: true, prober })
    const remaining = second.updatedData.navigationItems[0].items ?? []
    expect(remaining.map(i => i.id)).toEqual(['flaky1'])
  })

  it('unverified 的条目会被标记 healthStatus=unverified，而不是 broken', async () => {
    const data = navData([videoItem('v1', 'BV1aaaaaaaaa')])
    await sweepVideoHealth(data, {
      prober: async (item) => ({
        videoId: item.id,
        title: item.title,
        platform: 'bilibili',
        healthy: false,
        state: 'unverified',
        reason: 'timeout',
        latencyMs: 1,
      }),
    })

    expect(data.navigationItems[0].items?.[0].videoConfig?.healthStatus).toBe('unverified')
  })
})
