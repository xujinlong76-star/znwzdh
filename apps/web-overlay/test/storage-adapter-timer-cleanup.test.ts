/**
 * storage-adapter 缓存读定时器清理守卫（2026-12-24 单 B）。
 *
 * 病灶：createHttpAdapter().read 在缓存读分支用 Promise.race([pending, new Promise(setTimeout)])
 * 界定超时，但从未 clearTimeout，每次缓存读都会在 Node 事件循环上泄漏一个 15s/30s 的
 * Timeout 句柄并驻留闭包；且 race 超时后若 pending 异步 reject，可能触发 unhandledRejection。
 */
import { describe, expect, it } from 'vitest'
import { createHttpAdapter } from '../src/lib/storage-adapter'

describe('storage-adapter 缓存读定时器清理守卫', () => {
  it('连续 50 次快速缓存读不泄漏 Timeout 句柄', async () => {
    const adapter = createHttpAdapter({
      baseUrl: 'http://127.0.0.1:8787',
      timeoutMs: 15_000,
      revalidateS: 60,
      fetchImpl: (async () =>
        new Response('{"ok":true}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch,
    })

    const countTimeouts = () =>
      process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length

    const before = countTimeouts()
    for (let i = 0; i < 50; i++) {
      await adapter.read(`data/item-${i}.json`)
    }
    const after = countTimeouts()
    expect(after - before).toBeLessThanOrEqual(0)
  })

  it('race 超时后底层 fetch 稍后 reject 不触发 unhandledRejection', async () => {
    let rejectLate: ((err: Error) => void) | undefined
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    try {
      const adapter = createHttpAdapter({
        baseUrl: 'http://127.0.0.1:8787',
        timeoutMs: 25,
        cooldownMs: 0,
        revalidateS: 60,
        fetchImpl: (() =>
          new Promise<Response>((_resolve, reject) => {
            rejectLate = reject
          })) as typeof fetch,
      })

      await expect(adapter.read('data/slow.json')).rejects.toThrow(/超时/)
      rejectLate?.(new Error('late boom'))
      await new Promise((r) => setTimeout(r, 30))
      expect(unhandled).toEqual([])
    } finally {
      process.removeListener('unhandledRejection', onUnhandled)
    }
  })
})
