/**
 * 热榜/简报「首开报错需重试」守卫（58q8 巡检 ①④）：
 *
 * 根因：冷缓存首访时 hubGet 单次尝试撞上中枢冷启动抖动（5xx/超时）即返回
 * null，/hot 的 loadHotRanks 与 /brief 的 loadBriefTodayCached 都把这份
 * 失败结果写进 'use cache'——失败被缓存到刷新窗口，用户首开看到降级壳、
 * 必须手动重试；简报生成走请求路径时还要等模型开场白（最长 60s），
 * 超过 hubGet 的 10s 超时后同样落进「null 被缓存」的坑。
 *
 * 修复口径：
 *  - hubGetWithRetry：失败自动重试一次，首开抖动不再直接降级；
 *  - 'use cache' 加载器对失败结果抛错（Next 不缓存抛错的缓存函数），
 *    失败永不进缓存窗口；外层 30s 失败熔断（2026-12-29 方案 A，
 *    取代旧「外层再直取两枪」——双层重试使 hub 故障时每 loader
 *    最坏 40.5s 且每请求重走，熔断窗内直接降级、到期探活）；
 *  - /hot 榜单段在核心榜（trending）仍失败时抛错，不把降级榜缓存下来。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

async function loadHub() {
  vi.resetModules()
  return import('@/lib/server/hub')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('hubGetWithRetry 首开重试', () => {
  it('首访 503、重试 200：返回数据且恰好请求两次', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls++
      if (calls === 1) return { ok: false, status: 503, json: async () => ({}) } as Response
      return { ok: true, status: 200, json: async () => ({ hits: [1] }) } as Response
    })
    const { hubGetWithRetry } = await loadHub()
    await expect(hubGetWithRetry('/api/rank/trending?limit=30', 0, 10_000, 0)).resolves.toEqual({ hits: [1] })
    expect(calls).toBe(2)
  })

  it('首访成功不重试：恰好请求一次', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls++
      return { ok: true, status: 200, json: async () => ({ ok: 1 }) } as Response
    })
    const { hubGetWithRetry } = await loadHub()
    await expect(hubGetWithRetry('/api/hotlist', 0, 10_000, 0)).resolves.toEqual({ ok: 1 })
    expect(calls).toBe(1)
  })

  it('两次都失败才降级为 null（重试有界，不无限打中枢）', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls++
      return { ok: false, status: 500, json: async () => ({}) } as Response
    })
    const { hubGetWithRetry } = await loadHub()
    await expect(hubGetWithRetry('/api/brief/today', 0, 10_000, 0)).resolves.toBeNull()
    expect(calls).toBe(2)
  })
})

describe('失败不进 use cache（源码守卫）', () => {
  it('/hot 榜单段：走 hubGetWithRetry，核心榜失败抛错不缓存降级榜', () => {
    const page = read('src/app/hot/page.tsx')
    expect(page).toContain('hubGetWithRetry')
    // 缓存函数内核心榜为 null 时必须抛错（抛错不被 use cache 缓存），
    // 而不是把 degraded 结果当正常返回值缓存 60s
    expect(page).toMatch(/if \(!ranks\.trendingRes\) throw/)
  })

  it('/brief 取数：缓存版失败抛错，外层熔断不再直取重试（方案 A）', () => {
    const brief = read('src/lib/server/brief.ts')
    expect(brief).toContain('hubGetWithRetry')
    expect(brief).toMatch(/if \(!result\) throw/)
    expect(brief).toContain('loadBriefTodayCached')
    // 2026-12-29 方案 A 按新行为改写：旧断言守护的「外层 catch 直取
    // 两枪」正是 40.5s/loader 放大器本身。现口径 hubGetWithRetry< 只
    // 剩内层三处（注释里的字样不带 <，计数避开注释），catch 直取
    // 不存在，三 wrapper 全走熔断三 key。
    expect(brief.match(/hubGetWithRetry</g)).toHaveLength(3)
    expect(brief).not.toMatch(/catch \{[\s\S]*?hubGetWithRetry/)
    expect(brief).toContain("circuit.run('brief-today'")
    expect(brief).toContain("circuit.run('hotlist'")
    expect(brief).toContain('circuit.run(`brief-history:${clamped}`')
  })
})
