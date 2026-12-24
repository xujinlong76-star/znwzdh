import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

import sitemap from '../src/app/sitemap'
import { similarEntries } from '../src/lib/seo/sitemap-entries'

/**
 * 平替详情与 sitemap 同源验收（合成数据，不打生产库）：
 * - sitemap 平替种子只从同一份活跃站点清单判定（目标站在册且同分类
 *   有平替候选），不逐种子发 lookup 请求；详情零命中真 404 的种子
 *   不进地图；
 * - 上游临时失败（hubGet 折叠为 null）时 lookup 绝不落成真缺失
 *   空报告（会被页面 'use cache' 钉住），而是抛 unavailable，
 *   /api/similar 回 503 no-store；恢复后下一次请求重读；
 * - hub 确认零命中仍是真缺失（空报告 → 页面 notFound 404）；
 * - 详情 canonical 自指，构建哨兵不打上游。
 */

const { hubGet } = vi.hoisted(() => ({ hubGet: vi.fn() }))
vi.mock('next/cache', () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }))
vi.mock('@/lib/server/hub', () => ({ hubGet }))
vi.mock('@/lib/seo/origin', () => ({ siteOrigin: async () => 'https://example.test' }))
vi.mock('@/lib/ssrf-guard', () => ({ safeFetch: vi.fn(async () => { throw new Error('offline') }) }))

type Mode = 'sitemap' | 'down' | 'recovered' | 'true-missing'
let mode: Mode = 'sitemap'

const syntheticSites = [
  { id: 'cursor', url: 'https://cursor.com/', categoryId: 'ai-code', enabled: true },
  { id: 'peer', url: 'https://peer.example/', categoryId: 'ai-code', enabled: true },
  // notion.so 在册但同分类无候选：详情零命中 404，不得进 sitemap
  { id: 'notion', url: 'https://www.notion.so/', categoryId: 'notes', enabled: true },
]

function mockHub() {
  hubGet.mockImplementation(async (path: string) => {
    if (mode === 'down') return null
    if (path.startsWith('/api/similar/lookup')) {
      return mode === 'recovered'
        ? { items: [{ site: { id: 'peer', title: 'Peer' } }], target: null }
        : { items: [], target: null }
    }
    if (mode !== 'sitemap') return null
    if (path.startsWith('/api/sites?')) return syntheticSites
    if (path.startsWith('/api/plugins?')) return { items: [], total: 0 }
    if (path === '/api/scenes') return { scenes: [] }
    return []
  })
}

beforeEach(() => {
  hubGet.mockReset()
  mode = 'sitemap'
  mockHub()
})
afterAll(() => {
  vi.doUnmock('next/cache')
  vi.doUnmock('@/lib/server/hub')
  vi.doUnmock('@/lib/seo/origin')
  vi.doUnmock('@/lib/ssrf-guard')
  vi.resetModules()
})

describe('similarEntries：与详情同源的活跃站点清单判定', () => {
  it('目标站在册且同分类有候选才入地图；孤站/缺席/停用一律排除', () => {
    const sites = [
      ...syntheticSites,
      // deepseek.com 在册，但候选只在别的分类
      { id: 'deepseek', url: 'https://chat.deepseek.com/', categoryId: 'llm', enabled: true },
      // chatgpt.com 在册，同分类候选已停用
      { id: 'chatgpt', url: 'https://chatgpt.com/', categoryId: 'chat', enabled: true },
      { id: 'chat-peer', url: 'https://chat-peer.example/', categoryId: 'chat', enabled: false },
      // midjourney.com 目标站本身停用
      { id: 'midjourney', url: 'https://www.midjourney.com/', categoryId: 'image', enabled: false },
      { id: 'image-peer', url: 'https://image-peer.example/', categoryId: 'image', enabled: true },
    ]
    const entries = similarEntries(
      'https://example.test',
      ['cursor.com', 'notion.so', 'deepseek.com', 'chatgpt.com', 'midjourney.com'],
      sites,
    )
    expect(entries.map((e) => e.url)).toEqual(['https://example.test/similar/cursor.com'])
  })
})

describe('sitemap()：合成清单下只提交有内容的平替详情，且不逐种子请求', () => {
  it('种子判定复用已取的活跃站点清单，零 lookup 请求', async () => {
    const urls = (await sitemap()).map((row) => row.url)
    expect(urls.filter((u) => u.includes('/similar'))).toEqual([
      'https://example.test/similar',
      'https://example.test/similar/cursor.com',
    ])
    const paths = hubGet.mock.calls.map(([p]) => String(p))
    expect(paths.some((p) => p.includes('/api/similar/lookup'))).toBe(false)
    expect(paths.filter((p) => p.startsWith('/api/sites?'))).toHaveLength(1)
  })
})

describe('lookupSimilarSitesServer：临时失败不落真缺失，恢复重读', () => {
  async function freshLookup() {
    vi.resetModules()
    const mod = await import('../src/lib/server/similar-fallback')
    return mod.lookupSimilarSitesServer
  }

  it('上游全失败（503 折叠为 null）→ 抛 unavailable，不回空报告', async () => {
    mode = 'down'
    const lookup = await freshLookup()
    await expect(lookup('cursor.com', { limit: 24 })).rejects.toThrow(/unavailable/i)
  })

  it('恢复后下一次请求重读并拿到真实命中（失败未被钉住）', async () => {
    mode = 'down'
    const lookup = await freshLookup()
    await expect(lookup('cursor.com', { limit: 24 })).rejects.toThrow(/unavailable/i)
    mode = 'recovered'
    const report = await lookup('cursor.com', { limit: 24 })
    expect(report?.items).toHaveLength(1)
  })

  it('hub 确认零命中 → 空报告（真缺失，页面 notFound 404）', async () => {
    mode = 'true-missing'
    const lookup = await freshLookup()
    const report = await lookup('no-such-1223.example', { limit: 24 })
    expect(report?.items).toEqual([])
  })

  it('/api/similar 上游失败回 503 且 no-store，不缓存假缺失', async () => {
    mode = 'down'
    vi.resetModules()
    const { GET } = await import('../src/app/api/similar/route')
    const res = await GET(new NextRequest('https://example.test/api/similar?q=cursor.com'))
    expect(res.status).toBe(503)
    expect(res.headers.get('cache-control')).toContain('no-store')
  })
})

describe('平替详情页：canonical 自指与构建哨兵', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/similar/[domain]/page.tsx', import.meta.url)),
    'utf8',
  )

  it('有内容时 canonical 指向自身 /similar/{domain}', () => {
    expect(page).toContain('const canonical = `/similar/${encodeURIComponent(canonicalSimilarDomainParam(decoded))}`')
    expect(page).toContain('alternates: { canonical }')
  })

  it('构建哨兵短路不打上游（上游失败抛错不得拖垮构建预渲染）', () => {
    expect(page).toContain("'__cc-prerender__'")
    expect(page).toMatch(/domain === '__cc-prerender__'/)
  })
})
