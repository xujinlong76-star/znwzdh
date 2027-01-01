/**
 * /tags/[slug] 首屏瘦身守卫：initialSites 只下发卡片字段，完整 HubSite
 * 的 titleEn/descriptionEn/health/facets/时间戳等不进 RSC flight。
 *
 * 变异证明：把 projectTagSiteCard 改回透传（如 return site / {...site}）会红：
 *  - 结构断言：输出字段集合严格等于 id/slug/url/title/description/iconKey/tags/status
 *    （slug 必须透传：卡片详情链与 ItemList 出规范 /site/{slug}，漏掉即全量 UUID 一跳 301）；
 *  - 体积断言：100 条投影体积远小于完整 HubSite 序列化；
 *  - 源码断言：page 传 projectTagSiteCards(sites)、岛的 state 与重试回填
 *    都走 TagSiteCard 投影，不再把 HubSite[] 整包下发。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { projectTagSiteCard, projectTagSiteCards } from '../src/lib/tag-site-card'
import type { HubSite } from '../src/lib/navhub-api/types'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

function makeSite(i: number): HubSite {
  return {
    id: `site-${i}`,
    slug: `site-slug-${i}`,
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

describe('projectTagSiteCard', () => {
  it('只保留卡片与筛选消费的 8 个字段（含 slug 详情链）', () => {
    const out = projectTagSiteCard(makeSite(1))
    expect(Object.keys(out).sort()).toEqual(
      ['description', 'iconKey', 'id', 'slug', 'status', 'tags', 'title', 'url'].sort(),
    )
    expect(out).toEqual({
      id: 'site-1',
      slug: 'site-slug-1',
      url: 'https://example-1.com',
      title: '站点1',
      description: '站点1的简介，介绍核心功能与适用人群。',
      iconKey: 'icon-1',
      tags: ['ai', '开源'],
      status: 'active',
    })
  })

  it('100 条投影体积显著小于完整 HubSite', () => {
    const sites = Array.from({ length: 100 }, (_, i) => makeSite(i))
    const full = JSON.stringify(sites).length
    const slim = JSON.stringify(projectTagSiteCards(sites)).length
    expect(slim).toBeLessThan(full * 0.6)
  })

  it('page 与岛都走投影，不整包下发 HubSite', () => {
    const page = read('src/app/tags/[slug]/page.tsx')
    expect(page).toContain('initialSites={projectTagSiteCards(sites)}')
    // ItemList JSON-LD 同样传 slug，出规范详情 URL 不走 UUID 一跳
    expect(page).toContain('({ id: site.id, slug: site.slug, title: site.title })')
    const board = read('src/components/tag-results-board.tsx')
    expect(board).toContain('initialSites: TagSiteCard[]')
    expect(board).toContain('useState<TagSiteCard[]>(initialSites)')
    expect(board).toContain('projectTagSiteCards(')
    expect(board).not.toContain('useState<HubSite[]>')
  })
})
