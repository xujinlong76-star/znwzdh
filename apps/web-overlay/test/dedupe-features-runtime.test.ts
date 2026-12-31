/**
 * 全站重复功能去重运行时覆盖测试（配合 dedupe-features-guard.test.ts 静态结构守卫）。
 *
 * 1) dedupeSiteDetailSections：平替 > 同分类（全重叠保底）> KNN 向量相似；
 * 2) RelatedTags：SSR 实渲截断态 showViewAll={false} 不再输出重复 /search?tag= 出口；
 * 3) GlobalTopBar：依赖已由其他测试覆盖，这里聚焦本次提取/改造模块真实行为。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { dedupeSiteDetailSections } from '../src/lib/site-detail-dedupe'
import { RelatedTags } from '../src/components/related-tags'

describe('dedupeSiteDetailSections（详情页三区跨板块去重）', () => {
  it('按平替 > 同分类相关 > KNN 顺序去重并排除自身与空 targetId', () => {
    const out = dedupeSiteDetailSections({
      siteId: 'self',
      altTargetIds: ['a1', null, undefined, 'a2'],
      altFallbackIds: ['af1'],
      rawRelated: [
        { id: 'a1', title: '平替重叠' },
        { id: 'r1', title: '同分类1' },
        { id: 'af1', title: '兜底重叠' },
        { id: 'r2', title: '同分类2' },
      ],
      similar: [
        { id: 'self', title: '自身' },
        { id: 'a2', title: '平替重叠' },
        { id: 'af1', title: '兜底重叠' },
        { id: 'r1', title: '同分类重叠' },
        { id: 'k1', title: 'KNN增量1' },
        { id: 'k2', title: 'KNN增量2' },
      ],
    })
    expect([...out.shownAltIds]).toEqual(['a1', 'a2', 'af1'])
    expect(out.relatedCandidates.map((x) => x.id)).toEqual(['r1', 'r2'])
    expect(out.dedupedSimilar.map((x) => x.id)).toEqual(['k1', 'k2'])
  })

  it('rawRelated 全与平替重叠时保留 rawRelated 保底防空 SSR 内链，并按上限截断', () => {
    const rawRelated = Array.from({ length: 8 }, (_, i) => ({ id: `a${i}` }))
    const out = dedupeSiteDetailSections({
      siteId: 'self',
      altTargetIds: rawRelated.map((r) => r.id),
      altFallbackIds: [],
      rawRelated,
      similar: [{ id: 'a0' }, { id: 'k1' }],
      relatedLimit: 6,
    })
    expect(out.relatedCandidates.map((x) => x.id)).toEqual(['a0', 'a1', 'a2', 'a3', 'a4', 'a5'])
    expect(out.dedupedSimilar.map((x) => x.id)).toEqual(['k1'])
  })
})

describe('RelatedTags SSR（标签页截断态去重出口）', () => {
  const sample = [{ id: 't1', slug: 'ai', name: 'AI', group: 'tech', color: null, sharedSites: 12 }]

  it('默认渲染「查看全部」/search?tag= 链接', () => {
    const html = renderToStaticMarkup(createElement(RelatedTags, { tagSlug: '智能体', related: sample }))
    expect(html).toContain('/search?tag=%E6%99%BA%E8%83%BD%E4%BD%93')
    expect(html).toContain('/tags/ai')
  })

  it('showViewAll={false} 时仅保留相关标签，不渲染重复 /search?tag= 出口', () => {
    const html = renderToStaticMarkup(
      createElement(RelatedTags, { tagSlug: '智能体', related: sample, showViewAll: false }),
    )
    expect(html).not.toContain('/search?tag=')
    expect(html).toContain('/tags/ai')
  })

  it('related 为空或 null 时返回空字符串', () => {
    expect(renderToStaticMarkup(createElement(RelatedTags, { tagSlug: 'x', related: null }))).toBe('')
    expect(renderToStaticMarkup(createElement(RelatedTags, { tagSlug: 'x', related: [] }))).toBe('')
  })
})
