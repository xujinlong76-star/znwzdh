import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildSitemapEntries } from '../src/lib/seo/sitemap-server'

const { hubGet } = vi.hoisted(() => ({ hubGet: vi.fn() }))
vi.mock('next/cache', () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }))
vi.mock('@/lib/server/hub', () => ({ hubGet }))

const siteRows = (offset: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: `fixture-${offset + i}` }))

function mockSites(read: (offset: number) => unknown) {
  hubGet.mockImplementation(async (path: string) => {
    if (path.startsWith('/api/sites?')) {
      const offset = Number(new URL(path, 'https://example.test').searchParams.get('offset'))
      return read(offset)
    }
    if (path.startsWith('/api/plugins?')) return { items: [], total: 0 }
    if (path === '/api/scenes') return { scenes: [] }
    return []
  })
}

beforeEach(() => {
  hubGet.mockReset()
  vi.stubEnv('NEXT_PHASE', '')
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => {
  vi.doUnmock('next/cache')
  vi.doUnmock('@/lib/server/hub')
  vi.resetModules()
})

describe('sitemap：活跃站点库存必须完整，不能把上游错误当作末页', () => {
  it('第二页失败时拒绝缓存只有前 1000 条的清单', async () => {
    mockSites(offset => offset === 1000 ? null : siteRows(offset, 1000))
    await expect(buildSitemapEntries('https://example.test')).rejects.toThrow(/站点清单不完整/)
  })

  it.each([null, {}])('首屏异常 %s 时，运行期不能让成功的标签或合集掩盖库存缺失', async (value) => {
    mockSites(() => value)
    await expect(buildSitemapEntries('https://example.test')).rejects.toThrow(/站点清单不完整/)
  })

  it('构建时无中枢仍可生成静态占位 sitemap', async () => {
    vi.stubEnv('NEXT_PHASE', 'phase-production-build')
    mockSites(() => null)
    const urls = (await buildSitemapEntries('https://example.test')).map(row => row.url)
    expect(urls).toContain('https://example.test/marketplace')
    expect(urls.some(url => url.includes('/site/'))).toBe(false)
  })

  it('真实短末页会终止分页，不会被已并发发出的越界失败误伤', async () => {
    mockSites(offset => offset === 0 ? siteRows(0, 1000) : offset === 1000 ? siteRows(1000, 7) : null)
    expect((await buildSitemapEntries('https://example.test')).filter(row => row.url.includes('/site/'))).toHaveLength(1007)
  })

  it('真实空库不是取数失败，仍保留静态页', async () => {
    mockSites(() => [])
    expect((await buildSitemapEntries('https://example.test')).map(row => row.url)).toContain('https://example.test/marketplace')
  })

  // 2026-12-23 生产回归曾把单请求超时放到 30s + 站点页重试一次消间歇 500，
  // 但单页最坏 30 + 0.25 + 30 = 60.25s，2026-12-24 公网冷生成 60s 超时
  // 000/0B。2026-12-24 改整份 deadline 18s + 冷路径不重试：首次超时只打
  // 一次，生成失败回进程内 last-good 旧清单（本文件前序成功用例已种下），
  // 不整份 500、也不重打把爬虫拖过 60s。预算断言见 sitemap-deadline.test.ts。
  it('站点页首次超时（null）不重试，回 last-good 旧清单不整份 500', async () => {
    let firstPageCalls = 0
    mockSites(offset => {
      if (offset === 0) firstPageCalls += 1
      return null
    })
    // 分片改造后入口为 buildSitemapEntries（旧 sitemap() 已删，index+子片）；
    // 断言意图不变：不重试（1 次）+ 回 last-good 不整份失败。
    const urls = (await buildSitemapEntries('https://example.test')).map(row => row.url)
    expect(firstPageCalls).toBe(1)
    expect(urls).toContain('https://example.test/marketplace')
  })

  it('sitemap 取数超时被整份 deadline 剩余预算封顶，不再给固定 30s', async () => {
    mockSites(offset => siteRows(offset, 7))
    await buildSitemapEntries('https://example.test')
    const siteCalls = hubGet.mock.calls.filter(([path]) => String(path).startsWith('/api/sites?'))
    expect(siteCalls.length).toBeGreaterThan(0)
    for (const [, , timeoutMs] of siteCalls) {
      // > 页面默认 10s（慢中枢单页实测 5–11s 仍给得起），
      // ≤ deadline 18s - 预留 500ms（一次尝试最坏也破不了整份预算）。
      expect(timeoutMs).toBeGreaterThan(10_000)
      expect(timeoutMs).toBeLessThanOrEqual(17_500)
    }
  })

  it('附属族单族畸形（非数组）时不抛错，站点清单照常生成', async () => {
    hubGet.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/sites?')) return siteRows(0, 7)
      if (path.startsWith('/api/plugins?')) return { items: [], total: 0 }
      if (path === '/api/scenes') return { scenes: { ok: false } }
      if (path.startsWith('/api/tags')) return []
      return { ok: false, error: 'NOT_FOUND' }
    })
    expect((await buildSitemapEntries('https://example.test')).filter(row => row.url.includes('/site/'))).toHaveLength(7)
  })

  // 2026-12-24 线上实测：sitemap 只剩 2,670 loc（site 2,646 + 静态），
  // tag/category/collection/scene/plugin 族全缺——附属族全空的残缺清单
  // 被当完整版缓存。tags+categories 双核心同时失败且站点非空不可能是
  // 合法空库（站点挂在分类树上），必须抛错保旧快照。用全新 origin：
  // wrapper 的 last-good 按 origin 存，前序用例的旧快照会掩盖抛错。
  it.each([null, { ok: false, error: 'NOT_FOUND' }])(
    'tags+categories 双核心同时失败（%s）且站点非空时拒绝缓存残缺清单',
    async (value) => {
      hubGet.mockImplementation(async (path: string) => {
        if (path.startsWith('/api/sites?')) return siteRows(0, 7)
        if (path.startsWith('/api/plugins?')) return { items: [], total: 0 }
        if (path === '/api/scenes') return { scenes: [] }
        if (path.startsWith('/api/tags') || path === '/api/categories') return value
        return []
      })
      const origin = `https://dual-core-${value === null ? 'null' : 'malformed'}.example.test`
      await expect(buildSitemapEntries(origin)).rejects.toThrow(/双核心取数失败/)
    },
  )

  it('双核心失败但站点为空（真实空库）不抛错，保留静态页', async () => {
    hubGet.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/sites?')) return []
      if (path.startsWith('/api/plugins?')) return { items: [], total: 0 }
      if (path === '/api/scenes') return { scenes: [] }
      return null
    })
    const urls = (await buildSitemapEntries('https://dual-core-empty.example.test')).map(row => row.url)
    expect(urls).toContain('https://dual-core-empty.example.test/marketplace')
  })

  it('站点数量超过上限时严格限制分页，最后一批不请求 20000 之后的页', async () => {
    const offsets: number[] = []
    mockSites(offset => { offsets.push(offset); return siteRows(offset, 1000) })
    expect((await buildSitemapEntries('https://example.test')).filter(row => row.url.includes('/site/'))).toHaveLength(20_000)
    expect(Math.max(...offsets)).toBe(19_000)
  })

  // 2026-12-29 fixall：/api/sites 通用 offset 上限 10000 与 sitemap
  // 20 页 × 1000（最大 offset 19000）契约冲突，活跃站 >11000 后
  // offset 11000..19000 被静默钳回同一页：漏站 + 分类计数虚增。
  // 守卫一：api 侧 view=sitemap 上限必须覆盖 sitemap 最大 offset。
  it('契约守卫：api view=sitemap offset 上限覆盖 sitemap 最大分页 offset', () => {
    const root = join(__dirname, '..', '..', '..')
    const apiSrc = readFileSync(join(root, 'apps/api/src/routes/sites.ts'), 'utf8')
    const serverSrc = readFileSync(join(__dirname, '../src/lib/seo/sitemap-server.ts'), 'utf8')
    const siteLimit = Number(serverSrc.match(/const SITE_LIMIT = (\d+)/)?.[1])
    const maxPages = Number(serverSrc.match(/const MAX_SITE_PAGES = (\d+)/)?.[1])
    const cap = Number(apiSrc.match(/q\.view === "sitemap" \? (\d+) : 10000/)?.[1])
    expect(siteLimit).toBeGreaterThan(0)
    expect(maxPages).toBeGreaterThan(0)
    expect(cap).toBeGreaterThanOrEqual((maxPages - 1) * siteLimit)
  })

  // 守卫二：重复页（排序漂移/上游钳制）不得虚增分类计数——
  // cat-thin 真实 3 站（< 门槛 5），重复一页后若不去重计数变 6 误入 sitemap。
  it('重复站点页不虚增分类计数，未达标分类不误入 sitemap', async () => {
    const page = Array.from({ length: 1000 }, (_, i) => ({
      id: `dup-${i}`,
      categoryId: i < 3 ? 'cat-thin' : 'cat-big',
    }))
    hubGet.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/sites?')) {
        const offset = Number(new URL(path, 'https://example.test').searchParams.get('offset'))
        if (offset === 0 || offset === 1000) return page
        return []
      }
      if (path.startsWith('/api/plugins?')) return { items: [], total: 0 }
      if (path === '/api/scenes') return { scenes: [] }
      if (path === '/api/categories') {
        return [
          { id: 'cat-thin', slug: 'thin-cat' },
          { id: 'cat-big', slug: 'big-cat' },
        ]
      }
      return []
    })
    const urls = (await buildSitemapEntries('https://dup-page.example.test')).map(row => row.url)
    expect(urls).toContain('https://dup-page.example.test/category/big-cat')
    expect(urls).not.toContain('https://dup-page.example.test/category/thin-cat')
    expect(urls.filter(url => url.includes('/site/'))).toHaveLength(1000)
  })
})
