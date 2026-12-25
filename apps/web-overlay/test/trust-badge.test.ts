import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  isInternalTrustAnomalyRepo,
  resolveTrustBadges,
} from '@/lib/trust-badge'
import { TrustBadges } from '@/components/trust-badge'

describe('信任徽标真实证据与内部异常拦截（单7/单8 冻结口径）', () => {
  it('无证据、未巡检、失败、反爬、过期、T0 一律返回空且不渲染任何占位 DOM', () => {
    expect(resolveTrustBadges({ url: 'https://example.com' })).toEqual([])
    expect(
      resolveTrustBadges({
        url: 'https://example.com',
        health: { ok: null, trend: null },
        popularity: { tier: 'T0_no_evidence', bandLabel: '暂无公开排名', dataDate: '2026-12-20', stale: false },
      }),
    ).toEqual([])
    expect(
      resolveTrustBadges({
        url: 'https://example.com',
        health: { ok: true, trend: 'stable', freshness: 'stale' },
        popularity: { tier: 'T3', bandLabel: 'Top 1千 档', dataDate: '2026-01-01', stale: true },
      }),
    ).toEqual([])
    expect(
      resolveTrustBadges({
        url: 'https://example.com',
        health: { ok: false, trend: 'down' },
      }),
    ).toEqual([])

    const html = renderToString(createElement(TrustBadges, { input: { url: 'https://example.com' } }))
    expect(html).toBe('')
  })

  it('豆包单7/单8 三处异常增速仓库：仅作内部标记，绝不发 T3 徽标且不对外定性', () => {
    const flagged = [
      'https://github.com/farion1231/cc-switch',
      'https://github.com/thedotmack/claude-mem/',
      'https://github.com/deepseek-ai/deepseek-harness.git',
    ]
    for (const url of flagged) {
      expect(isInternalTrustAnomalyRepo(url)).toBe(true)
      const badges = resolveTrustBadges({
        url,
        health: { ok: true, trend: 'stable', freshness: 'fresh', lastCheckedAt: Date.now() },
        popularity: { tier: 'T3', bandLabel: 'Top 1万 档', dataDate: '2026-12-21', stale: false },
      })
      expect(badges.some((b) => b.kind === 'popularity')).toBe(false)
      expect(badges.map((b) => b.kind)).toEqual(['alive'])
      const html = renderToString(
        createElement(TrustBadges, {
          input: {
            url,
            popularity: { tier: 'T3', bandLabel: 'Top 1万 档', dataDate: '2026-12-21', stale: false },
          },
        }),
      )
      expect(html).toBe('')
      expect(html).not.toContain('刷星')
      expect(html).not.toContain('异常')
    }
    expect(isInternalTrustAnomalyRepo('https://github.com/langchain-ai/langgraph')).toBe(false)
  })

  it('真实存活 + 多源知名度 + 核验深度：正确渲染 0px 直角徽标', () => {
    const html = renderToString(
      createElement(TrustBadges, {
        size: 'detail',
        input: {
          url: 'https://cursor.com',
          health: { ok: true, trend: 'stable', freshness: 'fresh', lastCheckedAt: Date.parse('2026-12-20T00:00:00Z') },
          popularity: { tier: 'T3', bandLabel: 'Top 1千 档', dataDate: '2026-12-20', stale: false },
          verifiedFactCount: 4,
          includeFactsCount: true,
        },
      }),
    )
    expect(html).toContain('稳定可达')
    expect(html).toContain('Top 1千 档')
    expect(html).toContain('已核验 4 项')
    expect(html).toContain('rounded-none')
    expect(html).not.toContain('rounded-full')
  })

  it('卡片紧凑档：T1..T5 短标签真实上卡、T6/单次灰标/stale/三仓异常一律不上卡', () => {
    const ranked = resolveTrustBadges({
      url: 'https://cursor.com',
      compact: true,
      health: { ok: true, trend: null, freshness: 'fresh', lastCheckedAt: Date.parse('2026-12-20T00:00:00Z') },
      popularity: { tier: 'T2_top1k', bandLabel: '全球网站排名 Top 1千 档', dataDate: '2026-12-03', stale: false },
    })
    expect(ranked).toHaveLength(1)
    expect(ranked[0].kind).toBe('popularity')
    expect(ranked[0].label).toBe('Top 1千 档')
    expect(ranked[0].title).toContain('全球网站排名 Top 1千 档')
    expect(ranked[0].title).toContain('2026-12-03')

    const longTail = resolveTrustBadges({
      url: 'https://small.example.com',
      compact: true,
      health: { ok: true, trend: null, freshness: 'fresh' },
      popularity: { tier: 'T6_beyond1m', bandLabel: '全球网站排名 100万名外', dataDate: '2026-12-03', stale: false },
    })
    expect(longTail).toEqual([])

    const staleStable = resolveTrustBadges({
      url: 'https://old.example.com',
      compact: true,
      health: { ok: true, trend: 'stable', freshness: 'stale' },
      popularity: { tier: 'T3_top10k', bandLabel: '全球网站排名 Top 1万 档', dataDate: '2026-01-01', stale: true },
    })
    expect(staleStable).toEqual([])

    const blockedRepo = resolveTrustBadges({
      url: 'https://github.com/farion1231/cc-switch',
      compact: true,
      health: { ok: true, trend: null, freshness: 'fresh' },
      popularity: { tier: 'T3_top10k', bandLabel: '全球网站排名 Top 1万 档', dataDate: '2026-12-03', stale: false },
    })
    expect(blockedRepo).toEqual([])
  })
})
