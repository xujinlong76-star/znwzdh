import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { marketplaceKindHref } from '../src/lib/plugins/marketplace-categories'
import { MARKETPLACE_KINDS } from '../src/lib/plugins/marketplace-filters'

/**
 * SEO 内链：插件详情页 kind 徽章必须是分类筛选内链，不是纯文本徽章。
 *
 * 详情页是插件的落地页，kind 徽章此前只展示分类名、不给出口：爬虫与用户
 * 都无法从详情回到同类插件列表。徽章外包 Link 指向
 * `/marketplace?kind=<kind>`（marketplaceKindHref 唯一事实源，复用既有
 * kind 参数，不引入新参数）；筛选参数页维持市场页既有 noindex,follow
 * 口径，本切片不新增可索引参数页。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('marketplaceKindHref 五 kind 映射', () => {
  it.each([
    ['site-pack', '/marketplace?kind=site-pack'],
    ['workspace-preset', '/marketplace?kind=workspace-preset'],
    ['theme', '/marketplace?kind=theme'],
    ['search-pack', '/marketplace?kind=search-pack'],
    ['bundle', '/marketplace?kind=bundle'],
  ] as const)('%s → %s', (kind, href) => {
    expect(marketplaceKindHref(kind)).toBe(href)
  })

  it('覆盖 MARKETPLACE_KINDS 全部 kind 且只带 kind 参数', () => {
    expect(MARKETPLACE_KINDS).toHaveLength(5)
    for (const kind of MARKETPLACE_KINDS) {
      const url = new URL(marketplaceKindHref(kind), 'http://localhost')
      expect(url.pathname).toBe('/marketplace')
      expect([...url.searchParams.keys()]).toEqual(['kind'])
      expect(url.searchParams.get('kind')).toBe(kind)
    }
  })
})

describe('插件详情 kind 徽章内链接线', () => {
  const detail = overlayFile('src/app/marketplace/[slug]/plugin-detail-view.tsx')

  it('导入 marketplaceKindHref 且以 plugin.kind 构造 href', () => {
    expect(detail).toContain(
      "import { marketplaceKindHref } from '@/lib/plugins/marketplace-categories'",
    )
    expect(detail).toContain('href={marketplaceKindHref(plugin.kind)}')
  })

  it('Link 包裹 kind Badge（锚文本为分类名，带 aria-label）', () => {
    const linkAt = detail.indexOf('<Link href={marketplaceKindHref(plugin.kind)}')
    const badgeAt = detail.indexOf('<Badge', linkAt)
    const labelAt = detail.indexOf('{pluginKindLabel(plugin.kind)}', badgeAt)
    const closeAt = detail.indexOf('</Badge></Link>', labelAt)
    expect(linkAt).toBeGreaterThan(-1)
    expect(badgeAt).toBeGreaterThan(linkAt)
    expect(labelAt).toBeGreaterThan(badgeAt)
    expect(closeAt).toBeGreaterThan(labelAt)
    expect(detail).toContain('查看全部${pluginKindLabel(plugin.kind)}插件')
  })
})
