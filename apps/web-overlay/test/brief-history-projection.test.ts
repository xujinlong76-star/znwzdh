/**
 * /brief 历史时间线投影 slug 透传守卫（#844）。
 *
 * 数据源 HubBriefNewSite 带 slug、渲染端 siteDetailPath(site)
 * slug 优先，但投影曾只留 id+title，时间线内链全退
 * /site/{uuid} 一跳 301。本测试钉住：投影保留 slug、详情路径
 * 出 slug 形态；slug 缺失时退 id 不产死链。
 */
import { describe, expect, it } from 'vitest'
import { projectBriefHistoryDay } from '../src/lib/brief-history-projection'
import { siteDetailPath } from '../src/lib/seo/site-url'

function day(newSites: Array<{ id: string; slug?: string | null; title: string }>) {
  return {
    date: '2026-12-27',
    opening: '开场白',
    newSites,
    newSitesScope: 'today' as const,
    hotPicks: [],
  }
}

describe('brief-history-projection slug 透传', () => {
  it('保留 slug，详情内链出 /site/{slug} 免 UUID 一跳', () => {
    const projected = projectBriefHistoryDay(
      day([{ id: '11111111-1111-4111-8111-111111111111', slug: 'keling-ai', title: '可灵AI' }]),
    )
    expect(projected.newSites[0]?.slug).toBe('keling-ai')
    expect(siteDetailPath(projected.newSites[0]!)).toBe('/site/keling-ai')
  })

  it('slug 缺失/null 时退 id，不产死链', () => {
    const projected = projectBriefHistoryDay(
      day([
        { id: 'site-a', title: '甲' },
        { id: 'site-b', slug: null, title: '乙' },
      ]),
    )
    expect(siteDetailPath(projected.newSites[0]!)).toBe('/site/site-a')
    expect(siteDetailPath(projected.newSites[1]!)).toBe('/site/site-b')
  })

  it('截断与计数口径不变：前 4 条、计数由全量长度实算', () => {
    const sites = Array.from({ length: 6 }, (_, i) => ({
      id: `id-${i}`,
      slug: `slug-${i}`,
      title: `站点${i}`,
    }))
    const projected = projectBriefHistoryDay(day(sites))
    expect(projected.newSites).toHaveLength(4)
    expect(projected.newSiteCount).toBe(6)
    expect(projected.newSites.map((s) => s.slug)).toEqual(['slug-0', 'slug-1', 'slug-2', 'slug-3'])
  })
})
