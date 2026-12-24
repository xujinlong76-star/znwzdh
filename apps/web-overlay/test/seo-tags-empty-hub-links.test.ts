import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * /tags/[slug] 空态枢纽出口守卫（#844）：
 * 标签下暂无收录时空态此前只有 /tags 与 /videos?q=… 两个出口，
 * 标签内筛选无匹配时只有清空筛选与 /search?q=…——两处都无路去
 * 场景（/scenes）、平替（/similar）与合集（/collections）三个
 * P0 承接枢纽，枢纽也少一个空态内链来源。判定口径同
 * seo-category-filter-empty-hub-links.test.ts：解析静态
 * <Link href> 与锚文本，不做源码文本顺序比较断言；
 * 实现删链或改锚文本时本守卫应变红。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..', 'src', 'app')
const BOARD = path.resolve(
  HERE,
  '..',
  'src',
  'components',
  'tag-results-board.tsx',
)

function parseLinks(src: string): { href: string; anchor: string }[] {
  const links: { href: string; anchor: string }[] = []
  for (const m of src.matchAll(/<Link\s+href="([^"]+)"[^>]*>([^<]+)<\/Link>/g)) {
    links.push({ href: m[1], anchor: m[2].trim() })
  }
  return links
}

describe('/tags/[slug] 空态枢纽出口', () => {
  const src = fs.readFileSync(BOARD, 'utf8')
  const links = parseLinks(src)

  it('两处空态保留原主出口并各含场景/平替/合集枢纽内链', () => {
    expect(src).toContain('href={`/videos?q=${encodeURIComponent(slug)}`}')
    expect(src).toContain('href={`/search?q=${encodeURIComponent(filterQuery)}`}')
    expect(links.map((l) => l.href)).toEqual([
      '/tags',
      '/scenes',
      '/similar',
      '/collections',
      '/scenes',
      '/similar',
      '/collections',
    ])
    expect(links.map((l) => l.anchor)).toEqual([
      '浏览其他标签',
      '按场景找工具',
      '找相似站与平替',
      '浏览专题合集',
      '按场景找工具',
      '找相似站与平替',
      '浏览专题合集',
    ])
  })

  it('枢纽链为裸 URL 且目标都是 app/ 下真实路由', () => {
    for (const { href } of links) {
      expect(href).not.toContain('?')
      const routeFile = path.join(APP_DIR, ...href.split('/').filter(Boolean), 'page.tsx')
      expect(fs.existsSync(routeFile), `${href} 应有路由文件 ${routeFile}`).toBe(true)
    }
  })
})
