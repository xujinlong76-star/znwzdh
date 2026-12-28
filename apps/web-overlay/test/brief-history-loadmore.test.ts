/**
 * D-13：历史简报「加载更早」必须真能往回翻。
 *
 * 此前 hasMore 时只渲染一句静态文案（「还有更早的简报，目前默认
 * 只展示最近 N 天」），后端 /api/brief/history 的 beforeDate 续拉
 * 从未被前端使用。现在：时间线组件带加载按钮，经 BFF
 * /api/brief/history 以 beforeDate 续拉并按 date 去重合并；
 * BFF 校验参数、失败回可读错误。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  loadBriefHistory: vi.fn(),
}))

vi.mock('@/lib/server/brief', () => ({
  loadBriefHistory: mocks.loadBriefHistory,
  BRIEF_HISTORY_DEFAULT_LIMIT: 14,
  BRIEF_HISTORY_MAX_LIMIT: 60,
}))

import { GET } from '../src/app/api/brief/history/route'
import { mergeHistoryDays } from '../src/app/brief/brief-timeline'
import type { BriefTimelineDay } from '../src/lib/brief-history-projection'

function day(date: string): BriefTimelineDay {
  return {
    date,
    opening: '',
    newSiteCount: 0,
    hotPickCount: 0,
    newSites: [],
    newSitesScope: 'recent',
    hotPicks: [],
  }
}

afterAll(() => {
  vi.resetModules()
})

beforeEach(() => {
  mocks.loadBriefHistory.mockReset()
})

afterAll(() => {
  vi.resetModules()
})

describe('BFF /api/brief/history', () => {
  it('透传 beforeDate 与 limit', async () => {
    mocks.loadBriefHistory.mockResolvedValue({ ok: true, days: [day('2026-12-01')], hasMore: false })
    const res = await GET(new Request('http://localhost/api/brief/history?beforeDate=2026-12-05&limit=14'))
    expect(res.status).toBe(200)
    expect(mocks.loadBriefHistory).toHaveBeenCalledWith({ limit: 14, beforeDate: '2026-12-05' })
    const body = await res.json()
    expect(body.days).toHaveLength(1)
  })

  it('beforeDate 格式非法回 400 不调中枢', async () => {
    const res = await GET(new Request('http://localhost/api/brief/history?beforeDate=2026/12/05'))
    expect(res.status).toBe(400)
    expect(mocks.loadBriefHistory).not.toHaveBeenCalled()
  })

  it('beforeDate 非真实日期回 400 不调中枢（不误报 502）', async () => {
    for (const bad of ['2026-02-30', '2026-13-01', '2023-02-29']) {
      const res = await GET(new Request(`http://localhost/api/brief/history?beforeDate=${bad}`))
      expect(res.status).toBe(400)
    }
    expect(mocks.loadBriefHistory).not.toHaveBeenCalled()
  })

  it('beforeDate 闰日 2024-02-29 是真实日期，正常透传', async () => {
    mocks.loadBriefHistory.mockResolvedValue({ ok: true, days: [], hasMore: false })
    const res = await GET(new Request('http://localhost/api/brief/history?beforeDate=2024-02-29'))
    expect(res.status).toBe(200)
    expect(mocks.loadBriefHistory).toHaveBeenCalledWith({ limit: undefined, beforeDate: '2024-02-29' })
  })

  it('中枢不可达（null）回 502 可读错误', async () => {
    mocks.loadBriefHistory.mockResolvedValue(null)
    const res = await GET(new Request('http://localhost/api/brief/history?beforeDate=2026-12-05'))
    expect(res.status).toBe(502)
    const body = await res.json()
    // D-08 包络：人话在 message，error 是机器码
    expect(body.message).toContain('暂时不可用')
    expect(body.code).toBe('UPSTREAM_UNAVAILABLE')
  })
})

describe('mergeHistoryDays 去重合并', () => {
  it('按 date 去重并保持倒序', () => {
    const merged = mergeHistoryDays(
      [day('2026-12-10'), day('2026-12-09')],
      [day('2026-12-09'), day('2026-12-08'), day('2026-12-07')],
    )
    expect(merged.map((d) => d.date)).toEqual(['2026-12-10', '2026-12-09', '2026-12-08', '2026-12-07'])
  })

  it('续拉为空时原样返回', () => {
    const merged = mergeHistoryDays([day('2026-12-10')], [])
    expect(merged.map((d) => d.date)).toEqual(['2026-12-10'])
  })
})
