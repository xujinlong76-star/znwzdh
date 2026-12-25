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
      signalHealthDisplay({ ok: true, lastCheckedAt: 1, checks: 10, okRate: 0.9, trend: 'stable' }, 1000),
    ).toEqual({ label: '稳定可达', tone: 'ok' })
    expect(
      signalHealthDisplay({ ok: true, lastCheckedAt: 1, checks: 10, okRate: 0.6, trend: 'flaky' }, 1000),
    ).toEqual({ label: '时好时坏', tone: 'warn' })
    expect(
      signalHealthDisplay({ ok: false, lastCheckedAt: 1, checks: 10, okRate: 0.2, trend: 'down' }, 1000),
    ).toEqual({ label: '持续不可达', tone: 'error' })
  })

  it('最新结果为准：最新成功不报持续不可达，最新失败不报稳定可达', () => {
    expect(
      signalHealthDisplay({ ok: true, lastCheckedAt: 1, checks: 13, okRate: 0.15, trend: 'down' }, 1000),
    ).toEqual({ label: '历史可达率低 · 最近已恢复', tone: 'warn' })
    expect(
      signalHealthDisplay({ ok: false, lastCheckedAt: 1, checks: 20, okRate: 0.95, trend: 'stable' }, 1000),
    ).toEqual({ label: '最近一次异常', tone: 'warn' })
  })

  it('趋势不足只报当前状态，不造趋势', () => {
    expect(
      signalHealthDisplay({ ok: true, lastCheckedAt: 1, checks: 1, okRate: null, trend: null }, 1000),
    ).toEqual({ label: '可访问', tone: 'ok' })
    expect(
      signalHealthDisplay({ ok: false, lastCheckedAt: 1, checks: 1, okRate: null, trend: null }, 1000),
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

// 健康新鲜度降级（线248 提交2，承线226 D4）：fixture 口径变更非放宽——
// 上方存量用例 lastCheckedAt:1 改注入 now=1000（fresh 时刻）保原断言；
// 下方新用例全部注入 now，stale 必须在 trend 判断之前覆盖绿词。
describe('signalHealthDisplay 新鲜度降级', () => {
  const DAY = 24 * 60 * 60 * 1000
  const T0 = Date.UTC(2026, 11, 1)
  it('stale+stable+ok 不报绿「稳定可达」，报巡检已过期/warn', () => {
    expect(signalHealthDisplay(
      { ok: true, lastCheckedAt: T0, checks: 10, okRate: 0.95, trend: 'stable', freshness: 'stale' },
      T0 + 8 * DAY,
    )).toEqual({ label: '巡检已过期', tone: 'warn' })
  })
  it('seed 形 stale+checks:0/trend:null 不报绿「可访问」（D4）', () => {
    expect(signalHealthDisplay(
      { ok: true, lastCheckedAt: T0, checks: 0, okRate: null, trend: null, freshness: 'stale' },
      T0 + 8 * DAY,
    )).toEqual({ label: '巡检已过期', tone: 'warn' })
  })
  it('stale+down/flaky 统一巡检已过期（stale 在 trend 之前）', () => {
    expect(signalHealthDisplay(
      { ok: false, lastCheckedAt: T0, checks: 10, okRate: 0.1, trend: 'down', freshness: 'stale' }, T0 + 8 * DAY,
    )).toEqual({ label: '巡检已过期', tone: 'warn' })
    expect(signalHealthDisplay(
      { ok: false, lastCheckedAt: T0, checks: 10, okRate: 0.6, trend: 'flaky', freshness: 'stale' }, T0 + 8 * DAY,
    )).toEqual({ label: '巡检已过期', tone: 'warn' })
  })
  it('freshness 缺失按 lastCheckedAt+now 自算：8 天降级、1 天原词', () => {
    const h = { ok: true, lastCheckedAt: T0, checks: 10, okRate: 0.95, trend: 'stable' as const }
    expect(signalHealthDisplay(h, T0 + 8 * DAY)).toEqual({ label: '巡检已过期', tone: 'warn' })
    expect(signalHealthDisplay(h, T0 + 1 * DAY)).toEqual({ label: '稳定可达', tone: 'ok' })
    expect(signalHealthDisplay(h, T0 + 7 * DAY)).toEqual({ label: '稳定可达', tone: 'ok' })
    expect(signalHealthDisplay(h, T0 + 7 * DAY + 1)).toEqual({ label: '巡检已过期', tone: 'warn' })
  })
  it('unchecked+ok 不渲染；fresh+stable 不变', () => {
    expect(signalHealthDisplay(
      { ok: true, lastCheckedAt: null, checks: 0, okRate: null, trend: null, freshness: 'unchecked' }, T0,
    )).toBeNull()
    expect(signalHealthDisplay(
      { ok: true, lastCheckedAt: T0, checks: 10, okRate: 0.95, trend: 'stable', freshness: 'fresh' }, T0 + DAY,
    )).toEqual({ label: '稳定可达', tone: 'ok' })
  })
})
