import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_ITEM_LIST, itemListLd } from '../src/lib/seo/json-ld'

/**
 * /hot 热榜索引页 ItemList 守卫（2026-12-18，#844 SEO 切片）。
 *
 * 索引页此前只有 BreadcrumbList，榜单站点与 /site/{id} 详情的发现链
 * 在总览层断一截（/scenes、/sites、/category、/tags、/collections
 * 均已补齐）。本守卫锁四件事：
 * 1. 只列默认视图可见集（trending 且无 fq/domain 筛选），canonical
 *    收敛的变体视图不输出，避免 LD 与可见列表不一致；
 * 2. origin 只认 configuredSiteOrigin()（NAVHUB_SITE_URL 口径），
 *    禁用 siteOrigin()——读 headers() 会把静态路由拖成动态渲染；
 *    空榜/降级不输出空清单；
 * 3. helper 纯函数：空值剔除、编码、position 连续、截断；
 * 4. 无 aggregateRating 等假字段。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('/hot 索引页 ItemList 接线', () => {
  const page = overlayFile('src/app/hot/page.tsx')

  it('用既有 itemListLd + 配置口径 origin 输出 ItemList', () => {
    expect(page).toContain("import { JsonLd } from '@/components/json-ld'")
    expect(page).toContain("import { tryConfiguredSiteOrigin } from '@/lib/seo/origin'")
    expect(page).toContain("import { itemListLd } from '@/lib/seo/json-ld'")
    expect(page).toContain('const origin = tryConfiguredSiteOrigin()')
    expect(page).toContain('itemListLd(')
  })

  it('只列默认视图可见集：trending 且无 fq/domain 筛选', () => {
    expect(page).toContain(
      "initialTab === 'trending' && !initialFilterQuery && initialDomain === 'all'",
    )
    expect(page).toContain('trending.map((s) => ({ id: s.id, title: s.title }))')
  })

  it('门控：origin 缺失/变体视图/空榜不输出；禁用 siteOrigin 与假 rating', () => {
    expect(page).toContain('origin && isDefaultView && trending.length > 0')
    expect(page).not.toContain('siteOrigin()')
    expect(page).not.toContain('aggregateRating')
  })
})

describe('itemListLd 纯函数（/hot 口径）', () => {
  const ORIGIN = 'https://www.58q8.com'

  it('列站点详情 URL，position 连续，numberOfItems 一致', () => {
    const ld = itemListLd(
      ORIGIN,
      [
        { id: 'chatgpt', title: 'ChatGPT' },
        { id: 'claude', title: 'Claude' },
      ],
      '今日热榜',
    ) as { name: string; numberOfItems: number; itemListElement: Array<Record<string, unknown>> }
    expect(ld.name).toBe('今日热榜')
    expect(ld.numberOfItems).toBe(2)
    expect(ld.itemListElement[0]).toMatchObject({
      position: 1,
      name: 'ChatGPT',
      url: 'https://www.58q8.com/site/chatgpt',
    })
    expect(ld.itemListElement[1].position).toBe(2)
  })

  it('空 id/title 剔除、id 编码', () => {
    const ld = itemListLd(ORIGIN, [
      { id: 'a b', title: '甲' },
      { id: '', title: '无 id' },
      { id: 'x', title: '  ' },
    ]) as { numberOfItems: number; itemListElement: Array<Record<string, unknown>> }
    expect(ld.numberOfItems).toBe(1)
    expect(ld.itemListElement[0].url).toBe('https://www.58q8.com/site/a%20b')
  })

  it('超上限截断到 MAX_ITEM_LIST', () => {
    const many = Array.from({ length: MAX_ITEM_LIST + 5 }, (_, i) => ({
      id: `s-${i}`,
      title: `站点 ${i}`,
    }))
    const ld = itemListLd(ORIGIN, many) as { numberOfItems: number }
    expect(ld.numberOfItems).toBe(MAX_ITEM_LIST)
  })
})
