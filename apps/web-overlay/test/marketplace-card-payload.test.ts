import { afterAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  marketplaceInstallDetail,
  projectMarketplaceCard,
  projectMarketplaceRankRow,
  type MarketplaceCard,
} from '../src/lib/plugins/marketplace-card'
import type { HubPluginItem } from '../src/lib/navhub-api/types'

const card: MarketplaceCard = {
  id: 'p1', slug: 'preset', name: '示例预设', kind: 'workspace-preset',
  description: '工作台预设', ownerKey: 'owner-key', version: '2.0.0',
  source: 'import', status: 'published', installCount: 11, starCount: 3, reportCount: 0,
  ratingAvg: 4, reviewCount: 2, updatedAt: 10, publishedAt: 1, featured: true,
  installed: true, installedVersion: '1.0.0', starred: true,
  aiAudit: { score: 90, level: 'pass', auditedAt: 10 },
}

function full(kind: MarketplaceCard['kind'], payload: unknown): HubPluginItem {
  return { ...card, kind, manifest: { payload } } as HubPluginItem
}

describe('marketplace card projection', () => {
  it('keeps the card and identity state, but never serializes the full or pending manifest', () => {
    const heavyweight = {
      ...full('workspace-preset', { boards: [{ widgets: [{ settings: 'x'.repeat(60_000) }] }] }),
      pendingManifest: { private: 'PENDING_SENTINEL' },
      extra: 'UNKNOWN_SENTINEL',
    }
    const projected = projectMarketplaceCard(heavyweight)
    expect(projected).toEqual(card)
    expect(projected.installedVersion).toBe('1.0.0')
    expect(projected.authorVerified).toBeUndefined()
    expect(JSON.stringify(projected)).not.toContain('SENTINEL')
    expect(Buffer.byteLength(JSON.stringify(projected))).toBeLessThan(1_000)
    expect(Buffer.byteLength(JSON.stringify(heavyweight))).toBeGreaterThan(60_000)
  })

  it('preserves the complete per-kind payload and detail-owned state once the user opens a dialog', () => {
    for (const [kind, payload] of [
      ['site-pack', { sites: [{ url: 'https://example.org' }], categories: [] }],
      ['workspace-preset', { boards: [{ widgets: [{ type: 'clock' }] }] }],
      ['theme', { tokens: { primary: '#123456' } }],
      ['search-pack', { engines: [{ id: 'docs', keyword: 'd' }] }],
      ['bundle', { items: [{ slug: 'preset' }] }],
    ] as const) {
      const plugin = {
        ...full(kind, payload),
        installedVersion: null,
        ...(kind === 'bundle' ? { bundleItems: [], bundleReady: false } : {}),
      }
      const resolved = marketplaceInstallDetail({ slug: card.slug, kind }, { plugin })
      expect(resolved?.manifest.payload).toEqual(payload)
      expect(resolved?.installedVersion).toBeNull()
      if (kind === 'bundle') expect(resolved?.bundleReady).toBe(false)
    }
  })

  it('fails closed for missing detail, mismatched slug/kind, and bundles without readiness data', () => {
    expect(marketplaceInstallDetail(card, null)).toBeNull()
    expect(marketplaceInstallDetail(card, { plugin: { ...full(card.kind, {}), slug: 'other' } })).toBeNull()
    expect(marketplaceInstallDetail(card, { plugin: full('theme', {}) })).toBeNull()
    expect(marketplaceInstallDetail(card, { plugin: full(card.kind, undefined) })).toBeNull()
    expect(marketplaceInstallDetail({ ...card, kind: 'bundle' }, { plugin: full('bundle', {}) })).toBeNull()
  })

  it('projects ranking rows to the seven rendered fields only', () => {
    const row = projectMarketplaceRankRow({ ...card, description: 'x'.repeat(5_000) })
    expect(row).toEqual({
      id: card.id, slug: card.slug, name: card.name, installCount: card.installCount,
      ratingAvg: card.ratingAvg, reviewCount: card.reviewCount, publishedAt: card.publishedAt,
    })
    expect(JSON.stringify(row)).not.toContain('description')
    const board = readFileSync(new URL('../src/components/plugin-market-board.tsx', import.meta.url), 'utf8')
    expect(board.match(/\.map\(projectMarketplaceRankRow\)/g)).toHaveLength(3)
  })

  it('uses lightweight requests and projection for the SSR list, spotlight, and each ranking', () => {
    const src = readFileSync(new URL('../src/app/marketplace/page.tsx', import.meta.url), 'utf8')
    expect(src).toContain("listQuery.set('view', 'card')")
    expect(src.match(/&view=card/g)).toHaveLength(4)
    expect(src.match(/\.map\(projectMarketplaceCard\)/g)).toHaveLength(2)
    expect(src.match(/\.map\(projectMarketplaceRankRow\)/g)).toHaveLength(3)
    const board = readFileSync(new URL('../src/components/plugin-market-board.tsx', import.meta.url), 'utf8')
    expect(board).not.toMatch(/\bfetchPlugins\(/)
    expect(board.match(/\bfetchMarketplaceCards\(/g)).toHaveLength(6)
  })
})

const { getJson } = vi.hoisted(() => ({ getJson: vi.fn() }))
vi.mock('@/lib/identity', () => ({ getIdentity: () => 'identity-a' }))
vi.mock('@/lib/navhub-api/core', () => ({
  getJson,
  degrade: async (_fallback: unknown, request: () => Promise<unknown>) => request(),
  anonHeaders: (identity: string) => ({ 'x-navhub-anon-id': identity }),
}))
import { fetchMarketplaceCards, fetchPluginDetail, fetchPlugins } from '../src/lib/navhub-api/plugins'

it('opts only the market client into the card list and keeps detail abortable without a card view', async () => {
  vi.stubGlobal('window', {})
  try {
    const plugin = full(card.kind, { boards: [] })
    getJson.mockResolvedValueOnce({ items: [plugin], total: 1, limit: 24, offset: 0 })
    const signal = new AbortController().signal
    const list = await fetchMarketplaceCards({ limit: 24, sort: 'new' }, undefined, signal)
    expect(list.items[0]).not.toHaveProperty('manifest')
    expect(getJson).toHaveBeenLastCalledWith('/api/plugins?sort=new&limit=24&view=card', signal, {
      'x-navhub-anon-id': 'identity-a',
    })

    getJson.mockResolvedValueOnce({ items: [plugin], total: 1 })
    expect((await fetchPlugins()).items[0]?.manifest).toEqual(plugin.manifest)
    expect(getJson.mock.lastCall?.[0]).toBe('/api/plugins')

    getJson.mockResolvedValueOnce({ plugin })
    expect((await fetchPluginDetail(card.slug, 'identity-a', undefined, signal))?.plugin.manifest)
      .toEqual(plugin.manifest)
    expect(getJson).toHaveBeenLastCalledWith('/api/plugins/preset', signal, { 'x-navhub-anon-id': 'identity-a' })
  } finally {
    vi.unstubAllGlobals()
  }
})

// Drop cross-module mocks and their cached imports after this suite.
afterAll(() => {
  vi.doUnmock('@/lib/identity')
  vi.doUnmock('@/lib/navhub-api/core')
  vi.resetModules()
})
