import { describe, expect, it } from 'vitest'
import {
  projectSimilarReport,
  projectSimilarSiteCard,
} from '../src/lib/similar-report-card'
import type { HubSimilarSitesReport } from '../src/lib/navhub-api/similar'
import type { HubSite } from '../src/lib/navhub-api/types'

const fullSite = (id: string): HubSite =>
  ({
    id,
    slug: `slug-${id}`,
    url: `https://${id}.example.com`,
    title: `站点${id}`,
    titleEn: `Site ${id}`,
    description: '中文描述',
    descriptionEn: '不应进首屏的英文描述',
    iconKey: `icon-${id}`,
    screenshotKey: '不应进首屏的截图键',
    tags: ['AI', '工具'],
    categoryId: 'cat-1',
    status: 'active',
    visitCount: 9999,
    trendScore: 2.5,
    health: {
      ok: true,
      httpStatus: 200,
      latencyMs: 123,
      redirectTo: null,
      error: null,
      lastCheckedAt: 1700000000000,
    },
    source: '不应进首屏的来源',
    facets: { pricing: ['free'] },
    relations: [{ id: 'r1' }],
    liveMetrics: { githubStars: 42, openSource: true, license: 'MIT' },
    createdAt: 1700000000000,
    updatedAt: 1700000001000,
  }) as unknown as HubSite

const match = (id: string) => ({
  site: fullSite(id),
  categoryName: 'AI 工具',
  parentCategoryName: null,
  similarityPercent: 88,
  siteRank: 3,
  categoryRank: 1,
  sameCategory: true,
  sameParentCategory: true,
  relationType: null,
  relationNote: null,
  isOpenSource: true,
  isHealthy: true,
  isSameBrand: false,
  sharedTags: ['AI'],
  uniqueTags: ['独有'],
  sharedFacets: [],
  reasons: ['标签重合'],
  breakdown: { tags: 1, semantic: 2, category: 3, facets: 4, graph: 5 },
})

describe('projectSimilarReport（相似报告首屏投影）', () => {
  it('site 只保留客户端消费字段，match 渲染字段全保留', () => {
    const report = {
      matchType: 'exact-site',
      query: 'chatgpt.com',
      target: {
        site: fullSite('target'),
        categoryName: 'AI 工具',
        parentCategoryName: null,
        siteRank: 1,
        totalActiveSites: 7000,
        categoryRank: 1,
        categoryTotal: 100,
        isOpenSource: false,
      },
      summary: { totalFound: 2 },
      items: [match('a')],
      ecosystemItems: [match('b')],
    } as unknown as HubSimilarSitesReport

    const projected = projectSimilarReport(report)
    for (const site of [
      projected.target!.site,
      projected.items[0]!.site,
      projected.ecosystemItems![0]!.site,
    ]) {
      expect(Object.keys(site).sort()).toEqual(
        [
          'categoryId',
          'description',
          'health',
          'iconKey',
          'id',
          'liveMetrics',
          'slug',
          'tags',
          'title',
          'titleEn',
          'trendScore',
          'url',
        ].sort(),
      )
      expect(site.slug).toMatch(/^slug-/)
      expect(site.health).toEqual({ ok: true, latencyMs: 123 })
      expect(site.liveMetrics).toEqual({ openSource: true })
    }
    // match 级渲染字段不丢
    expect(projected.items[0]!.similarityPercent).toBe(88)
    expect(projected.items[0]!.breakdown).toEqual({
      tags: 1,
      semantic: 2,
      category: 3,
      facets: 4,
      graph: 5,
    })
    expect(projected.target!.totalActiveSites).toBe(7000)
    // 原报告不被改写（服务端 metadata/JSON-LD 仍读全量）
    expect(report.items[0]!.site.descriptionEn).toBe('不应进首屏的英文描述')
  })

  it('target 为 null、无 ecosystemItems、无 health/liveMetrics 时安全', () => {
    const bare = fullSite('bare')
    delete (bare as { health?: unknown }).health
    delete (bare as { liveMetrics?: unknown }).liveMetrics
    expect(projectSimilarSiteCard(bare).health).toBeUndefined()
    expect(projectSimilarSiteCard(bare).liveMetrics).toBeUndefined()

    const report = {
      matchType: 'topic-discovery',
      query: 'x',
      target: null,
      summary: { totalFound: 0 },
      items: [],
    } as unknown as HubSimilarSitesReport
    const projected = projectSimilarReport(report)
    expect(projected.target).toBeNull()
    expect(projected.items).toEqual([])
    expect(projected.ecosystemItems).toBeUndefined()
  })
})
