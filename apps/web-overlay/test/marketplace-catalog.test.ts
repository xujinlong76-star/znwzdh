import { describe, expect, it } from 'vitest'
import {
  marketplaceCatalogHref,
  marketplaceCatalogIsMissing,
  marketplaceCatalogPage,
  marketplaceCatalogQuery,
  parseMarketplaceCatalogPage,
} from '../src/lib/plugins/marketplace-catalog'

const items = Array.from({ length: 77 }, (_, i) => ({
  slug: `plugin-${i + 1}`,
  name: `Plugin ${i + 1}`,
  description: 'A public plugin',
  manifest: { omitted: true },
}))
const payload = (page: number) => ({ items: items.slice((page - 1) * 24, page * 24), total: items.length })

describe('public marketplace catalog pagination', () => {
  it('bounds offsets and rejects noncanonical pages without querying the hub', () => {
    expect(['1', '4', '250'].map(parseMarketplaceCatalogPage)).toEqual([1, 4, 250])
    expect(['', '01', '0', '-1', '1.5', '1x', '251', '1000000'].map(parseMarketplaceCatalogPage))
      .toEqual(Array(8).fill(null))
    expect(marketplaceCatalogQuery(4)).toBe('/api/plugins?sort=new&limit=24&offset=72')
  })

  it('exposes all 77 detail links via the previous/next chain without sending manifests', () => {
    const visited: string[] = []
    for (const page of [1, 2, 3, 4]) {
      const result = marketplaceCatalogPage(payload(page), page)
      expect(result.status).toBe('ok')
      if (result.status !== 'ok') throw new Error('Expected a populated catalog')
      expect(result.items).toHaveLength(page === 4 ? 5 : 24)
      expect(result.previous).toBe(page === 1 ? null : marketplaceCatalogHref(page - 1))
      expect(result.next).toBe(page === 4 ? null : marketplaceCatalogHref(page + 1))
      expect(result.items[0]).not.toHaveProperty('manifest')
      visited.push(...result.items.map((item) => item.href))
    }
    expect(visited).toEqual(items.map((item) => `/marketplace/${item.slug}`))
  })

  it('uses only a confirmed successful empty probe to make a deep page a hard 404', () => {
    expect(marketplaceCatalogQuery(5, 1)).toBe('/api/plugins?sort=new&limit=1&offset=96')
    expect(marketplaceCatalogIsMissing(200, { items: [], total: 77 }, 5)).toBe(true)
    expect(marketplaceCatalogIsMissing(200, { items: [], total: 77 }, 4)).toBe(false)
    expect(marketplaceCatalogIsMissing(503, { items: [], total: 77 }, 5)).toBe(false)
    expect(marketplaceCatalogIsMissing(null, null, 5)).toBe(false)
    expect(marketplaceCatalogIsMissing(200, { items: [], total: 0 }, 1)).toBe(false)
  })

  it('distinguishes empty or out-of-range pages from transient or inconsistent responses', () => {
    expect(marketplaceCatalogPage(payload(5), 5)).toEqual({ status: 'missing' })
    expect(marketplaceCatalogPage({ items: [], total: 0 }, 1)).toEqual({ status: 'empty' })
    expect(marketplaceCatalogPage({ items: [], total: 77 }, 2)).toEqual({ status: 'failed' })
    expect(marketplaceCatalogPage({ items: [{ slug: '..', name: 'Invalid' }], total: 1 }, 1))
      .toEqual({ status: 'failed' })
    expect(marketplaceCatalogPage(null, 2)).toEqual({ status: 'failed' })
    expect(marketplaceCatalogPage({ items: [], total: '77' }, 2)).toEqual({ status: 'failed' })
  })
})
