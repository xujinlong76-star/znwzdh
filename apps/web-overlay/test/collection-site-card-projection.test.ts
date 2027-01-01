/**
 * /collections/[slug] 首屏瘦身守卫：initialSites 只下发卡片字段，
 * 完整 HubCollectionDetailSite 的 health/tags/titleEn/facets/时间戳
 * 等不进 RSC flight。
 *
 * 变异证明：把 projectCollectionSiteCard 改回透传（如 return site /
 * {...site}）会红：
 *  - 结构断言：输出字段集合严格等于
 *    id/url/title/description/iconKey/collectionNote/slug；
 *  - 体积断言：50 条投影体积远小于完整对象序列化；
 *  - 源码断言：page 传 projectCollectionSiteCards(sites)、岛的
 *    state 与重试回填都走 CollectionSiteCard 投影，不再把
 *    HubCollectionDetailSite[] 整包下发。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  projectCollectionSiteCard,
  projectCollectionSiteCards,
} from '../src/lib/collection-site-card'
import type { HubCollectionDetailSite } from '../src/lib/navhub-api/collections'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

function makeSite(i: number): HubCollectionDetailSite {
  return {
    id: `site-${i}`,
    url: `https://example-${i}.com`,
    title: `站点${i}`,
    titleEn: `Site ${i}`,
    description: `站点${i}的简介，介绍核心功能与适用人群。`,
    descriptionEn: `English description for site ${i} with extra detail.`,
    iconKey: `icon-${i}`,
    screenshotKey: `shot-${i}`,
    collectionNote: `专题备注${i}`,
    slug: `site-slug-${i}`,
    collectionSort: i,
    tags: ['ai', '开源'],
    categoryId: 'ai-tools',
    subCategoryId: 'coding',
    status: 'active',
    enabled: true,
    sort: i,
    weight: 10,
    featured: false,
    source: 'manual',
    visitCount: 12345,
    trendScore: 0.87,
    health: { ok: true, httpStatus: 200, latencyMs: 321, lastCheckedAt: 1766534400000 },
    facets: { pricing: ['free'], platform: ['web'] },
    createdAt: 1700000000000,
    updatedAt: 1766534400000,
  }
}

describe('projectCollectionSiteCard', () => {
  it('只保留卡片与筛选消费的 7 个字段（含 slug 规范内链）', () => {
    const out = projectCollectionSiteCard(makeSite(1))
    expect(Object.keys(out).sort()).toEqual(
      ['collectionNote', 'description', 'iconKey', 'id', 'slug', 'title', 'url'].sort(),
    )
    expect(out).toEqual({
      id: 'site-1',
      url: 'https://example-1.com',
      title: '站点1',
      description: '站点1的简介，介绍核心功能与适用人群。',
      iconKey: 'icon-1',
      collectionNote: '专题备注1',
      slug: 'site-slug-1',
    })
  })

  it('50 条投影体积显著小于完整 HubCollectionDetailSite', () => {
    const sites = Array.from({ length: 50 }, (_, i) => makeSite(i))
    const full = JSON.stringify(sites).length
    const slim = JSON.stringify(projectCollectionSiteCards(sites)).length
    expect(slim).toBeLessThan(full * 0.6)
  })

  it('page 与岛都走投影，不整包下发 HubCollectionDetailSite', () => {
    const page = read('src/app/collections/[slug]/page.tsx')
    expect(page).toContain('initialSites={projectCollectionSiteCards(sites)}')
    const view = read('src/app/collections/[slug]/collection-detail-view.tsx')
    expect(view).toContain('initialSites?: CollectionSiteCard[]')
    expect(view).toContain('useState<CollectionSiteCard[]>(initialSites)')
    expect(view).toContain('setSites(projectCollectionSiteCards(d.sites ?? []))')
    expect(view).not.toContain('useState<HubCollectionDetailSite[]>')
    // slug 透传守卫：ItemList 与卡片内链走规范 slug，不直拼 id
    expect(page).toContain('slug: site.slug ?? null')
    expect(view).not.toContain('"/site/" + encodeURIComponent(site.id)')
  })

  it('slug 缺失时投影为 null（内链退 id，不产死链）', () => {
    const site = makeSite(2)
    delete site.slug
    expect(projectCollectionSiteCard(site).slug).toBeNull()
  })
})
