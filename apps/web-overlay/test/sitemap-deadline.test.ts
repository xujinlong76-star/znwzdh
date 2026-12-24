import { describe, expect, it } from 'vitest'
import {
  SITEMAP_DEADLINE_MS,
  SITEMAP_REQUEST_RESERVE_MS,
  createLastGoodStore,
  raceSitemapDeadline,
  sitemapRequestTimeoutMs,
} from '../src/lib/seo/sitemap-deadline'

/**
 * sitemap 整份生成截止预算守卫（2026-12-24 公网 60s 超时 000 根因修复）。
 *
 * 旧口径：单请求 30s 超时 + 站点页失败重试一次 = 单页最坏 60.25s，
 * 整份无总时限，冷生成把爬虫拖过 60s 上限且零字节。
 * 新口径：整份 deadline 15–20s 内、单请求超时不得超过剩余预算、
 * 冷路径不重试（重试已从 fetchSitePage 删除，由本文件的预算断言锁住
 * 「一次尝试的最坏时长 < deadline」，再叠重试必然破预算）、
 * 超时/失败回进程内 last-good 快照。
 */
describe('sitemap deadline 预算', () => {
  it('整份 deadline 在 15–20s 区间，且远低于爬虫 60s 上限', () => {
    expect(SITEMAP_DEADLINE_MS).toBeGreaterThanOrEqual(15_000)
    expect(SITEMAP_DEADLINE_MS).toBeLessThanOrEqual(20_000)
  })

  it('单请求超时被剩余预算封顶：假时钟推进后超时同步收缩', () => {
    const start = 1_000_000
    const deadlineAt = start + SITEMAP_DEADLINE_MS
    // 刚开始：可用预算 = deadline - 预留（序列化/组装）
    expect(sitemapRequestTimeoutMs(deadlineAt, start)).toBe(
      SITEMAP_DEADLINE_MS - SITEMAP_REQUEST_RESERVE_MS,
    )
    // 已耗 11s（生产单站点页实测上沿）：只剩 deadline-11s-预留，不再给满额
    expect(sitemapRequestTimeoutMs(deadlineAt, start + 11_000)).toBe(
      SITEMAP_DEADLINE_MS - 11_000 - SITEMAP_REQUEST_RESERVE_MS,
    )
    // 预算耗尽：返回 0，调用方必须放弃发请求而不是再等一轮
    expect(sitemapRequestTimeoutMs(deadlineAt, deadlineAt)).toBe(0)
    expect(sitemapRequestTimeoutMs(deadlineAt, deadlineAt + 5_000)).toBe(0)
  })

  it('一次尝试的最坏时长 < deadline：旧 30s+重试 60.25s 不得再现', () => {
    const start = 0
    const worstSingleAttempt = sitemapRequestTimeoutMs(start + SITEMAP_DEADLINE_MS, start)
    expect(worstSingleAttempt).toBeLessThan(SITEMAP_DEADLINE_MS)
    expect(worstSingleAttempt * 2).toBeGreaterThan(SITEMAP_DEADLINE_MS)
  })
})

describe('raceSitemapDeadline 假延迟', () => {
  it('生成在 deadline 内完成：原样返回结果', async () => {
    const fast = new Promise<string>((resolve) => setTimeout(() => resolve('ok'), 5))
    await expect(raceSitemapDeadline(fast, 1_000)).resolves.toEqual({
      status: 'ok',
      value: 'ok',
    })
  })

  it('生成假延迟超过 deadline：按时判超时，不等它跑完', async () => {
    const started = Date.now()
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 5_000))
    const outcome = await raceSitemapDeadline(slow, 30)
    expect(outcome.status).toBe('timeout')
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('生成抛错：原样透传错误（由调用方决定 last-good 兜底）', async () => {
    const boom = Promise.reject(new Error('hub down'))
    await expect(raceSitemapDeadline(boom, 1_000)).rejects.toThrow('hub down')
  })
})

describe('last-good 快照兜底', () => {
  it('无快照时返回 null（不造假清单）；存入后按 origin 取回', () => {
    const store = createLastGoodStore<string[]>()
    expect(store.get('https://www.58q8.com')).toBeNull()
    store.set('https://www.58q8.com', ['a', 'b'])
    expect(store.get('https://www.58q8.com')).toEqual(['a', 'b'])
    expect(store.get('https://other.example')).toBeNull()
  })

  it('残缺快照（空清单）不覆盖已有好快照', () => {
    const store = createLastGoodStore<string[]>()
    store.set('https://www.58q8.com', ['a'])
    store.set('https://www.58q8.com', [])
    expect(store.get('https://www.58q8.com')).toEqual(['a'])
  })
})
