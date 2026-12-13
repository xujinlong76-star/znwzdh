import { describe, expect, it, vi, afterAll } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')

function readAppFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => existsSync(p))
  if (!hit) throw new Error(`找不到前端源文件: ${rel}`)
  return readFileSync(hit, 'utf8')
}

function readRepoFile(rel: string): string {
  const full = resolve(REPO_ROOT, rel)
  if (!existsSync(full)) throw new Error(`找不到仓库文件: ${rel}`)
  return readFileSync(full, 'utf8')
}

const mockHubGet = vi.fn()
vi.mock('@/lib/server/hub', () => ({
  hubGet: (...args: unknown[]) => mockHubGet(...args),
}))

afterAll(() => {
  vi.resetModules()
})

describe('全站性能优化回归（2026-12-13）', () => {
  it('/search loadSearchPage 第 1 页三路并发（主搜索 + 插件 + broken 同时发出，非串行等待）', async () => {
    mockHubGet.mockReset()
    let resolveMain!: (v: unknown) => void
    const mainPromise = new Promise((res) => {
      resolveMain = res
    })
    mockHubGet.mockImplementation((path: string) => {
      if (path.includes('status=broken')) return Promise.resolve({ hits: [] })
      if (path.startsWith('/api/plugins/search')) return Promise.resolve({ items: [], total: 0 })
      return mainPromise
    })

    const { loadSearchPage } = await import('../src/lib/server/search')
    const pending = loadSearchPage('cursor', 1)

    // 主查询尚未 resolve 时，broken 补查与插件查询必须已并发发出
    expect(mockHubGet).toHaveBeenCalledTimes(3)
    expect(mockHubGet.mock.calls.some(([p]) => typeof p === 'string' && p.includes('status=broken'))).toBe(true)
    expect(mockHubGet.mock.calls.some(([p]) => typeof p === 'string' && p.startsWith('/api/plugins/search'))).toBe(true)

    resolveMain({ hits: [] })
    const res = await pending
    expect(res.failed).toBe(false)
  })

  it('/hot getHotCounts 复用 loadHotRanks 共享缓存，不再重复独立打 /api/rank/trending', () => {
    const src = readAppFile('src/app/hot/page.tsx')
    const fnStart = src.indexOf('async function getHotCounts')
    const fnEnd = src.indexOf('export async function generateMetadata', fnStart)
    expect(fnStart).toBeGreaterThan(-1)
    expect(fnEnd).toBeGreaterThan(fnStart)
    const body = src.slice(fnStart, fnEnd)
    expect(body).toContain('await loadHotRanks()')
    expect(body).not.toContain('/api/rank/trending')
  })

  it('/videos 使用 use cache 并先切片每组前 10 再签名图标（避免全库 5,578 条全量签名）', () => {
    const src = readAppFile('src/app/videos/page.tsx')
    expect(src).toContain("'use cache'")
    const sliceIdx = src.indexOf('.slice(0, 10)')
    const signIdx = src.indexOf('withSignedVideoIcons(sliced)')
    expect(sliceIdx).toBeGreaterThan(-1)
    expect(signIdx).toBeGreaterThan(sliceIdx)
  })

  it('/tags 首屏仅直出核心主题标签 + 精准统计，且标签链接关闭默认 prefetch 防止 597 条预取风暴', () => {
    const pageSrc = readAppFile('src/app/tags/page.tsx')
    expect(pageSrc).toContain('initialSummary={loaded?.summary}')
    expect(pageSrc).toContain('if (c >= 2) coreTags.push(t)')

    const cloudSrc = readAppFile('src/components/tag-cloud.tsx')
    expect(cloudSrc).toContain('prefetch={false}')
    expect(cloudSrc).toContain('initialSummary')
  })

  it('/drama、/import、/submit 改走分片读 + use cache，消除 3.2MB 整包 navigation.json 2MB 缓存失败', () => {
    for (const rel of ['src/app/drama/page.tsx', 'src/app/import/page.tsx', 'src/app/submit/page.tsx']) {
      const src = readAppFile(rel)
      expect(src, rel).toContain('loadNavigationCatalog')
      expect(src, rel).toMatch(/['"]use cache['"]/)
      expect(src, rel).not.toContain('src/navsphere/content/navigation.json')
    }
  })

  it('/api/weather 对次要上游空气质量设独立短超时并启用并发请求去重', () => {
    const src = readAppFile('src/app/api/weather/route.ts')
    expect(src).toContain('AIR_FETCH_TIMEOUT_MS')
    expect(src).toContain('weatherInflight')
    expect(src).toContain('ipGeoInflight')
  })

  it('后端 rank / facets / tags / search 路由启用短 TTL 缓存与并发查询', () => {
    const rankSrc = readRepoFile('apps/api/src/routes/rank.ts')
    expect(rankSrc).toContain('cachedRank')
    expect(rankSrc).toContain('ctx.repo.lastRecomputeRankAt()')
    expect(rankSrc).toContain('Promise.all([')

    const facetsSrc = readRepoFile('apps/api/src/routes/facets.ts')
    expect(facetsSrc).toContain('facetsCache')
    expect(facetsSrc).toContain('facetsCache.clear()')

    const tagsSrc = readRepoFile('apps/api/src/routes/tags.ts')
    expect(tagsSrc).toContain('tagsCache')
    expect(tagsSrc).toContain('clearTagsCache()')

    const searchSrc = readRepoFile('apps/api/src/routes/search.ts')
    expect(searchSrc).toContain('ctx.repo.getSitesByIds(siteIds)')
    expect(searchSrc).toContain('ctx.repo.findRelationsByQuery(q, 3)')
  })

  it('后端启动预热高频只读链路，且压缩模块支持 Brotli + Gzip 双协商', () => {
    const mainSrc = readRepoFile('apps/api/src/main.ts')
    expect(mainSrc).toContain('NAVHUB_BOOT_WARMUP')
    expect(mainSrc).toContain('ctx.repo.hotSites(90)')
    expect(mainSrc).toContain('ctx.repo.listFacetsSummary()')

    const compSrc = readRepoFile('apps/api/src/http-compression.ts')
    expect(compSrc).toContain('brotliCompress')
    expect(compSrc).toContain('negotiateEncoding')
  })

  it('next.config.js 为 /icons/*、/favicon.ico、/logo.png 配置长缓存', () => {
    const cfg = readAppFile('next.config.js')
    expect(cfg).toContain('source: "/icons/:path*"')
    expect(cfg).toContain('source: "/favicon.ico"')
    expect(cfg).toContain('source: "/logo.png"')
  })

  it('/brief 与 /category/[slug] 大批量列表链接关闭默认 prefetch，/site/[id] 并发算收录天数', () => {
    const briefSrc = readAppFile('src/app/brief/page.tsx')
    const hotRow = briefSrc.slice(briefSrc.indexOf('function HotRow'), briefSrc.indexOf('function SourceColumn'))
    expect(hotRow).toContain('prefetch={false}')

    const catSrc = readAppFile('src/app/category/[slug]/category-board.tsx')
    expect(catSrc).toContain('href={`/site/${encodeURIComponent(site.id)}`}\n                    prefetch={false}')

    const siteSrc = readAppFile('src/app/site/[id]/page.tsx')
    expect(siteSrc).not.toContain('archivedForDays={await loadArchivedForDays')
    expect(siteSrc).toContain('loadArchivedForDays(site?.createdAt ?? null)')
  })
})
