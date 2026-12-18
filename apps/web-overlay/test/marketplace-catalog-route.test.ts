import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MarketplaceCatalog, { generateMetadata } from '../src/app/marketplace/(catalog)/categories/all/[page]/page'

const { hubGet } = vi.hoisted(() => ({ hubGet: vi.fn() }))
vi.mock('@/lib/server/hub', () => ({ hubGet }))
vi.mock('@/lib/seo/metadata', () => ({ pageShareMetadata: async () => ({}) }))
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NEXT_NOT_FOUND') },
}))
const params = (page: string) => ({ params: Promise.resolve({ page }) })

beforeEach(() => hubGet.mockReset())

describe('marketplace catalog route', () => {
  it('outputs actual HTML anchors to long-tail detail pages and pagination, with its own canonical', async () => {
    hubGet.mockResolvedValue({
      items: [{ slug: 'long-tail-tool', name: 'Long-tail tool', description: 'A plugin' }],
      total: 77,
    })
    const props = params('3')
    const html = renderToStaticMarkup(await MarketplaceCatalog(props))
    expect(html).toContain('<a href="/marketplace/long-tail-tool"')
    expect(html).toContain('<a href="/marketplace/categories/all/2"')
    expect(html).toContain('<a href="/marketplace/categories/all/4"')
    expect(html).not.toContain('<script')
    await expect(generateMetadata(props)).resolves.toMatchObject({
      alternates: { canonical: '/marketplace/categories/all/3' },
    })
    expect(hubGet).toHaveBeenCalledWith('/api/plugins?sort=new&limit=24&offset=48', 60)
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
})
