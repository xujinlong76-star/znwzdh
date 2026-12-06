/**
 * 卡片信号回填的展示口径守卫（首页/分类卡 + /sites 目录卡共用）：
 *  - 健康点：未巡检（ok=null）不渲染；趋势词只报真实趋势
 *    （stable/flaky/down），趋势不足时只报当前可达状态，不造趋势；
 *  - 名次：分位只在服务端给了（分类总数>=10）时才拼，小样本不拼；
 *  - 价格：未标注（pricing=null）不渲染徽章，不显示「暂无价格信息」
 *    占位抢卡面（详情页才明说，卡片宁缺勿假）。
 */
import { describe, expect, it } from 'vitest'
import {
  rankSignalText,
  signalHealthDisplay,
  type SiteCardSignal,
} from '@/lib/site-signals'

function signal(over: Partial<SiteCardSignal>): SiteCardSignal {
  return {
    pricing: null,
    categoryRank: null,
    health: { ok: null, lastCheckedAt: null, checks: 0, okRate: null, trend: null },
    ...over,
  }
}

describe('signalHealthDisplay', () => {
  it('未巡检不渲染健康点', () => {
    expect(signalHealthDisplay(signal({}).health)).toBeNull()
  })

  it('趋势词只报真实趋势', () => {
    expect(
      signalHealthDisplay({ ok: true, lastCheckedAt: 1, checks: 10, okRate: 0.9, trend: 'stable' }),
    ).toEqual({ label: '稳定可达', tone: 'ok' })
    expect(
      signalHealthDisplay({ ok: true, lastCheckedAt: 1, checks: 10, okRate: 0.6, trend: 'flaky' }),
    ).toEqual({ label: '时好时坏', tone: 'warn' })
    expect(
      signalHealthDisplay({ ok: false, lastCheckedAt: 1, checks: 10, okRate: 0.2, trend: 'down' }),
    ).toEqual({ label: '持续不可达', tone: 'error' })
  })

  it('趋势不足只报当前状态，不造趋势', () => {
    expect(
      signalHealthDisplay({ ok: true, lastCheckedAt: 1, checks: 1, okRate: null, trend: null }),
    ).toEqual({ label: '可访问', tone: 'ok' })
    expect(
      signalHealthDisplay({ ok: false, lastCheckedAt: 1, checks: 1, okRate: null, trend: null }),
    ).toEqual({ label: '检测异常', tone: 'error' })
  })
})

describe('rankSignalText', () => {
  it('无名次不渲染', () => {
    expect(rankSignalText(null)).toBeNull()
  })

  it('小样本只报本分类第 X 名，不拼分位', () => {
    expect(rankSignalText({ rank: 2, total: 3, percentile: null })).toBe('本分类第 2 名')
  })

  it('有分位时拼超过百分比', () => {
    expect(rankSignalText({ rank: 1, total: 12, percentile: 91.7 })).toBe('本分类第 1 名 · 超 91.7%')
  })
})
