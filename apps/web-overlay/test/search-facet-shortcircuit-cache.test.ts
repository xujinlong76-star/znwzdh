/**
 * 分面爬取防御小步 4：未知参数短路 + 匿名缓存（2026-12-24）。
 *
 * 依据 verify-logs/facet-crawl-defense-1224/REPORT.md 第 4 节小步 4：
 * ① 归一化后无任何有效筛选、但原始 URL 带 f_ 参数（全是未知/被丢弃）
 *    → 不打 /api/search（含 hotwords）、直出真实空态，不伪造命中；
 *    无参正常浏览与合法筛选行为不变，q/tag/category 在场时不短路。
 * ② 无身份匿名时主检索 loadSearchPage 走 revalidate=60 Data Cache，
 *    有身份保持 0 防跨用户串缓存。明示副作用：匿名同词 60s 内重复搜
 *    不重复记 search 事件，热词微 undercount（提交信息同口径）。
 *
 * mock hubGet 断言真实取数接线：page.tsx 走真实 loadSearchPage，
 * 只替 hubGet / 会话 / 页面周边取数与 SearchResults 渲染壳。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mockHubGet = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/server/hub', () => ({ hubGet: mockHubGet }))

const mockReadServerSession = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/auth-server-session', () => ({
  readServerSession: mockReadServerSession,
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn(() => {
    throw new Error('redirect 不应在本守卫触发')
  }),
}))
vi.mock('../src/lib/server/categories', () => ({
  loadCategories: vi.fn(async () => null),
  categoryDisplayName: (c: { slug?: string }) => c.slug ?? '',
}))
vi.mock('../src/lib/site-config-source', () => ({
  readSiteSettings: vi.fn(async () => ({ navigation: { externalLinkRel: 'nofollow' } })),
}))
vi.mock('../src/lib/seo/metadata', () => ({
  pageShareMetadata: vi.fn(async () => ({})),
}))
vi.mock('../src/app/search/search-results', () => ({
  SearchResults: () => null,
}))

afterAll(() => {
  vi.resetModules()
})

function hubPaths(): string[] {
  return mockHubGet.mock.calls.map(([path]: any[]) => String(path))
}

function searchCalls(): any[][] {
  return mockHubGet.mock.calls.filter(
    ([path]: any[]) => String(path).startsWith('/api/search?') || String(path) === '/api/search',
  )
}

/** 真跑 SearchBody（Suspense 内的 async 服务端组件），返回 SearchResults 的 props。 */
async function renderSearchBody(sp: Record<string, string | string[] | undefined>): Promise<any> {
  const { default: SearchPage } = await import('../src/app/search/page')
  const element: any = SearchPage({ searchParams: Promise.resolve(sp) })
  const child = element.props.children
  const rendered: any = await child.type(child.props)
  return rendered.props
}

beforeEach(() => {
  mockHubGet.mockReset()
  mockReadServerSession.mockReset()
  mockReadServerSession.mockResolvedValue(null)
  mockHubGet.mockImplementation((path: string) => {
    if (path.startsWith('/api/facets')) return Promise.resolve({ facets: [] })
    if (path.startsWith('/api/rank/trending')) return Promise.resolve({ hits: [] })
    if (path.startsWith('/api/search/hotwords')) return Promise.resolve({ hotwords: ['热词甲'] })
    if (path.startsWith('/api/plugins/search'))
      return Promise.resolve({ items: [], total: 0, mode: 'keyword', degraded: false })
    return Promise.resolve({ hits: [], suggestions: [], popular: [] })
  })
})

describe('小步4① 未知 f_ 参数短路：不打 /api/search、直出真实空态', () => {
  it('全是未知轴/未知值：零 /api/search 调用、不取热词、result 为 null 不伪造命中', async () => {
    const props = await renderSearchBody({ f_xxx: 'yyy', f_pricing: 'not_a_price' })
    expect(searchCalls()).toHaveLength(0)
    expect(hubPaths().some((p) => p.startsWith('/api/search/hotwords'))).toBe(false)
    expect(hubPaths().some((p) => p.startsWith('/api/rank/trending'))).toBe(false)
    expect(props.result).toBeNull()
    expect(props.failed).toBe(false)
    expect(props.facets).toEqual({})
    expect(props.hotwords).toEqual([])
  })

  it('无参正常浏览不短路：照常取热词空态，仍不打 /api/search 主检索', async () => {
    const props = await renderSearchBody({})
    expect(searchCalls()).toHaveLength(0)
    expect(hubPaths().some((p) => p.startsWith('/api/search/hotwords'))).toBe(true)
    expect(props.hotwords).toEqual(['热词甲'])
  })

  it('合法筛选不短路：主检索照常发出且只带归一化后的合法分面', async () => {
    await renderSearchBody({ f_pricing: 'free', f_xxx: 'yyy' })
    expect(searchCalls()).toHaveLength(1)
    // 分面以 facets JSON 参数透传中枢（searchApiPath），未知轴不得混入。
    expect(decodeURIComponent(String(searchCalls()[0][0]))).toContain('"pricing":["free"]')
    expect(String(searchCalls()[0][0])).not.toContain('xxx')
  })

  it('q 在场时不短路：未知 f_ 被丢弃但关键词检索照常', async () => {
    await renderSearchBody({ q: 'ai', f_xxx: 'yyy' })
    expect(searchCalls().length).toBeGreaterThan(0)
    expect(String(searchCalls()[0][0])).toContain('q=ai')
  })

  it('tag / category 在场时不短路', async () => {
    await renderSearchBody({ tag: '开源', f_xxx: 'yyy' })
    expect(searchCalls()).toHaveLength(1)
    mockHubGet.mockClear()
    await renderSearchBody({ category: 'dev', f_xxx: 'yyy' })
    expect(searchCalls()).toHaveLength(1)
  })
})

describe('小步4② 主检索缓存分档：匿名 revalidate=60、带身份 0', () => {
  it('匿名主检索带 revalidate=60（插件路保持 0 不新增缓存）', async () => {
    const { loadSearchPage } = await import('../src/lib/server/search')
    await loadSearchPage('ai', 1)
    const main = searchCalls().find(([p]: any[]) => !String(p).includes('status=broken'))
    expect(main).toBeDefined()
    expect(main![1]).toBe(60)
    expect(main![3]).toBeUndefined()
    const plugin = mockHubGet.mock.calls.find(([p]: any[]) =>
      String(p).startsWith('/api/plugins/search'),
    )
    expect(plugin![1]).toBe(0)
  })

  it('带身份主检索 revalidate=0 且带身份头，防跨用户串缓存', async () => {
    mockReadServerSession.mockResolvedValue({ user: { id: 'u1', provider: 'github' } })
    const { loadSearchPage } = await import('../src/lib/server/search')
    await loadSearchPage('ai', 1)
    const main = searchCalls().find(([p]: any[]) => !String(p).includes('status=broken'))
    expect(main).toBeDefined()
    expect(main![1]).toBe(0)
    expect(main![3]).toMatchObject({ 'x-navhub-user-id': 'github:u1' })
  })
})
