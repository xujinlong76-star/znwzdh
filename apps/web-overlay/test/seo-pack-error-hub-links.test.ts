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

// 真渲染守卫（#991 覆盖率门禁）：静态解析不执行组件，新增 JSX 行
// 覆盖为 0。错误态已抽为 PackErrorState 纯展示组件，这里真渲染它，
// 断言四枢纽 href 与锚文本真的出现在 HTML 里（删链/改锚文本即红）。
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { vi, afterAll } from 'vitest'

afterAll(() => {
  vi.resetModules()
})

vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      React.createElement('a', { href: typeof href === 'string' ? href : '#', ...props }, children),
  }
})
vi.mock('lucide-react', async () => {
  const React = await import('react')
  const stub = () => React.createElement('svg')
  return {
    AlertTriangle: stub,
    ArrowLeft: stub,
    CheckCircle2: stub,
    Download: stub,
    ExternalLink: stub,
    Link2: stub,
    Package: stub,
  }
})
vi.mock('@/components/site-outbound-link', () => ({ SiteOutboundLink: () => null }))
vi.mock('@/components/site-favicon', () => ({ SiteFavicon: () => null }))
vi.mock('@/components/ui/container', async () => {
  const React = await import('react')
  return {
    Container: ({ children, ...props }: { children?: React.ReactNode }) =>
      React.createElement('main', props, children),
  }
})
vi.mock('@/hooks/useFavorites', () => ({
  useFavorites: () => ({ ready: false, items: [], importJson: () => ({ ok: false }) }),
}))
vi.mock('@/lib/navhub-api/catalog', () => ({ fetchSite: async () => null }))
vi.mock('@/lib/navhub-api/search', () => ({ reportClick: () => {} }))
vi.mock('@/lib/offline-recent', () => ({ recordOfflineVisit: () => {} }))
vi.mock('@/lib/identity', () => ({ getIdentity: () => 'test' }))

describe('/pack 错误态真渲染', () => {
  it('渲染出原因与四枢纽出口 href/锚文本', async () => {
    const { PackErrorState } = await import('../src/app/pack/page')
    const html = renderToStaticMarkup(
      createElement(PackErrorState, { reason: '测试原因：链接已损坏' }),
    )
    expect(html).toContain('测试原因：链接已损坏')
    for (const [href, anchor] of [
      ['/favorites', '去我的收藏自己打包一个'],
      ['/scenes', '按场景找工具'],
      ['/similar', '找相似站与平替'],
      ['/sites', '浏览全部站点'],
    ]) {
      expect(html).toContain(`href="${href}"`)
      expect(html).toContain(anchor)
    }
  })
})
