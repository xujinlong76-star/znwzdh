import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * /pack 错误态枢纽出口守卫（#844）：
 * 链接包打不开时错误态此前只有 /favorites 一个出口，
 * 坏链接访客无路去场景（/scenes）、平替（/similar）与
 * 站点目录（/sites）三个枢纽，落入死胡同。/pack 是
 * noindex 分享页，本守卫只保死胡同回收，不涉收录。
 * 判定口径同 seo-sites-filter-empty-hub-links.test.ts：
 * 解析静态 <Link href> 与锚文本，不做源码文本顺序比较
 * 断言；实现删链或改锚文本时本守卫应变红。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..', 'src', 'app')
const PAGE = path.resolve(APP_DIR, 'pack', 'page.tsx')

function parseLinks(src: string): { href: string; anchor: string }[] {
  const links: { href: string; anchor: string }[] = []
  for (const m of src.matchAll(/<Link\s+href="([^"]+)"[^>]*>([^<]+)<\/Link>/g)) {
    links.push({ href: m[1], anchor: m[2].trim() })
  }
  return links
}

describe('/pack 错误态枢纽出口', () => {
  const src = fs.readFileSync(PAGE, 'utf8')
  const links = parseLinks(src)

  it('错误态保留收藏出口并含场景/平替/站点目录枢纽内链', () => {
    expect(links.map((l) => l.href)).toEqual([
      '/favorites',
      '/scenes',
      '/similar',
      '/sites',
    ])
    expect(links.map((l) => l.anchor)).toEqual([
      '去我的收藏自己打包一个',
      '按场景找工具',
      '找相似站与平替',
      '浏览全部站点',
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
