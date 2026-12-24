/**
 * /site/[id] 相关区瘦身守卫：initialRelated 只下发卡片字段，完整
 * HubSite 的 titleEn/descriptionEn/health/facets/时间戳等不进 RSC flight。
 *
 * 变异证明：把 projectRelatedSiteCard 改回透传（如 return site / {...site}）会红：
 *  - 结构断言：输出字段集合严格等于 id/url/title/description/iconKey；
 *  - 体积断言：6 条投影体积远小于完整 HubSite 序列化；
 *  - 源码断言：page 传 projectRelatedSiteCards(context.related)、岛的
 *    initialRelated 类型为 RelatedSiteCard[]，不再整包下发 HubSite[]。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { projectRelatedSiteCard, projectRelatedSiteCards } from '../src/lib/related-site-card'
import type { HubSite } from '../src/lib/navhub-api/types'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

function makeSite(i: number): HubSite {
  return {
    id: `site-${i}`,
    url: `https://example-${i}.com`,
    title: `站点${i}`,
    titleEn: `Site ${i}`,
    description: `站点${i}的简介，介绍核心功能与适用人群。`,
    descriptionEn: `English description for site ${i} with extra detail.`,
    iconKey: `icon-${i}`,
    screenshotKey: `shot-${i}`,
    tags: ['ai', '开源'],
    categoryId: 'ai-tools',
    status: 'active',
    visitCount: 12345,
    trendScore: 0.87,
    health: { ok: true, checkedAt: 1766534400000, latencyMs: 321 } as HubSite['health'],
    source: 'manual',
    facets: { pricing: ['free'], platform: ['web'] },
    createdAt: 1700000000000,
    updatedAt: 1766534400000,
  }
}

describe('projectRelatedSiteCard', () => {
  it('只保留相关区卡片与对比勾选消费的 5 个字段', () => {
    const out = projectRelatedSiteCard(makeSite(1))
    expect(Object.keys(out).sort()).toEqual(
      ['description', 'iconKey', 'id', 'title', 'url'].sort(),
    )
    expect(out).toEqual({
      id: 'site-1',
      url: 'https://example-1.com',
      title: '站点1',
      description: '站点1的简介，介绍核心功能与适用人群。',
      iconKey: 'icon-1',
    })
  })

  it('6 条投影体积显著小于完整 HubSite', () => {
    const sites = Array.from({ length: 6 }, (_, i) => makeSite(i))
    const full = JSON.stringify(sites).length
    const slim = JSON.stringify(projectRelatedSiteCards(sites)).length
    expect(slim).toBeLessThan(full * 0.6)
  })

  it('page 与岛都走投影，不整包下发 HubSite', () => {
    const page = read('src/app/site/[id]/page.tsx')
    expect(page).toContain('initialRelated={projectRelatedSiteCards(context.related)}')
    const view = read('src/components/site-detail-view.tsx')
    expect(view).toContain('initialRelated?: RelatedSiteCard[]')
    expect(view).not.toContain('initialRelated?: HubSite[]')
  })
})
