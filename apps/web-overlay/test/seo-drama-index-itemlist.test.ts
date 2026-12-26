import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_ITEM_LIST, itemListLd } from '../src/lib/seo/json-ld'

/**
 * /drama 短剧专区索引页 ItemList 守卫（2026-12-19，#844 SEO 切片）。
 *
 * /drama 在 sitemap STATIC_PATHS 且 footer 有入链，但此前只有
 * BreadcrumbList，平台与 /site/{id} 详情的发现链在专区层断一截
 * （/hot、/category、/tags、/collections、/videos 均已补齐或在途）。
 * 本守卫锁四件事：
 * 1. 只列观众入口（group !== 'creators'），与 generateMetadata
 *    平台数同口径，创作者入口不混入；
 * 2. origin 只认 configuredSiteOrigin()（NAVHUB_SITE_URL 口径），
 *    禁用 siteOrigin()——读 headers() 会把静态路由拖成动态渲染；
 *    空榜不输出空清单；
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

describe('/drama 索引页 ItemList 接线', () => {
  const page = overlayFile('src/app/drama/page.tsx')

  it('用既有 itemListLd + 配置口径 origin 输出 ItemList', () => {
    expect(page).toContain('import { JsonLd } from "@/components/json-ld"')
    expect(page).toContain('import { tryConfiguredSiteOrigin } from "@/lib/seo/origin"')
    expect(page).toContain('import { itemListLd } from "@/lib/seo/json-ld"')
    expect(page).toContain('const origin = tryConfiguredSiteOrigin()')
    expect(page).toContain('itemListLd(')
  })

  it('只列观众入口：group !== creators，与元数据平台数同口径', () => {
    expect(page).toContain('sites.filter((s) => s.group !== "creators")')
    expect(page).toContain('audienceSites.map((s) => ({ id: s.id, title: s.title }))')
  })

  it('门控：origin 缺失/空榜不输出；禁用 siteOrigin 与假 rating', () => {
    expect(page).toContain('origin && audienceSites.length > 0')
    expect(page).not.toContain('siteOrigin()')
    expect(page).not.toContain('aggregateRating')
  })
})

describe('itemListLd 纯函数（/drama 口径）', () => {
  const ORIGIN = 'https://www.58q8.com'

  it('列站点详情 URL，position 连续，numberOfItems 一致', () => {
    const ld = itemListLd(
      ORIGIN,
      [
        { id: 'nav-aaa', title: '红果短剧' },
        { id: 'nav-bbb', title: '抖音' },
      ],
      '短剧平台',
    ) as { name: string; numberOfItems: number; itemListElement: Array<Record<string, unknown>> }
    expect(ld.name).toBe('短剧平台')
    expect(ld.numberOfItems).toBe(2)
    expect(ld.itemListElement[0]).toMatchObject({
      position: 1,
      name: '红果短剧',
      url: 'https://www.58q8.com/site/nav-aaa',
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
      title: `平台 ${i}`,
    }))
    const ld = itemListLd(ORIGIN, many) as { numberOfItems: number }
    expect(ld.numberOfItems).toBe(MAX_ITEM_LIST)
  })
})
