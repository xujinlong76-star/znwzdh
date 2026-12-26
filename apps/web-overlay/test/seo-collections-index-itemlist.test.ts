import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_ITEM_LIST, collectionItemListLd } from '../src/lib/seo/json-ld'

/**
 * /collections 合集索引页 ItemList 守卫（2026-12-18，#844 SEO 切片）。
 *
 * 索引页此前只有 BreadcrumbList，合集详情页已有 ItemList，发现链在
 * 总览层断一截（/scenes、/sites、/category、/tags 均已补齐，本页为
 * 索引层最后一块）。本守卫锁四件事：
 * 1. 只列可见集（siteCount !== 0，与 collection-board 同口径），
 *    空专题不进清单；降级/空集不输出空清单；
 * 2. origin 只认 configuredSiteOrigin()（NAVHUB_SITE_URL 口径），
 *    禁用 siteOrigin()——读 headers() 会把静态路由拖成动态渲染；
 * 3. helper 纯函数：slug 去重、空值剔除、编码、position 连续、截断；
 * 4. 无 aggregateRating 等假字段。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('/collections 索引页 ItemList 接线', () => {
  const page = overlayFile('src/app/collections/page.tsx')

  it('用新 helper + 配置口径 origin 输出 ItemList', () => {
    expect(page).toContain("import { JsonLd } from '@/components/json-ld'")
    expect(page).toContain("import { tryConfiguredSiteOrigin } from '@/lib/seo/origin'")
    expect(page).toContain("import { collectionItemListLd } from '@/lib/seo/json-ld'")
    expect(page).toContain('const origin = tryConfiguredSiteOrigin()')
    expect(page).toContain('collectionItemListLd(')
  })

  it('只列可见集：siteCount !== 0 与可见 DOM 同口径', () => {
    expect(page).toContain('c.siteCount !== 0')
    expect(page).toContain('visibleCols.map((c) => ({ slug: c.slug, title: c.title }))')
  })

  it('门控：origin 缺失或空集不输出；禁用 siteOrigin 与假 rating', () => {
    expect(page).toContain('origin && visibleCols.length > 0')
    expect(page).not.toContain('siteOrigin()')
    expect(page).not.toContain('aggregateRating')
  })
})

describe('collectionItemListLd 纯函数', () => {
  const ORIGIN = 'https://www.58q8.com'

  it('列合集详情 URL，position 连续，numberOfItems 一致', () => {
    const ld = collectionItemListLd(ORIGIN, [
      { slug: 'ai-video', title: 'AI 视频' },
      { slug: 'free-tools', title: '免费工具' },
    ]) as { numberOfItems: number; itemListElement: Array<Record<string, unknown>> }
    expect(ld.numberOfItems).toBe(2)
    expect(ld.itemListElement[0]).toMatchObject({
      position: 1,
      name: 'AI 视频',
      url: 'https://www.58q8.com/collections/ai-video',
    })
    expect(ld.itemListElement[1].position).toBe(2)
  })

  it('slug 去重、空 slug/title 剔除、slug 编码', () => {
    const ld = collectionItemListLd(ORIGIN, [
      { slug: 'a b', title: '甲' },
      { slug: 'a b', title: '甲重复' },
      { slug: '', title: '无 slug' },
      { slug: 'x', title: '  ' },
    ]) as { numberOfItems: number; itemListElement: Array<Record<string, unknown>> }
    expect(ld.numberOfItems).toBe(1)
    expect(ld.itemListElement[0].url).toBe('https://www.58q8.com/collections/a%20b')
  })

  it('超上限截断到 MAX_ITEM_LIST', () => {
    const many = Array.from({ length: MAX_ITEM_LIST + 5 }, (_, i) => ({
      slug: `c-${i}`,
      title: `合集 ${i}`,
    }))
    const ld = collectionItemListLd(ORIGIN, many) as { numberOfItems: number }
    expect(ld.numberOfItems).toBe(MAX_ITEM_LIST)
  })
})
