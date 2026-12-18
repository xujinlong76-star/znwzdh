import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * /category 筛选无匹配空态枢纽出口守卫（#844）：
 * 分类筛选没命中时空态此前只有 /search?q=…「在全站搜索」一个出口，
 * 用户无路去场景（/scenes）、平替（/similar）与标签（/tags）三个
 * P0 承接枢纽，枢纽也少一个空态内链来源。判定口径同
 * seo-collections-hub-links.test.ts：解析静态 <Link href> 与锚文本，
 * 不做源码文本顺序比较断言；实现删链或改锚文本时本守卫应变红。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..', 'src', 'app')
const LIST = path.resolve(
  HERE,
  '..',
  'src',
  'components',
  'category-index-filterable-list.tsx',
)

function parseLinks(src: string): { href: string; anchor: string }[] {
  const links: { href: string; anchor: string }[] = []
  for (const m of src.matchAll(/<Link\s+href="([^"]+)"[^>]*>([^<]+)<\/Link>/g)) {
    links.push({ href: m[1], anchor: m[2].trim() })
  }
  return links
}

describe('/category 筛选无匹配空态枢纽出口', () => {
  const src = fs.readFileSync(LIST, 'utf8')
  const links = parseLinks(src)

  it('空态保留 /search?q= 主出口并含场景/平替/标签枢纽内链', () => {
    expect(src).toContain('href={`/search?q=${encodeURIComponent(trimmedQuery)}`}')
    expect(src).toContain('在全站搜索')
    expect(links.map((l) => l.href)).toEqual(['/scenes', '/similar', '/tags'])
    expect(links.map((l) => l.anchor)).toEqual([
      '按场景找工具',
      '找相似站与平替',
      '按标签浏览',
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
