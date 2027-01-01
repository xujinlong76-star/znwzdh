/**
 * /hot 站点双榜瘦身投影守卫（2026-12-24 每小时维护）。
 *
 * 覆盖：
 *  - projectHotSite 只保留渲染/筛选/精选排序实际读的字段，
 *    titleEn/descriptionEn/status/source/facets/updatedAt 等冗余
 *    字段不进 flight；health/liveMetrics 只留 ok/githubStars，
 *    缺席时不带空对象。
 *  - 源码守卫：page 必须投影后才把双榜交给 HotView（直传完整
 *    trending/fresh 即变红），hot-view 客户端重取同过投影。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { projectHotSite, projectHotSites } from '../src/lib/hot-site-projection'
import { siteDetailPath } from '../src/lib/seo/site-url'
import type { HubSite } from '../src/lib/navhub-api/types'

const HERE = dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = join(HERE, '..')
const OVERLAY_ROOT = join(HERE, '..', '..', 'apps', 'web-overlay')
const readSrc = (rel: string): string | null => {
  for (const root of [WEB_ROOT, OVERLAY_ROOT]) {
    try {
      return readFileSync(join(root, rel), 'utf8')
    } catch {
      // 镜像与 overlay 双份并存时优先读镜像
    }
  }
  return null
}

const fullSite = {
  id: 'site-1',
  slug: 'example',
  url: 'https://example.com',
  title: '示例站',
  titleEn: 'Example',
  description: '一段足够长的中文简介用于精选评分',
  descriptionEn: 'English description',
  iconKey: 'icon-1',
  screenshotKey: 'shot-1',
  tags: ['开源', 'AI'],
  categoryId: 'ai-tools',
  status: 'active',
  visitCount: 12,
  trendScore: 3.5,
  health: { ok: true, httpStatus: 200, latencyMs: 120, lastCheckedAt: 1 },
  source: 'manual',
  facets: { pricing: ['free'] },
  liveMetrics: { githubStars: 4200, latestVersion: '1.2.3', license: 'MIT' },
  createdAt: 1700000000000,
  updatedAt: 1700000001000,
} as unknown as HubSite

describe('projectHotSite', () => {
  it('只保留消费面字段，冗余字段不保留', () => {
    const card = projectHotSite(fullSite)
    expect(Object.keys(card).sort()).toEqual(
      [
        'categoryId',
        'createdAt',
        'description',
        'health',
        'iconKey',
        'id',
        'liveMetrics',
        'slug',
        'tags',
        'title',
        'trendScore',
        'url',
        'visitCount',
      ].sort(),
    )
    expect(card.health).toEqual({ ok: true })
    expect(card.liveMetrics).toEqual({ githubStars: 4200 })
    expect(card.tags).toEqual(['开源', 'AI'])
  })

  it('卡片详情链接优先使用 slug，缺失时回退到 id', () => {
    expect(siteDetailPath(projectHotSite(fullSite))).toBe('/site/example')
    expect(siteDetailPath(projectHotSite({ ...fullSite, slug: null }))).toBe('/site/site-1')
  })

  it('health/liveMetrics 缺席时不带空对象', () => {
    const bare = { ...fullSite, health: undefined, liveMetrics: undefined } as HubSite
    const card = projectHotSite(bare)
    expect('health' in card).toBe(false)
    expect('liveMetrics' in card).toBe(false)
  })

  it('projectHotSites 逐条投影且保序', () => {
    const cards = projectHotSites([fullSite, { ...fullSite, id: 'site-2' } as HubSite])
    expect(cards.map((c) => c.id)).toEqual(['site-1', 'site-2'])
  })
})

describe('/hot 投影接线守卫', () => {
  it('page 投影后才下发双榜，不直传完整对象', () => {
    const page = readSrc('src/app/hot/page.tsx')
    expect(page).not.toBeNull()
    expect(page).toContain('initialTrending={projectHotSites(trending)}')
    expect(page).toContain('initialFresh={projectHotSites(fresh)}')
    expect(page).not.toContain('initialTrending={trending}')
    expect(page).not.toContain('initialFresh={fresh}')
  })

  it('hot-view 客户端重取同过投影', () => {
    const view = readSrc('src/app/hot/hot-view.tsx')
    expect(view).not.toBeNull()
    expect(view).toContain('href={siteDetailPath(site)}')
    expect(view).toContain('setTrending(projectHotSites(t.sites))')
    expect(view).toContain('setFresh(projectHotSites(f))')
  })
})
