import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * R4（M2-4）：'use cache' 8 处空壳缓存防线全收口回归单测。
 *
 * 背景：6 个文件共 8 处 'use cache' 数据加载器此前在取数失败/降级分支照常 return，
 * 导致 Next.js 将空壳/降级结果固化缓存 60s / 1h / 24h，上游恢复后仍持续供出空壳或假 404。
 *
 * 收口范式（与 sites-directory.tsx / hot/page.tsx 同构）：
 *   - 内层 `*Cached`（带 'use cache' / cacheLife / cacheTag）：失败或降级条件成立时 `throw`（按需携带 fallback 载荷），旁路缓存；
 *   - 外层包装：纯 `try { return await *Cached(...) } catch` 返回当次降级结果，不引入 no-store / headers() / connection() / Date.now()；
 *   - 正常命中与确认 404（miss / 合法零命中）照常进缓存，降级返回值形状与 noindex/404 口径 100% 不变。
 */

const mocks = vi.hoisted(() => ({
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
  hubGet: vi.fn(),
  hubGetWithRetry: vi.fn(),
  hubGetProbe: vi.fn(),
  lookupSimilarSitesServer: vi.fn(),
  getFileContentWithStatus: vi.fn(),
  getFileContent: vi.fn(),
  loadNavigationDoc: vi.fn(),
  loadSiteDecision: vi.fn(),
  loadSiteRelations: vi.fn(),
}))

vi.mock('next/cache', () => ({
  cacheLife: mocks.cacheLife,
  cacheTag: mocks.cacheTag,
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
  permanentRedirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  }),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  }),
}))

vi.mock('@/lib/server/hub', () => ({
  hubGet: mocks.hubGet,
  hubGetWithRetry: mocks.hubGetWithRetry,
  hubGetProbe: mocks.hubGetProbe,
}))

vi.mock('@/lib/server/similar-fallback', () => ({
  lookupSimilarSitesServer: mocks.lookupSimilarSitesServer,
}))

vi.mock('@/lib/github', () => ({
  getFileContentWithStatus: mocks.getFileContentWithStatus,
  getFileContent: mocks.getFileContent,
}))

vi.mock('@/lib/navigation-catalog-read', () => ({
  loadNavigationDoc: mocks.loadNavigationDoc,
  findDocCategoryHitByRef: () => null,
}))

vi.mock('@/lib/server/site-decision', () => ({
  loadSiteDecision: mocks.loadSiteDecision,
}))

vi.mock('@/lib/server/site-relations', () => ({
  loadSiteRelations: mocks.loadSiteRelations,
}))

vi.mock('@/lib/seo/metadata', () => ({
  loadNowMs: async () => 1_800_000_000_000,
  pageShareMetadata: async (input: { url: string; title?: string; description?: string; imageUrl?: string | null }) => ({
    openGraph: {
      url: input.url,
      title: input.title,
      description: input.description,
      ...(input.imageUrl ? { images: [{ url: input.imageUrl }] } : {}),
    },
  }),
}))

// mock 卫生（isolate:false 前提）：跨模块 vi.mock 须清理模块注册表
afterAll(() => {
  vi.resetModules()
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.loadNavigationDoc.mockResolvedValue(null)
  mocks.loadSiteDecision.mockResolvedValue(null)
  mocks.loadSiteRelations.mockResolvedValue(null)
})

const HERE = dirname(fileURLToPath(import.meta.url))

function readSource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => existsSync(p))
  if (!hit) throw new Error('无法定位源码文件: ' + rel)
  return readFileSync(hit, 'utf8')
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function extractFunctionBlock(code: string, fnName: string): string {
  const re = new RegExp(`(?:export\\s+)?async\\s+function\\s+${fnName}\\s*\\(`)
  const m = re.exec(code)
  expect(m, `未找到函数 ${fnName}`).not.toBeNull()
  const start = m!.index
  const braceOpen = code.indexOf('{', start)
  expect(braceOpen, `${fnName} 缺少函数体`).toBeGreaterThan(start)
  let depth = 0
  for (let i = braceOpen; i < code.length; i++) {
    const ch = code[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return code.slice(start, i + 1)
    }
  }
  throw new Error(`${fnName} 函数体括号未闭合`)
}

describe('R4 结构语义守卫：6 个文件 / 8 处 use cache 失败必抛错、外层必 catch 降级', () => {
  const CASES: Array<{
    file: string
    outer: string
    cached: string
    throwPatterns: RegExp[]
    extraCachedPatterns?: RegExp[]
  }> = [
    {
      file: 'src/app/category/[slug]/category-board.tsx',
      outer: 'loadCategoryPage',
      cached: 'loadCategoryPageCached',
      throwPatterns: [/if\s*\(\s*degraded\s*\|\|\s*categories\s*===\s*null\s*\)\s*\{[\s\S]*?throw\s+new\s+/],
    },
    {
      file: 'src/app/site/[id]/page.tsx',
      outer: 'loadSite',
      cached: 'loadSiteCached',
      throwPatterns: [
        /if\s*\(\s*!safeId\s*\)\s*throw\s+new\s+Error/,
        /if\s*\(\s*probe\.status\s*===\s*'failed'\s*\)\s*throw\s+new\s+Error/,
      ],
    },
    {
      file: 'src/app/site/[id]/page.tsx',
      outer: 'loadSiteContext',
      cached: 'loadSiteContextCached',
      throwPatterns: [
        /if\s*\(\s*fallbackSites\s*===\s*null\s*\)\s*\{[\s\S]*?throw\s+new\s+/,
        /if\s*\(\s*categories\s*===\s*null\s*\|\|\s*res\s*===\s*null\s*\|\|\s*rawCounts\s*===\s*null\s*\|\|\s*fallbackFailed\s*\)\s*\{[\s\S]*?throw\s+new\s+/,
      ],
    },
    {
      file: 'src/app/site/[id]/page.tsx',
      outer: 'loadSiteMetadataData',
      cached: 'loadSiteMetadataDataCached',
      throwPatterns: [/if\s*\(\s*!site\s*\)\s*\{[\s\S]*?throw\s+new\s+/],
      extraCachedPatterns: [/expire:\s*3600/],
    },
    {
      file: 'src/app/tags/[slug]/page.tsx',
      outer: 'loadTagPage',
      cached: 'loadTagPageCached',
      throwPatterns: [/if\s*\(\s*res\s*===\s*null\s*\)\s*\{[\s\S]*?throw\s+new\s+/],
    },
    {
      file: 'src/app/collections/[slug]/page.tsx',
      outer: 'loadCollection',
      cached: 'loadCollectionCached',
      throwPatterns: [/if\s*\(\s*retryProbe\.status\s*===\s*'failed'\s*\)\s*throw\s+new\s+Error/],
      extraCachedPatterns: [/setTimeout\(resolve,\s*300\)/],
    },
    {
      file: 'src/app/similar/[domain]/page.tsx',
      outer: 'loadSimilarReport',
      cached: 'loadSimilarReportCached',
      throwPatterns: [/if\s*\(\s*report\s*===\s*null\s*\)\s*throw\s+new\s+Error/],
      extraCachedPatterns: [/expire:\s*86400/],
    },
    {
      file: 'src/lib/site-config-source.ts',
      outer: 'readSiteSettingsWithStatus',
      cached: 'readSiteSettingsWithStatusCached',
      throwPatterns: [/if\s*\(\s*degraded\s*\)\s*\{[\s\S]*?throw\s+new\s+/],
    },
  ]

  for (const item of CASES) {
    it(`${item.file} -> ${item.outer} / ${item.cached} 遵循内层抛错 + 外层 catch 降级`, () => {
      const code = stripComments(readSource(item.file))
      const cachedBody = extractFunctionBlock(code, item.cached)
      const outerBody = extractFunctionBlock(code, item.outer)

      expect(cachedBody).toContain("'use cache'")
      expect(cachedBody).toContain('cacheLife(')
      expect(cachedBody).toContain('cacheTag(HUB_CACHE_TAG)')
      for (const pat of item.throwPatterns) {
        expect(cachedBody, `${item.cached} 缺少失败抛错条件 ${pat}`).toMatch(pat)
      }
      for (const pat of item.extraCachedPatterns ?? []) {
        expect(cachedBody, `${item.cached} 缺少预期约束 ${pat}`).toMatch(pat)
      }

      expect(outerBody).not.toContain("'use cache'")
      expect(outerBody).toContain('try {')
      expect(outerBody).toContain(`await ${item.cached}(`)
      expect(outerBody).toMatch(/\}\s*catch\b/)
      expect(outerBody).not.toContain('connection()')
      expect(outerBody).not.toContain('headers()')
      expect(outerBody).not.toContain('no-store')
      expect(outerBody).not.toContain('Date.now()')
    })
  }

  it('site-config-source.ts 的 readSiteSettings 复用 readSiteSettingsWithStatus 且不额外套 use cache', () => {
    const code = stripComments(readSource('src/lib/site-config-source.ts'))
    const body = extractFunctionBlock(code, 'readSiteSettings')
    expect(body).toContain('readSiteSettingsWithStatus()')
    expect(body).not.toContain("'use cache'")
    expect(body).not.toContain('headers()')
    expect(body).not.toContain('no-store')
    expect(body).not.toContain('Date.now()')
  })
})

describe('R4 行为回归：首访上游失败旁路缓存返回降级态，次访恢复 200 立即拿到真数据', () => {
  it('1. category-board.tsx loadCategoryPage：首访失败返回 degraded，次访恢复立即命中分类与站点', async () => {
    const { loadCategoryPage } = await import('../src/app/category/[slug]/category-board')

    // 首访：中枢全部不可达
    mocks.hubGet.mockResolvedValue(null)
    const first = await loadCategoryPage('ai-coding', 1)
    expect(first.degraded).toBe(true)
    expect(first.categories).toBeNull()
    expect(first.sites).toEqual([])
    expect(mocks.cacheLife).toHaveBeenCalledTimes(1)

    // 次访：中枢恢复 200
    const mockSites = Array.from({ length: 12 }, (_, idx) => ({
      id: `s-${idx}`,
      title: `Site ${idx}`,
      url: `https://s${idx}.example.com`,
      categoryId: 'cat-ai-coding',
      status: 'active',
    }))
    mocks.hubGet.mockImplementation(async (path: string) => {
      if (path === '/api/categories') {
        return [{ id: 'cat-ai-coding', slug: 'ai-coding', title: 'AI 编程', enabled: true, parentId: 'cat-dev' }]
      }
      if (path.startsWith('/api/search?')) {
        return { hits: mockSites.map((site) => ({ site })), hasMore: false }
      }
      if (path === '/api/categories/counts') {
        return { counts: [{ categoryId: 'cat-ai-coding', sites: 12 }] }
      }
      return null
    })

    const second = await loadCategoryPage('ai-coding', 1)
    expect(second.degraded).toBe(false)
    expect(second.category?.slug).toBe('ai-coding')
    expect(second.sites).toHaveLength(12)
    expect(second.qualifies).toBe(true)
    expect(mocks.cacheLife).toHaveBeenCalledTimes(2)
  })

  it('2a. site/[id]/page.tsx loadSiteMetadataData：首访 !site 返回 noindex 降级，次访恢复立即出真实标题', async () => {
    const page = await import('../src/app/site/[id]/page')

    // 首访：hubGetWithRetry 失败返回 null
    mocks.hubGetWithRetry.mockResolvedValueOnce(null)
    mocks.hubGet.mockResolvedValueOnce([{ id: 'cat-ai', slug: 'ai', title: 'AI 编程', enabled: true }])
    const degradedMeta = await page.generateMetadata({ params: Promise.resolve({ id: 'cursor' }) })
    expect(degradedMeta.title).toBe('站点详情')
    expect(degradedMeta.robots).toBe('noindex, follow')

    // 次访：恢复 200
    mocks.hubGetWithRetry.mockResolvedValueOnce({
      id: 'cursor',
      slug: 'cursor',
      title: 'Cursor',
      url: 'https://cursor.com',
      description: 'AI 代码编辑器',
      categoryId: 'cat-ai',
      status: 'active',
      tags: ['AI', 'IDE'],
    })
    mocks.hubGet.mockResolvedValueOnce([{ id: 'cat-ai', slug: 'ai', title: 'AI 编程', enabled: true }])
    const recoveredMeta = await page.generateMetadata({ params: Promise.resolve({ id: 'cursor' }) })
    expect(recoveredMeta.title).toBe('Cursor · AI 编程')
    expect(recoveredMeta.robots).toBeUndefined()
  })

  it('2b. site/[id]/page.tsx loadSite + loadSiteContext：首访 probe/context 失败降级，次访恢复立即出真实站点与相关上下文', async () => {
    const { default: SiteDetailPage } = await import('../src/app/site/[id]/page')
    const sampleSite = {
      id: 'cursor',
      slug: 'cursor',
      title: 'Cursor',
      url: 'https://cursor.com',
      description: 'AI IDE',
      categoryId: 'cat-ai',
      status: 'active',
      tags: ['AI'],
    }
    const peerSite = {
      id: 'windsurf',
      slug: 'windsurf',
      title: 'Windsurf',
      url: 'https://windsurf.com',
      description: 'AI Editor',
      categoryId: 'cat-ai',
      status: 'active',
    }

    const extractDetailViewProps = (tree: unknown): Record<string, unknown> => {
      const children = (tree as { props?: { children?: unknown[] } })?.props?.children ?? []
      const view = children[2] as { props?: Record<string, unknown> }
      return view?.props ?? {}
    }

    // 第 1 次：loadSite probe failed → 降级 initialSite=null（且不触发 404）
    mocks.hubGetProbe.mockResolvedValueOnce({ status: 'failed' })
    const failedTree = await SiteDetailPage({ params: Promise.resolve({ id: 'cursor' }) })
    const failedProps = extractDetailViewProps(failedTree)
    expect(failedProps.initialSite).toBeNull()

    // 第 2 次：loadSite 恢复 ok，但 loadSiteContext 上游全部失败 → 站点正常、上下文当次降级不进缓存
    mocks.hubGetProbe.mockResolvedValueOnce({ status: 'ok', data: sampleSite })
    mocks.hubGet.mockResolvedValue(null)
    const partialTree = await SiteDetailPage({ params: Promise.resolve({ id: 'cursor' }) })
    const partialProps = extractDetailViewProps(partialTree)
    expect((partialProps.initialSite as { id?: string })?.id).toBe('cursor')
    expect(partialProps.category).toBeNull()
    expect(partialProps.initialRelated).toEqual([])
    expect(partialProps.canLinkCategory).toBe(false)

    // 第 3 次：上下文上游恢复 200 → 立即拿到分类与同类站点
    mocks.hubGetProbe.mockResolvedValueOnce({ status: 'ok', data: sampleSite })
    mocks.hubGet.mockImplementation(async (path: string) => {
      if (path.includes('/similar?')) return []
      if (path.startsWith('/api/search?')) return { hits: [{ site: peerSite }], hasMore: false }
      if (path === '/api/categories') return [{ id: 'cat-ai', slug: 'ai', title: 'AI 编程', enabled: true }]
      if (path === '/api/categories/counts') return { counts: [{ categoryId: 'cat-ai', sites: 20 }] }
      return null
    })
    const recoveredTree = await SiteDetailPage({ params: Promise.resolve({ id: 'cursor' }) })
    const recoveredProps = extractDetailViewProps(recoveredTree)
    expect((recoveredProps.category as { slug?: string })?.slug).toBe('ai')
    expect(recoveredProps.canLinkCategory).toBe(true)
    expect((recoveredProps.initialRelated as Array<{ id: string }>).map((s) => s.id)).toEqual(['windsurf'])

    // 第 4/5 次：无 categoryId 站点走全站兜底——首访 /api/sites 失败旁路缓存，次访恢复立即拿到兜底内链
    const uncategorizedSite = { ...sampleSite, id: 'solo', slug: 'solo', categoryId: null }
    mocks.hubGetProbe.mockResolvedValueOnce({ status: 'ok', data: uncategorizedSite })
    mocks.hubGet.mockResolvedValueOnce(null)
    const fallbackFailedTree = await SiteDetailPage({ params: Promise.resolve({ id: 'solo' }) })
    expect(extractDetailViewProps(fallbackFailedTree).initialRelated).toEqual([])

    mocks.hubGetProbe.mockResolvedValueOnce({ status: 'ok', data: uncategorizedSite })
    mocks.hubGet.mockResolvedValueOnce([peerSite])
    const fallbackOkTree = await SiteDetailPage({ params: Promise.resolve({ id: 'solo' }) })
    expect(
      (extractDetailViewProps(fallbackOkTree).initialRelated as Array<{ id: string }>).map((s) => s.id),
    ).toEqual(['windsurf'])
  })

  it('3. tags/[slug]/page.tsx loadTagPage：首访 search=null 保留 tagRes 降级，次访恢复立即拿到站点并带动态 OG', async () => {
    const page = await import('../src/app/tags/[slug]/page')

    // 首访：search 失败（null），resolve 通道成功（验证部分成功载荷保留）
    mocks.hubGet.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/search?')) return null
      if (path.startsWith('/api/tags/resolve?')) {
        return { ok: true, tag: { name: 'AI 编程', slug: 'ai-coding', description: 'AI 编程相关站点精选' } }
      }
      return null
    })
    const degradedMeta = await page.generateMetadata({ params: Promise.resolve({ slug: 'ai-coding' }) })
    expect(degradedMeta.title).toContain('AI 编程')
    expect((degradedMeta.openGraph as { images?: unknown } | undefined)?.images).toBeUndefined()

    // 次访：search 恢复 200（≥3 个 active 站）
    const activeSites = [1, 2, 3].map((n) => ({
      id: `tag-s-${n}`,
      title: `Tool ${n}`,
      url: `https://t${n}.example.com`,
      status: 'active',
    }))
    mocks.hubGet.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/search?')) return { hits: activeSites.map((site) => ({ site })), hasMore: false }
      if (path.startsWith('/api/tags/resolve?')) {
        return { ok: true, tag: { name: 'AI 编程', slug: 'ai-coding', description: 'AI 编程相关站点精选' } }
      }
      return { ok: true, tagSlug: 'ai-coding', related: [] }
    })
    const recoveredMeta = await page.generateMetadata({ params: Promise.resolve({ slug: 'ai-coding' }) })
    expect(recoveredMeta.title).toContain('AI 编程')
    expect((recoveredMeta.openGraph as { images?: unknown[] } | undefined)?.images).toHaveLength(1)
    expect(recoveredMeta.robots).toBeUndefined()
  })

  it('4. collections/[slug]/page.tsx loadCollection：首访重试后仍 failed 返回 noindex 降级，次访恢复立即出真实合集标题', async () => {
    const page = await import('../src/app/collections/[slug]/page')

    // 首访：首探与 300ms 重试均 failed
    mocks.hubGetProbe
      .mockResolvedValueOnce({ status: 'failed' })
      .mockResolvedValueOnce({ status: 'failed' })
    const degradedMeta = await page.generateMetadata({ params: Promise.resolve({ slug: 'dev-essentials' }) })
    expect(degradedMeta.title).toBe('合集详情')
    expect(degradedMeta.robots).toBe('noindex, follow')
    expect(mocks.hubGetProbe).toHaveBeenCalledTimes(2)

    // 次访：恢复 ok
    mocks.hubGetProbe.mockResolvedValueOnce({
      status: 'ok',
      data: {
        collection: { id: 'c1', slug: 'dev-essentials', title: '开发者必备工具', description: '精选开发工具合集' },
        sites: [{ id: 's1', title: 'GitHub', url: 'https://github.com', status: 'active' }],
      },
    })
    const recoveredMeta = await page.generateMetadata({ params: Promise.resolve({ slug: 'dev-essentials' }) })
    expect(recoveredMeta.title).toBe('开发者必备工具')
    expect(recoveredMeta.robots).toBeUndefined()
  })

  it('5. similar/[domain]/page.tsx loadSimilarReport：首访返回 null 抛错旁路 24h 缓存，次访恢复立即产出平替元数据', async () => {
    const page = await import('../src/app/similar/[domain]/page')

    // 首访：上游 500/超时 → lookupSimilarSitesServer 返回 null → loadSimilarReport 降级返回 null → generateMetadata notFound
    mocks.lookupSimilarSitesServer.mockResolvedValueOnce(null)
    await expect(
      page.generateMetadata({ params: Promise.resolve({ domain: 'cursor.com' }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND')

    // 次访：上游恢复 200 → 立即拿到真实报告、不被 24h 缓存锁死
    mocks.lookupSimilarSitesServer.mockResolvedValueOnce({
      target: { site: { id: 'cursor', title: 'Cursor', url: 'https://cursor.com' } },
      items: [
        { site: { id: 'windsurf', title: 'Windsurf', url: 'https://windsurf.com' } },
        { site: { id: 'zed', title: 'Zed', url: 'https://zed.dev' } },
      ],
    })
    const recoveredMeta = await page.generateMetadata({ params: Promise.resolve({ domain: 'cursor.com' }) })
    expect(String(recoveredMeta.title)).toContain('Cursor')
    expect(String(recoveredMeta.title)).toContain('Top 2')
  })

  it('6. site-config-source.ts readSiteSettingsWithStatus / readSiteSettings：首访 degraded 旁路缓存，次访恢复立即拿到真实品牌配置', async () => {
    const { readSiteSettings, readSiteSettingsWithStatus } = await import('../src/lib/site-config-source')
    const { normalizeSettings } = await import('../src/lib/site-settings')

    // 首访：中枢抖动 degraded=true
    mocks.getFileContentWithStatus.mockResolvedValueOnce({ data: null, degraded: true })
    const first = await readSiteSettingsWithStatus()
    expect(first.degraded).toBe(true)
    expect(first.settings).toEqual(normalizeSettings(null))

    // 次访：恢复正常配置，readSiteSettings 立即读到新品牌名
    mocks.getFileContentWithStatus.mockResolvedValueOnce({
      data: { basic: { title: '58q8 自定义品牌' } },
      degraded: false,
    })
    const recovered = await readSiteSettings()
    expect(recovered.basic.title).toBe('58q8 自定义品牌')
    expect(mocks.getFileContentWithStatus).toHaveBeenCalledTimes(2)
  })
})
