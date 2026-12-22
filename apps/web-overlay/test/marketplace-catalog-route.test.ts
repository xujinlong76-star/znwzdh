import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import MarketplaceCatalog, { generateMetadata } from '../src/app/marketplace/(catalog)/categories/all/[page]/page'

const { hubGet } = vi.hoisted(() => ({ hubGet: vi.fn() }))
vi.mock('@/lib/server/hub', () => ({ hubGet }))
vi.mock('@/lib/seo/metadata', () => ({ pageShareMetadata: async () => ({}) }))
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NEXT_NOT_FOUND') },
}))
const params = (page: string) => ({ params: Promise.resolve({ page }) })

beforeEach(() => hubGet.mockReset())
afterAll(() => vi.resetModules())

describe('marketplace catalog route', () => {
  it('outputs actual HTML anchors to long-tail detail pages and pagination, with its own canonical', async () => {
    hubGet.mockResolvedValue({
      items: [
        { slug: 'long-tail-tool', name: 'Long-tail tool', description: 'A plugin' },
        { slug: '//outside.test/C++?x#y', name: 'Encoded plugin' },
      ],
      total: 77,
    })
    const props = params('3')
    const html = renderToStaticMarkup(await MarketplaceCatalog(props))
    expect(html).toMatch(/<a\b[^>]*href="\/marketplace\/long-tail-tool"/)
    expect(html).toMatch(/<a\b[^>]*href="\/marketplace\/%2F%2Foutside\.test%2FC%2B%2B%3Fx%23y"/)
    expect(html).toContain('<a href="/marketplace/categories/all/2"')
    expect(html).toContain('<a href="/marketplace/categories/all/4"')
    expect(html).not.toContain('<script')
    await expect(generateMetadata(props)).resolves.toMatchObject({
      alternates: { canonical: '/marketplace/categories/all/3' },
      // 深分页 noindex,follow（与分类深分页同口径），follow 保长尾详情发现
      robots: { index: false, follow: true },
    })
    expect(hubGet).toHaveBeenCalledWith('/api/plugins?sort=new&limit=24&offset=48', 60)
  })

  it('keeps page 1 indexable while deep pages are noindex,follow', async () => {
    hubGet.mockResolvedValue({
      items: [{ slug: 'first-tool', name: 'First tool', description: 'A plugin' }],
      total: 77,
    })
    const meta = await generateMetadata(params('1'))
    expect(meta.alternates).toEqual({ canonical: '/marketplace/categories/all/1' })
    expect(meta.robots).toBeUndefined()
  })

  it('uses notFound on invalid and confirmed out-of-range pages, but not on upstream failures', async () => {
    await expect(MarketplaceCatalog(params('03'))).rejects.toThrow('NEXT_NOT_FOUND')
    expect(hubGet).not.toHaveBeenCalled()
    hubGet.mockResolvedValueOnce({ items: [], total: 77 })
    await expect(MarketplaceCatalog(params('5'))).rejects.toThrow('NEXT_NOT_FOUND')
    hubGet.mockResolvedValue(null)
    const props = params('3')
    expect(renderToStaticMarkup(await MarketplaceCatalog(props))).toContain('目录暂时无法加载')
    await expect(generateMetadata(props)).resolves.toMatchObject({ robots: { index: false, follow: true } })
  })

  it('gives the empty catalog hub exits instead of a dead end', async () => {
    hubGet.mockResolvedValue({ items: [], total: 0 })
    const html = renderToStaticMarkup(await MarketplaceCatalog(params('1')))
    expect(html).toContain('暂时没有公开发布的插件。')
    expect(html).toContain('href="/scenes"')
    expect(html).toContain('按场景找工具')
    expect(html).toContain('href="/similar"')
    expect(html).toContain('找相似站与平替')
    expect(html).toContain('href="/collections"')
    expect(html).toContain('浏览专题合集')
    expect(html).not.toContain('<script')
  })

  it('keeps the retry link and adds hub exits when the catalog fails to load', async () => {
    hubGet.mockResolvedValue(null)
    const html = renderToStaticMarkup(await MarketplaceCatalog(params('3')))
    expect(html).toContain('目录暂时无法加载')
    expect(html).toContain('<a href="/marketplace/categories/all/3"')
    expect(html).toContain('重试本页')
    expect(html).toContain('href="/scenes"')
    expect(html).toContain('href="/similar"')
    expect(html).toContain('href="/collections"')
  })
})
