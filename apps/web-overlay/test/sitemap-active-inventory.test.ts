import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import sitemap from '../src/app/sitemap'

const { hubGet } = vi.hoisted(() => ({ hubGet: vi.fn() }))
vi.mock('next/cache', () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }))
vi.mock('@/lib/server/hub', () => ({ hubGet }))
vi.mock('@/lib/seo/origin', () => ({ siteOrigin: async () => 'https://example.test' }))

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
  vi.doUnmock('@/lib/seo/origin')
  vi.resetModules()
})

describe('sitemap：活跃站点库存必须完整，不能把上游错误当作末页', () => {
  it('第二页失败时拒绝缓存只有前 1000 条的清单', async () => {
    mockSites(offset => offset === 1000 ? null : siteRows(offset, 1000))
    await expect(sitemap()).rejects.toThrow(/站点清单不完整/)
  })

  it.each([null, {}])('首屏异常 %s 时，运行期不能让成功的标签或合集掩盖库存缺失', async (value) => {
    mockSites(() => value)
    await expect(sitemap()).rejects.toThrow(/站点清单不完整/)
  })

  it('构建时无中枢仍可生成静态占位 sitemap', async () => {
    vi.stubEnv('NEXT_PHASE', 'phase-production-build')
    mockSites(() => null)
    const urls = (await sitemap()).map(row => row.url)
    expect(urls).toContain('https://example.test/marketplace')
    expect(urls.some(url => url.includes('/site/'))).toBe(false)
  })

  it('真实短末页会终止分页，不会被已并发发出的越界失败误伤', async () => {
    mockSites(offset => offset === 0 ? siteRows(0, 1000) : offset === 1000 ? siteRows(1000, 7) : null)
    expect((await sitemap()).filter(row => row.url.includes('/site/'))).toHaveLength(1007)
  })

  it('真实空库不是取数失败，仍保留静态页', async () => {
    mockSites(() => [])
    expect((await sitemap()).map(row => row.url)).toContain('https://example.test/marketplace')
  })

  it('站点数量超过上限时严格限制分页，最后一批不请求 20000 之后的页', async () => {
    const offsets: number[] = []
    mockSites(offset => { offsets.push(offset); return siteRows(offset, 1000) })
    expect((await sitemap()).filter(row => row.url.includes('/site/'))).toHaveLength(20_000)
    expect(Math.max(...offsets)).toBe(19_000)
  })
})
