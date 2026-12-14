import { describe, it, expect, vi } from 'vitest'
import { probeSiteLatency } from '../src/lib/site-ping'

describe('Site Reachability & Latency Prober', () => {
  it('应拒绝非 http/https 协议 URL', async () => {
    const res = await probeSiteLatency('javascript:alert(1)')
    expect(res.reachable).toBe(false)
    expect(res.quality).toBe('unreachable')
    expect(res.error).toBe('URL 格式错误')
  })

  it('正常响应时应返回毫秒延迟与对应评级', async () => {
    // 模拟 fetch 成功
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockImplementation(() => {
      return Promise.resolve(new Response('ok'))
    })

    try {
      const res = await probeSiteLatency('https://example.com')
      expect(res.reachable).toBe(true)
      expect(typeof res.latencyMs).toBe('number')
      expect(['fast', 'normal']).toContain(res.quality)
      expect(res.label).toContain('ms')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('超时被 abort 时应返回连接超时错误', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockImplementation((_url, options) => {
      return new Promise((_resolve, reject) => {
        const signal = options?.signal
        if (signal) {
          signal.addEventListener('abort', () => {
            const err = new Error('The operation was aborted')
            err.name = 'AbortError'
            reject(err)
          })
        }
      })
    })

    try {
      const res = await probeSiteLatency('https://slow-site.com', 50)
      expect(res.reachable).toBe(false)
      expect(res.quality).toBe('unreachable')
      expect(res.label).toContain('超时')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('浏览器环境下 fetch 被 CSP/CORP 拦截但 Image 探针成功时，仍应准确判为可达', async () => {
    const originalWindow = globalThis.window
    const originalImage = globalThis.Image
    const originalFetch = globalThis.fetch

    globalThis.window = {} as unknown as Window & typeof globalThis
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    class FakeImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      referrerPolicy = ''
      set src(_v: string) {
        if (!_v) return
        setTimeout(() => this.onload?.(), 12)
      }
    }
    globalThis.Image = FakeImage as unknown as typeof Image

    try {
      const res = await probeSiteLatency('https://www.coze.cn/', 500)
      expect(res.reachable).toBe(true)
      expect(typeof res.latencyMs).toBe('number')
      expect(res.label).toContain('ms')
    } finally {
      globalThis.window = originalWindow
      globalThis.Image = originalImage
      globalThis.fetch = originalFetch
    }
  })

  it('SPA 站点 favicon 返回 200 HTML 触发 onerror 但 PerformanceResourceTiming 有真实往返时，判为可达', async () => {
    const originalWindow = globalThis.window
    const originalImage = globalThis.Image
    const originalFetch = globalThis.fetch
    const originalGetEntries = performance.getEntriesByName

    globalThis.window = {} as unknown as Window & typeof globalThis
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    class FakeImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      referrerPolicy = ''
      set src(_v: string) {
        if (!_v) return
        setTimeout(() => this.onerror?.(), 20)
      }
    }
    globalThis.Image = FakeImage as unknown as typeof Image
    performance.getEntriesByName = vi.fn().mockReturnValue([{ responseEnd: 120, duration: 48 }])

    try {
      const res = await probeSiteLatency('https://www.coze.cn/', 500)
      expect(res.reachable).toBe(true)
      expect(res.latencyMs).toBe(48)
    } finally {
      globalThis.window = originalWindow
      globalThis.Image = originalImage
      globalThis.fetch = originalFetch
      performance.getEntriesByName = originalGetEntries
    }
  })

  it('双通道均遭浏览器策略瞬时拦截时，诚实返回 restricted 而非误报「网络不可达」', async () => {
    const originalWindow = globalThis.window
    const originalImage = globalThis.Image
    const originalFetch = globalThis.fetch
    const originalGetEntries = performance.getEntriesByName

    globalThis.window = {} as unknown as Window & typeof globalThis
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    class FakeImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      referrerPolicy = ''
      set src(_v: string) {
        if (!_v) return
        this.onerror?.()
      }
    }
    globalThis.Image = FakeImage as unknown as typeof Image
    performance.getEntriesByName = vi.fn().mockReturnValue([])

    try {
      const res = await probeSiteLatency('https://strict-corp.example/', 500)
      expect(res.reachable).toBe(false)
      expect(res.quality).toBe('restricted')
      expect(res.label).toContain('策略限制')
      expect(res.label).not.toContain('网络不可达')
    } finally {
      globalThis.window = originalWindow
      globalThis.Image = originalImage
      globalThis.fetch = originalFetch
      performance.getEntriesByName = originalGetEntries
    }
  })

  it('Image 通道真实网络失败（>=25ms 且无 ResourceTiming）时，即使 fetch 被 CSP 拦截仍应判为网络不可达', async () => {
    const originalWindow = globalThis.window
    const originalImage = globalThis.Image
    const originalFetch = globalThis.fetch
    const originalGetEntries = performance.getEntriesByName

    globalThis.window = {} as unknown as Window & typeof globalThis
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    class FakeImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      referrerPolicy = ''
      set src(_v: string) {
        if (!_v) return
        setTimeout(() => this.onerror?.(), 45)
      }
    }
    globalThis.Image = FakeImage as unknown as typeof Image
    performance.getEntriesByName = vi.fn().mockReturnValue([])

    try {
      const res = await probeSiteLatency('https://nxdomain-dead.invalid/', 500)
      expect(res.reachable).toBe(false)
      expect(res.quality).toBe('unreachable')
      expect(res.label).toContain('不可达')
    } finally {
      globalThis.window = originalWindow
      globalThis.Image = originalImage
      globalThis.fetch = originalFetch
      performance.getEntriesByName = originalGetEntries
    }
  })
})
