/**
 * /hot 全网热榜客户端轮询（2026-11-29）定向测试。
 *
 * 由 2026-11-28 polling 分支（fix/hot-client-polling-2026-11-28）的
 * hot-client-polling.test.ts 适配而来：取数一路从 fetchTrendingMeta
 * 换成 fetchHotlist，调度语义一字不动——
 * 测 lib/hot-polling.ts 的纯调度逻辑（定时器 / 可见性 / 监听全注入，
 * 假时钟 + 假可见性，不依赖 jsdom；仓库 vitest 是 node 环境）：
 *  - 可见时每 30 秒轮询一次，成功换榜（含 generatedAt 一起换）
 *  - 挂载时不立即取（首帧是 SSR 数据）；回前台立刻补一次
 *  - 切后台停轮询；停止后不再取、不再响应可见性变化
 *  - 失败（degrade 兜底 null / 抛错）旧榜不动、不弹错，下次继续轮询
 *  - 在途请求不叠加
 * 另有两层源码守卫：hot-view.tsx 真的把浏览器 API 接进轮询、
 * page.tsx revalidate 为 300（服务端与 loadHotlist 默认值对齐）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  HOT_HOTLIST_POLL_MS,
  startHotlistPoller,
  type HotlistPollerDeps,
} from '../src/lib/hot-polling'
import type { HubHotlist } from '../src/lib/server/brief'

const HERE = dirname(fileURLToPath(import.meta.url))
/**
 * 源码守卫读 overlay 源文件。本文件以 apps/web-overlay/test 运行
 * 时 HERE 的上一级就是 overlay；以 apps/web/test 镜像运行时，
 * 上一级是 apps/web，需再上一级进 web-overlay。两处都试，取先命中的。
 */
const readSrc = (rel: string) => {
  const candidates = [
    join(HERE, '..', rel),
    join(HERE, '..', '..', 'web-overlay', rel),
  ]
  for (const p of candidates) {
    try {
      return readFileSync(p, 'utf8')
    } catch {
      // 不是该位置，试下一个
    }
  }
  throw new Error(`源码守卫找不到文件：${rel}`)
}

const hotlist = (generatedAt: number | null = 1700000000000): HubHotlist => ({
  ok: true,
  generatedAt,
  sources: [
    {
      id: 'weibo',
      name: '微博',
      homeUrl: 'https://weibo.com/',
      status: 'ok',
      fetchedAt: 1700000000000,
      items: [{ rank: 1, title: '热词 A', url: 'https://weibo.com/a', hotValue: 100, hotLabel: null }],
    },
  ],
  uncovered: [],
})

/** 假时钟 + 假可见性 + 假 fetch 的完整 harness。 */
function harness(opts: { visible?: boolean; intervalMs?: number } = {}) {
  let visible = opts.visible ?? true
  const listeners = new Set<() => void>()
  let timerFn: (() => void) | null = null
  let timerMs: number | null = null
  let timerId = 0
  const activeTimers = new Set<number>()
  const fetchCalls: Array<{ degraded: boolean }> = []
  let fetchImpl: (onDegraded: (e: unknown) => void) => Promise<HubHotlist | null> = async () =>
    hotlist()
  const updates: HubHotlist[] = []

  const deps: HotlistPollerDeps = {
    fetchHotlist: (onDegraded) => {
      const call = { degraded: false }
      fetchCalls.push(call)
      return fetchImpl((e) => {
        call.degraded = true
        onDegraded(e)
      })
    },
    onUpdate: (h) => {
      updates.push(h)
    },
    isVisible: () => visible,
    addVisibilityListener: (fn) => {
      listeners.add(fn)
    },
    removeVisibilityListener: (fn) => {
      listeners.delete(fn)
    },
    setIntervalFn: (fn, ms) => {
      timerFn = fn
      timerMs = ms
      const id = ++timerId
      activeTimers.add(id)
      return id
    },
    clearIntervalFn: (id) => {
      activeTimers.delete(id as number)
      if (activeTimers.size === 0) timerFn = null
    },
    intervalMs: opts.intervalMs,
  }
  return {
    deps,
    fetchCalls,
    updates,
    listeners,
    activeTimers,
    get timerMs() {
      return timerMs
    },
    setFetchImpl: (impl: typeof fetchImpl) => {
      fetchImpl = impl
    },
    /** 手动触发 interval 回调（假时钟的一次 tick）。 */
    tick: () => {
      timerFn?.()
    },
    /** 切换可见性并触发已订阅的监听。 */
    setVisible: (next: boolean) => {
      visible = next
      for (const fn of [...listeners]) fn()
    },
    flush: () => vi.waitFor(() => expect(fetchCalls.length).toBeGreaterThan(0)),
  }
}

const flushMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

describe('HOT_HOTLIST_POLL_MS', () => {
  it('轮询间隔为 30 秒（方案 C 定稿，真实热榜轮沿用）', () => {
    expect(HOT_HOTLIST_POLL_MS).toBe(30_000)
  })
})

describe('startHotlistPoller', () => {
  it('可见时挂载不立即取，30 秒 tick 取一次、成功换榜（含 generatedAt）', async () => {
    const h = harness()
    const stop = startHotlistPoller(h.deps)
    expect(h.fetchCalls).toHaveLength(0)
    expect(h.timerMs).toBe(30_000)
    h.tick()
    await flushMicrotasks()
    expect(h.fetchCalls).toHaveLength(1)
    expect(h.updates).toHaveLength(1)
    expect(h.updates[0].sources[0].items[0].title).toBe('热词 A')
    expect(h.updates[0].generatedAt).toBe(1700000000000)
    stop()
  })

  it('切后台停轮询（清 interval），回前台立刻补一次并续轮询', async () => {
    const h = harness()
    const stop = startHotlistPoller(h.deps)
    h.setVisible(false)
    expect(h.activeTimers.size).toBe(0)
    h.tick()
    await flushMicrotasks()
    expect(h.fetchCalls).toHaveLength(0)
    h.setVisible(true)
    await flushMicrotasks()
    expect(h.fetchCalls).toHaveLength(1)
    expect(h.activeTimers.size).toBe(1)
    h.tick()
    await flushMicrotasks()
    expect(h.fetchCalls).toHaveLength(2)
    stop()
  })

  it('挂载时在后台不启动 interval；回前台才启动', async () => {
    const h = harness({ visible: false })
    const stop = startHotlistPoller(h.deps)
    expect(h.activeTimers.size).toBe(0)
    expect(h.fetchCalls).toHaveLength(0)
    h.setVisible(true)
    await flushMicrotasks()
    expect(h.fetchCalls).toHaveLength(1)
    expect(h.activeTimers.size).toBe(1)
    stop()
  })

  it('失败（degrade 兜底 null）旧榜不动、不抛错，下次 tick 继续轮询', async () => {
    const h = harness()
    h.setFetchImpl(async (onDegraded) => {
      onDegraded(new Error('hub down'))
      return null
    })
    const stop = startHotlistPoller(h.deps)
    h.tick()
    await flushMicrotasks()
    expect(h.fetchCalls).toHaveLength(1)
    expect(h.fetchCalls[0].degraded).toBe(true)
    expect(h.updates).toHaveLength(0)
    h.tick()
    await flushMicrotasks()
    expect(h.fetchCalls).toHaveLength(2)
    stop()
  })

  it('fetch 抛错也静默，旧榜不动，下次继续轮询', async () => {
    const h = harness()
    h.setFetchImpl(async () => {
      throw new Error('network down')
    })
    const stop = startHotlistPoller(h.deps)
    h.tick()
    await flushMicrotasks()
    expect(h.fetchCalls).toHaveLength(1)
    expect(h.updates).toHaveLength(0)
    h.tick()
    await flushMicrotasks()
    expect(h.fetchCalls).toHaveLength(2)
    stop()
  })

  it('请求在途时下一 tick 不叠加；完成后恢复', async () => {
    const h = harness()
    let release!: (m: HubHotlist) => void
    h.setFetchImpl(
      () =>
        new Promise<HubHotlist>((resolve) => {
          release = resolve
        }),
    )
    const stop = startHotlistPoller(h.deps)
    h.tick()
    h.tick()
    expect(h.fetchCalls).toHaveLength(1)
    release(hotlist())
    await flushMicrotasks()
    expect(h.updates).toHaveLength(1)
    h.tick()
    expect(h.fetchCalls).toHaveLength(2)
    stop()
  })

  it('stop 后清 interval、摘监听，不再取数、不响应可见性变化', async () => {
    const h = harness()
    const stop = startHotlistPoller(h.deps)
    expect(h.listeners.size).toBe(1)
    stop()
    expect(h.activeTimers.size).toBe(0)
    expect(h.listeners.size).toBe(0)
    h.tick()
    await flushMicrotasks()
    expect(h.fetchCalls).toHaveLength(0)
    h.setVisible(false)
    h.setVisible(true)
    await flushMicrotasks()
    expect(h.fetchCalls).toHaveLength(0)
  })

  it('真取回全空榜（未失败）也正常换榜（空榜是事实，不是故障）', async () => {
    const h = harness()
    h.setFetchImpl(async () => ({ ...hotlist(), sources: [] }))
    const stop = startHotlistPoller(h.deps)
    h.tick()
    await flushMicrotasks()
    expect(h.updates).toHaveLength(1)
    expect(h.updates[0].sources).toEqual([])
    stop()
  })
})

describe('hot-view 接线守卫（源码）', () => {
  it('hot-view.tsx 接入 startHotlistPoller + fetchHotlist + visibilitychange，卸载清理', () => {
    const src = readSrc('src/app/hot/hot-view.tsx')
    expect(src).toContain('startHotlistPoller')
    expect(src).toContain('fetchHotlist')
    expect(src).toContain("document.visibilityState === 'visible'")
    expect(src).toContain("document.addEventListener('visibilitychange'")
    expect(src).toContain("document.removeEventListener('visibilitychange'")
    // 只更新热榜一路：轮询回调里只写 setHotlist，不碰其它榜
    expect(src).toContain('onUpdate: (next) => setHotlist(next)')
  })

  it('page.tsx revalidate 为 300（与 loadHotlist 默认值对齐）', () => {
    const src = readSrc('src/app/hot/page.tsx')
    expect(src).toMatch(/export const revalidate = 300/)
  })
})
