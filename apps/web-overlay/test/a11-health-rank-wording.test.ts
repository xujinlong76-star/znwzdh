import { describe, expect, it } from 'vitest'
import { trendDisplay, rankDisplay, buildDecisionFaq, type SiteDecision } from '@/lib/site-decision'
import { signalHealthDisplay, rankSignalText } from '@/lib/site-signals'

/**
 * A-11 守卫（2026-12-11 全站深扫）：健康标签不得自相矛盾——
 * 最近一次巡检可达（ok=true）时不能报「持续不可达」；名次是编辑排序
 * （sort/weight/trend_score），文案不得呈现为受欢迎度竞赛。
 */
describe('A-11 健康趋势文案与当前状态一致', () => {
  it('ok=true + trend=down：报已恢复，不报持续不可达', () => {
    const text = trendDisplay({ ok: true, trend: 'down', okRate: 0.15, checks: 13, httpStatus: 200, latencyMs: 100, lastCheckedAt: 1 }, 1000)
    expect(text).toContain('最近已恢复')
    expect(text).not.toContain('持续不可达')
  })

  it('ok=false + trend=down：仍报持续不可达', () => {
    const text = trendDisplay({ ok: false, trend: 'down', okRate: 0.15, checks: 13, httpStatus: 503, latencyMs: null, lastCheckedAt: 1 }, 1000)
    expect(text).toContain('持续不可达')
  })

  it('ok=false + trend=stable：报最近一次异常，不报稳定可达', () => {
    const text = trendDisplay({ ok: false, trend: 'stable', okRate: 0.95, checks: 20, httpStatus: 503, latencyMs: null, lastCheckedAt: 1 }, 1000)
    expect(text).toContain('最近一次异常')
    expect(text).not.toContain('稳定可达')
  })

  it('信号健康点同口径：ok=true + down 显示已恢复（warn）', () => {
    const d = signalHealthDisplay({ ok: true, trend: 'down', lastCheckedAt: 1 } as never, 1000)
    expect(d?.label).toContain('已恢复')
    expect(d?.tone).toBe('warn')
    const d2 = signalHealthDisplay({ ok: false, trend: 'down', lastCheckedAt: 1 } as never, 1000)
    expect(d2?.label).toBe('持续不可达')
  })
})

describe('A-11 名次文案标明编辑排序', () => {
  it('rankDisplay 用排序位而非名次竞赛措辞', () => {
    const r = rankDisplay({ rank: 27, total: 65, percentile: 58.5 })
    expect(r?.text).toContain('排序第 27 位')
    expect(r?.text).not.toContain('超过')
  })

  it('rankSignalText 同口径', () => {
    const t = rankSignalText({ rank: 27, total: 65, percentile: 58.5 } as never)
    expect(t).toContain('排序第 27 位')
    expect(t).not.toContain('超 ')
  })
})

// 健康新鲜度（线248 提交2 D2）：trend/FAQ 新鲜度来源钉死——freshness 字段优先、
// 缺失按 lastCheckedAt+now 自算；存量 fixture lastCheckedAt:1 改注入 now=1000 保原断言。
describe('trendDisplay/buildDecisionFaq 新鲜度文案', () => {
  const DAY = 24 * 60 * 60 * 1000
  const T0 = Date.UTC(2026, 11, 17, 16, 0, 0) // Asia/Shanghai 2026-12-18 00:00
  const health = { ok: true, trend: 'stable' as const, okRate: 0.95, checks: 20, httpStatus: 200, latencyMs: 100, lastCheckedAt: T0 }
  it('stale trend 词尾后缀巡检已过期；fresh 不含过期词（防误伤）', () => {
    expect(trendDisplay({ ...health, freshness: 'stale' }, T0 + DAY)).toContain('，巡检已过期')
    expect(trendDisplay(health, T0 + 8 * DAY)).toContain('巡检已过期')
    expect(trendDisplay(health, T0 + DAY)).not.toContain('过期')
    expect(trendDisplay({ ...health, freshness: 'fresh' }, T0 + 30 * DAY)).not.toContain('过期')
  })
  it('FAQ 健康问带巡检日期（Asia/Shanghai 补零），stale 再加过期句；fresh 不含过期词', () => {
    const decision = {
      pricing: null, categoryRank: null, favoritesCount: 0,
      health: { ...health, freshness: 'stale' as const },
      screenshotKey: null, visitCount: 0,
    } satisfies SiteDecision
    const staleAnswer = buildDecisionFaq(decision, { title: '示例站' }, T0 + DAY)[1]!.a
    expect(staleAnswer).toContain('（巡检于 2026-12-18）')
    expect(staleAnswer).toContain('巡检已过期，结果仅供参考。')
    const freshDecision = { ...decision, health: { ...health, freshness: 'fresh' as const } }
    const freshAnswer = buildDecisionFaq(freshDecision, { title: '示例站' }, T0 + DAY)[1]!.a
    expect(freshAnswer).toContain('（巡检于 2026-12-18）')
    expect(freshAnswer).not.toContain('过期')
  })
})
