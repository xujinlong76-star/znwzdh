import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  SITEMAP_DEADLINE_MS,
  SITEMAP_LAST_GOOD_FRESH_MS,
  SITEMAP_LAST_GOOD_GRACE_MS,
  SITEMAP_REQUEST_RESERVE_MS,
  createLastGoodStore,
  raceSitemapDeadline,
  sitemapGraceMs,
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

/**
 * last-good 宽限 S1（2026-12-26）：有新鲜快照时生成等待上限 19s→1.5s，
 * 超时回旧清单；无快照/超龄与现状逐字一致（19s 有界）。
 * 行为级守卫：假延迟生成 5s，宽限档必须在 2s 内判超时（旧代码无宽限、
 * 行为上会等满，双红）；同生成在 19s 档判 ok。
 */
describe('last-good 宽限 sitemapGraceMs', () => {
  it('宽限四档边界：无快照/新鲜/临界/超龄', () => {
    expect(SITEMAP_LAST_GOOD_GRACE_MS).toBe(1_500)
    expect(SITEMAP_LAST_GOOD_FRESH_MS).toBe(3_600_000)
    expect(sitemapGraceMs(null)).toBe(SITEMAP_DEADLINE_MS + 1_000)
    expect(sitemapGraceMs(null)).toBe(19_000)
    expect(sitemapGraceMs(0)).toBe(1_500)
    expect(sitemapGraceMs(3_600_000)).toBe(1_500)
    expect(sitemapGraceMs(3_600_001)).toBe(19_000)
  })

  it(
    '行为级：5s 假延迟生成在宽限档 2s 内判超时，同生成 19s 档判 ok',
    async () => {
      const generation = new Promise<string>((resolve) =>
        setTimeout(() => resolve('fresh'), 5_000),
      )
      const started = Date.now()
      const graceOutcome = await raceSitemapDeadline(generation, sitemapGraceMs(0))
      expect(graceOutcome.status).toBe('timeout')
      expect(Date.now() - started).toBeLessThan(2_000)
      const fullOutcome = await raceSitemapDeadline(generation, sitemapGraceMs(null))
      expect(fullOutcome).toEqual({ status: 'ok', value: 'fresh' })
    },
    15_000,
  )

  it('store 时间戳：getWithAge 年龄随假时钟推进，空清单不刷新 savedAt', () => {
    const store = createLastGoodStore<string[]>()
    expect(store.getWithAge('https://www.58q8.com', 1_000)).toBeNull()
    store.set('https://www.58q8.com', ['a', 'b'], 1_000)
    expect(store.getWithAge('https://www.58q8.com', 1_000)).toEqual({
      entries: ['a', 'b'],
      ageMs: 0,
    })
    expect(store.getWithAge('https://www.58q8.com', 61_000)?.ageMs).toBe(60_000)
    // 空清单 set 不覆盖 entries，也不刷新 savedAt（年龄仍从 1_000 起算）
    store.set('https://www.58q8.com', [], 999_999)
    const after = store.getWithAge('https://www.58q8.com', 61_000)
    expect(after?.entries).toEqual(['a', 'b'])
    expect(after?.ageMs).toBe(60_000)
    // get 旧签名不变
    expect(store.get('https://www.58q8.com')).toEqual(['a', 'b'])
    expect(store.get('https://other.example')).toBeNull()
  })

  it('接线：wrapper 用 grace 时限 + in-flight 单飞 + 后台回填', () => {
    const serverSrc = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../src/lib/seo/sitemap-server.ts'),
      'utf8',
    )
    // race 时限由快照年龄决定，不再写死 19s 档
    expect(serverSrc).toContain('sitemapGraceMs(snapshot?.ageMs ?? null)')
    expect(serverSrc).toContain('getWithAge(origin)')
    // 同 origin 在途生成单飞复用、结算删除
    expect(serverSrc).toContain('inFlightShards')
    expect(serverSrc).toContain('inFlightShards.delete(origin)')
    // 后台回填挂在生成 promise 上（宽限提前返回也刷新快照），构建期除外
    expect(serverSrc).toContain('generation.then(')
    expect(serverSrc).toContain('lastGoodShards.set(origin, value)')
    expect(serverSrc).toContain("process.env.NEXT_PHASE !== 'phase-production-build'")
  })
})
