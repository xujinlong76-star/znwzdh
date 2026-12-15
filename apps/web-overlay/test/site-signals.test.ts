/**
 * 卡片信号回填的展示口径守卫（首页/分类卡 + /sites 目录卡共用）：
 *  - 健康点：未巡检（ok=null）不渲染；趋势词只报真实趋势
 *    （stable/flaky/down），趋势不足时只报当前可达状态，不造趋势；
 *  - 名次：分位只在服务端给了（分类总数>=10）时才拼，小样本不拼；
 *  - 价格：未标注（pricing=null）不渲染徽章，不显示「暂无价格信息」
 *    占位抢卡面（详情页才明说，卡片宁缺勿假）。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  fetchSiteSignals,
  rankSignalText,
  signalHealthDisplay,
  type SiteCardSignal,
} from '@/lib/site-signals'

describe('fetchSiteSignals identity', () => {
  it('通过 /api/hub 代理发送匿名身份头，避免被身份边界拒绝', async () => {
    const anonId = 'anon-site-signals-test-20261207'
    const values = new Map<string, string>([['navhub.anonId', anonId]])
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    })
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ signals: {} }) })
    vi.stubGlobal('fetch', fetchMock)
    try {
      await fetchSiteSignals(['site-signals-identity-regression-20261207'])
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(new Headers(init.headers).get('X-Navhub-Anon-Id')).toBe(anonId)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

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

  it('最新结果为准：最新成功不报持续不可达，最新失败不报稳定可达', () => {
    expect(
      signalHealthDisplay({ ok: true, lastCheckedAt: 1, checks: 13, okRate: 0.15, trend: 'down' }),
    ).toEqual({ label: '历史可达率低 · 最近已恢复', tone: 'warn' })
    expect(
      signalHealthDisplay({ ok: false, lastCheckedAt: 1, checks: 20, okRate: 0.95, trend: 'stable' }),
    ).toEqual({ label: '最近一次异常', tone: 'warn' })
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
    expect(rankSignalText({ rank: 2, total: 3, percentile: null })).toBe('本分类排序第 2 位') // A-11
  })

  it('有分位时拼排位百分比（A-11 编辑排序口径）', () => {
    expect(rankSignalText({ rank: 1, total: 12, percentile: 91.7 })).toBe('本分类排序第 1 位 · 排在 91.7% 之前')
  })
})
