import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * /hot 三主空态枢纽出口守卫（#844）：
 * 访问量/新入库/插件排行三主空态此前各只有一个出口
 * （/、/tags、/marketplace），榜单无数据时无路去场景
 * （/scenes）、平替（/similar）与合集（/collections）三个
 * P0 承接枢纽，枢纽也少一个空态内链来源。判定口径同
 * seo-sites-filter-empty-hub-links.test.ts：解析静态
 * <Link href> 与锚文本；实现删链、改锚文本或少挂一处
 * 空态时本守卫应变红。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..', 'src', 'app')
const HOT_VIEW = path.resolve(HERE, '..', 'src', 'app', 'hot', 'hot-view.tsx')
const HUB_LINKS = path.resolve(HERE, '..', 'src', 'app', 'hot', 'hot-empty-hub-links.tsx')

function parseLinks(src: string): { href: string; anchor: string }[] {
  const links: { href: string; anchor: string }[] = []
  for (const m of src.matchAll(/<Link\s+href="([^"]+)"[^>]*>([^<]+)<\/Link>/g)) {
    links.push({ href: m[1], anchor: m[2].trim() })
  }
  return links
}

describe('/hot 三主空态枢纽出口', () => {
  const src = fs.readFileSync(HOT_VIEW, 'utf8')
  const helper = fs.readFileSync(HUB_LINKS, 'utf8')
  const helperStart = helper.indexOf('export function HotEmptyHubLinks()')
  const links = parseLinks(helper)

  it('枢纽链含场景/平替/合集且锚文本为关键词', () => {
    expect(helperStart).toBeGreaterThan(-1)
    expect(links.map((l) => l.href)).toEqual([
      '/scenes',
      '/similar',
      '/collections',
    ])
    expect(links.map((l) => l.anchor)).toEqual([
      '按场景找工具',
      '找相似站与平替',
      '浏览专题合集',
    ])
  })

  it('三主空态都挂枢纽链且保留各自原主出口', () => {
    expect(src.match(/<HotEmptyHubLinks \/>/g)).toHaveLength(3)
    expect(src).toContain('<Link href="/">去主页浏览全部站点</Link>')
    expect(src).toContain('<Link href="/tags">浏览标签云</Link>')
    expect(src).toContain('<Link href="/marketplace">去插件市场</Link>')
  })

  it('枢纽链为裸 URL 且目标都是 app/ 下真实路由', () => {
    for (const { href } of links) {
      expect(href).not.toContain('?')
      const routeFile = path.join(APP_DIR, ...href.split('/').filter(Boolean), 'page.tsx')
      expect(fs.existsSync(routeFile), `${href} 应有路由文件 ${routeFile}`).toBe(true)
    }
  })
})
