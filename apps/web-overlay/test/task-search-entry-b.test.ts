/**
 * 203 派单包单 B 守卫：/search 任务入口卡 + rankSearchHits 分组语义相关推荐。
 * 总律：展示集合不变只调序——禁照搬 omnibar ordered=[] 吞 semanticOnly，
 * broken 现展示不丢，navigational/精确命中无卡，零结果三态不回退。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { HubSearchHit } from '../src/lib/navhub-api/types'
import { groupSearchHitsForDisplay } from '../src/lib/search-rerank'
import { resolveTaskEntryCard } from '../src/lib/task-intent'

function hit(
  title: string,
  channels: string[],
  overrides: Partial<HubSearchHit> = {},
): HubSearchHit {
  const contributions: Record<string, { rank: number; value: number }> = {}
  channels.forEach((c, i) => {
    contributions[c] = { rank: i + 1, value: 0.02 }
  })
  return {
    siteId: `site-${title}`,
    score: 0.02,
    contributions,
    site: {
      id: `site-${title}`,
      title,
      url: `https://example.com/${encodeURIComponent(title)}`,
      status: 'active',
    } as unknown as HubSearchHit['site'],
    ...overrides,
  }
}

function brokenHit(title: string, channels: string[]): HubSearchHit {
  const h = hit(title, channels)
  return { ...h, site: { ...h.site!, status: 'broken' } as HubSearchHit['site'] }
}

const ids = (hits: HubSearchHit[]) => hits.map((h) => h.siteId).sort()

describe('单 B 分组：召回集恰等只调序', () => {
  it('混合 hits 分组后展示集合（siteId 多重集）与现展示集合恰等，含 broken', () => {
    const hits = [
      hit('语义近邻站', ['semantic']),
      hit('网课平台', ['exact']),
      hit('考研', ['exact', 'fts']),
      brokenHit('考研旧站', ['fts']),
      hit('无站负载', ['fts'], { site: null as unknown as HubSearchHit['site'] }),
    ]
    const grouped = groupSearchHitsForDisplay(hits, '考研')
    // 现展示集合 = site 非空者（search-results 现口径 ResultRow site 空不渲染）
    expect(ids(grouped.ordered)).toEqual(ids(hits.filter((h) => h.site)))
    expect(grouped.exact.map((h) => h.siteId)).toEqual(['site-考研'])
    expect(grouped.keyword.map((h) => h.siteId)).toEqual(['site-网课平台'])
    expect(grouped.related.map((h) => h.siteId)).toEqual(['site-语义近邻站'])
    expect(grouped.broken.map((h) => h.siteId)).toEqual(['site-考研旧站'])
  })

  it('semanticOnly 全组不被 ordered=[] 吞：全部进 related 照常展示', () => {
    const hits = [hit('近邻甲', ['semantic']), hit('近邻乙', ['semantic'])]
    const grouped = groupSearchHitsForDisplay(hits, '火星移民')
    expect(grouped.hasStrongMatch).toBe(false)
    expect(ids(grouped.ordered)).toEqual(ids(hits))
    expect(ids(grouped.related)).toEqual(ids(hits))
  })

  it('任务词调序：keyword 命中排在 related 语义近邻之前，exact 恒首位', () => {
    const hits = [
      hit('学习社区', ['semantic']),
      hit('考研网课', ['fts']),
      hit('Gemini', ['exact']),
    ]
    const grouped = groupSearchHitsForDisplay(hits, '考研')
    expect(grouped.ordered[0].siteId).toBe('site-考研网课')
    expect(grouped.ordered[grouped.ordered.length - 1].siteId).toBe('site-学习社区')
    const nav = groupSearchHitsForDisplay(
      [hit('Eurogamer', ['semantic']), hit('Google Gemini', ['exact'])],
      'Gemini',
    )
    expect(nav.ordered[0].siteId).toBe('site-Google Gemini')
  })

  it('零结果：空 hits 分组全空，不造结果', () => {
    const grouped = groupSearchHitsForDisplay([], '考研')
    expect(grouped.ordered).toEqual([])
    expect(grouped.related).toEqual([])
  })
})

describe('单 B 任务入口卡判定', () => {
  it('考研/考公出卡：真实类目 slug + 任务包 + 步骤', () => {
    const card = resolveTaskEntryCard('考研')
    expect(card?.categorySlug).toBe('postgrad-and-study-abroad')
    expect(card?.scenePackId).toBe('exam-prep')
    expect(card?.steps.length).toBeGreaterThan(0)
    expect(resolveTaskEntryCard('我要考公')?.term).toBe('考公')
  })

  it('navigational / 精确命中 / 无支撑词无卡', () => {
    expect(resolveTaskEntryCard('github.com')).toBeNull()
    expect(resolveTaskEntryCard('考研', { hasExactMatch: true })).toBeNull()
    expect(resolveTaskEntryCard('火星移民')).toBeNull()
    expect(resolveTaskEntryCard('我要免费做 PPT')).toBeNull()
  })
})

describe('单 B /search 接入与不回退（源码守卫）', () => {
  const src = readFileSync(
    join(process.cwd(), 'apps/web-overlay/src/app/search/search-results.tsx'),
    'utf8',
  )
  const cardSrc = readFileSync(
    join(process.cwd(), 'apps/web-overlay/src/components/search/task-entry-card.tsx'),
    'utf8',
  )

  it('search-results 接分组与任务卡，含语义相关推荐分隔', () => {
    expect(src).toContain('groupSearchHitsForDisplay')
    expect(src).toContain('TaskEntryCard')
    expect(src).toContain('语义相关推荐')
  })

  it('semanticOnly / EngineLinks / filterRelaxed / correction 明示保留', () => {
    expect(src).toContain('semanticOnly')
    expect(src).toContain('EngineLinks')
    expect(src).toContain('filterRelaxed')
    expect(src).toContain('correction')
    expect(src).toContain('均为语义近似，无关键词命中')
  })

  it('任务卡可关闭（纠正出口）：aria-label + 触控 min-h-11，不做属性 chips', () => {
    expect(cardSrc).toContain('关闭任务入口卡')
    expect(cardSrc).toContain('min-h-11')
    expect(cardSrc).not.toContain('免注册')
    expect(src).not.toContain('免费筛选')
  })
})
