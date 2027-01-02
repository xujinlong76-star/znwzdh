import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MARKETPLACE_SORT,
  buildMarketplaceQuery,
  parseMarketplaceFilters,
} from '../src/lib/plugins/marketplace-filters.ts'

describe('marketplace filters URL contract', () => {
  it('parses search, kind and sort for unified-search deep links', () => {
    expect(parseMarketplaceFilters('?q=%E5%BC%80%E5%8F%91%E8%80%85&kind=theme&sort=rating')).toEqual({
      kind: 'theme',
      invalidKind: '',
      q: '开发者',
      sort: 'rating',
      starred: false,
    })
  })

  it('accepts bundle kind deep links', () => {
    expect(parseMarketplaceFilters('?kind=bundle')).toEqual({
      kind: 'bundle',
      invalidKind: '',
      q: '',
      sort: DEFAULT_MARKETPLACE_SORT,
      starred: false,
    })
  })

  it('preserves unknown kinds across URL round-trips while falling back for unknown sorts', () => {
    const state = parseMarketplaceFilters('?kind=%20script-pack%20&sort=hot&q=%20%20')
    expect(state).toEqual({
      kind: '',
      invalidKind: 'script-pack',
      q: '',
      sort: DEFAULT_MARKETPLACE_SORT,
      starred: false,
    })
    expect(buildMarketplaceQuery(state)).toBe('?kind=script-pack')
    expect(parseMarketplaceFilters(buildMarketplaceQuery(state))).toEqual(state)
  })

  it('treats absent and blank kinds as unfiltered, not invalid', () => {
    for (const query of ['', '?kind=', '?kind=%20%20']) {
      expect(parseMarketplaceFilters(query)).toMatchObject({ kind: '', invalidKind: '' })
    }
  })

  it('omits the default sort and keeps a clean empty query', () => {
    expect(
      buildMarketplaceQuery({ kind: '', q: '', sort: DEFAULT_MARKETPLACE_SORT, starred: false }),
    ).toBe('')
  })

  it('round-trips Chinese search terms and non-default filters', () => {
    const state = { kind: 'search-pack', invalidKind: '', q: '快捷 搜索', sort: 'popular' as const, starred: false }
    const query = buildMarketplaceQuery(state)
    expect(query).toBe('?kind=search-pack&q=%E5%BF%AB%E6%8D%B7+%E6%90%9C%E7%B4%A2&sort=popular')
    expect(parseMarketplaceFilters(query)).toEqual(state)
  })
})
