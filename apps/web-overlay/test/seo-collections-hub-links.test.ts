import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * /collections 页头枢纽出口守卫（#844）：
 * 页头此前只有「返回主页」链，专题列表访客无路去场景（/scenes）与
 * 平替（/similar）两个 P0 承接枢纽，枢纽也少一个专题页内链来源。
 * 页头无条件渲染、服务端取数经 props 下发，链接进 SSR 首屏 HTML；
 * 实现删链或改锚文本时本守卫应变红。判定口径同
 * seo-compare-empty-hub-links.test.ts：截 nav 块解析链接，不做
 * 源码文本 indexOf 顺序断言（伪守卫 C1）。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..', 'src', 'app')
const BOARD = path.resolve(HERE, '..', 'src', 'components', 'collection-board.tsx')

function parseLinks(src: string): { href: string; anchor: string }[] {
  const links: { href: string; anchor: string }[] = []
  for (const m of src.matchAll(/<Link\s+href="([^"]+)"[^>]*>([^<]+)<\/Link>/g)) {
    links.push({ href: m[1], anchor: m[2].trim() })
  }
  return links
}

describe('/collections 页头枢纽出口', () => {
  const src = fs.readFileSync(BOARD, 'utf8')
  const nav = src.match(/<nav aria-label="工具发现入口"[^>]*>([\s\S]*?)<\/nav>/)
  const links = nav ? parseLinks(nav[1]) : []

  it('页头含工具发现入口 nav 与场景/平替枢纽内链', () => {
    expect(nav).not.toBeNull()
    expect(links.map((l) => l.href)).toEqual(['/scenes', '/similar'])
    expect(links[0].anchor).toBe('场景工作流找工具')
    expect(links[1].anchor).toBe('找平替工具')
  })

  it('枢纽链为裸 URL 且目标都是 app/ 下真实路由', () => {
    for (const { href } of links) {
      expect(href).not.toContain('?')
      const routeFile = path.join(APP_DIR, ...href.split('/').filter(Boolean), 'page.tsx')
      expect(fs.existsSync(routeFile), `${href} 应有路由文件 ${routeFile}`).toBe(true)
    }
  })
})
