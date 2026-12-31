import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadSearchPage } from '../src/lib/server/search'
import { HUB_CACHE_TAG } from '../src/lib/server/hub-cache'

const session = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/auth-server-session', () => ({ readServerSession: session }))
vi.mock('../src/lib/hub-base-url', () => ({ hubBaseUrl: () => 'https://hub.invalid' }))
vi.mock('../src/lib/identity-signature', () => ({ hubIdentitySecret: () => undefined }))

type Kind = 'active' | 'broken' | 'plugins'
type Options = RequestInit & { next?: { revalidate: number; tags: string[] } }

// 真实 loadSearchPage → hubGet → fetch。只模拟同一新鲜窗口内按完整 URL 复用 200，
// 不模拟 Next 过期再验证；顺序 await 排除把单飞合并当作缓存命中。
function fixture(fault?: { kind: Kind; status: number }) {
  const cache = new Map<string, string>()
  const origin: Record<Kind, URLSearchParams[]> = { active: [], broken: [], plugins: [] }
  const probes: { ttl: number; tagged: boolean; signalled: boolean; personalized: boolean }[] = []
  vi.stubGlobal('fetch', async (url: string, init: Options) => {
    const { pathname, searchParams } = new URL(url)
    const kind = pathname === '/api/plugins/search' ? 'plugins'
      : searchParams.get('status') === 'broken' ? 'broken' : 'active'
    const user = new Headers(init.headers).get('x-navhub-user-id')
    const ttl = init.next?.revalidate ?? 0
    if (kind === 'broken') {
      probes.push({ ttl, tagged: !!init.next?.tags.includes(HUB_CACHE_TAG), signalled: !!init.signal, personalized: !!user })
    }
    const cached = ttl > 0 ? cache.get(url) : undefined
    if (cached !== undefined) return new Response(cached)
    origin[kind].push(searchParams)
    if (fault?.kind === kind && origin[kind].length === 1) {
      return new Response(null, { status: fault.status, headers: { 'retry-after': '10' } })
    }
    const title = user ?? kind + '-' + origin[kind].length
    const body = JSON.stringify({ hits: [{ site: { title }, contributions: { exact: 1 } }] })
    if (ttl > 0) cache.set(url, body)
    return new Response(body)
  })
  return { origin, probes }
}

beforeEach(() => { session.mockReset().mockResolvedValue(null) })
afterEach(() => { vi.unstubAllGlobals() })

describe('搜索首屏：匿名巡检分区不重复消耗主搜配额', () => {
  it('连续三次 ai：主搜 1 次、补查 1 次、插件仍 3 次；补查走带失效标签的 60s 读', async () => {
    const { origin, probes } = fixture()
    const titles = []
    for (let i = 0; i < 3; i++) {
      const page = await loadSearchPage('ai', 1)
      titles.push(page.unavailable[0]?.site?.title)
    }
    expect([origin.active.length, origin.broken.length, origin.plugins.length]).toEqual([1, 1, 3])
    expect(titles).toEqual(['broken-1', 'broken-1', 'broken-1'])
    expect(probes[0]).toEqual({ ttl: 60, tagged: true, signalled: false, personalized: false })
    expect(Object.fromEntries(origin.broken[0]!)).toEqual({ q: 'ai', status: 'broken', record: '0', limit: '20', offset: '0' })
  })

  it('只改词、标签、分类、分面或纠错开关都应独立补查；翻页与无词不补', async () => {
    const { origin } = fixture()
    await loadSearchPage('ai', 1)
    await loadSearchPage('ppt', 1)
    await loadSearchPage('ai', 1, 'design')
    await loadSearchPage('ai', 1, null, { category: 'dev' })
    await loadSearchPage('ai', 1, null, { facets: { pricing: ['free'] } })
    await loadSearchPage('ai', 1, null, { nocorrect: true })
    await loadSearchPage('ai', 2)
    await loadSearchPage('', 1, 'design')
    expect(origin.broken).toHaveLength(6)
    expect(origin.broken[1]?.get('q')).toBe('ppt')
    expect(origin.broken[2]?.get('tag')).toBe('design')
    expect(origin.broken[3]?.get('categoryId')).toBe('dev')
    expect(origin.broken[4]?.get('facets')).toBe('{"pricing":["free"]}')
    expect(origin.broken[5]?.get('nocorrect')).toBe('1')
  })

  it('匿名预热后两位登录访客各自回源，补查不带身份、不读写匿名缓存', async () => {
    const { origin, probes } = fixture()
    await loadSearchPage('ai', 1)
    for (const id of ['first', 'second']) {
      session.mockResolvedValueOnce({ user: { id, provider: 'github' } })
      const page = await loadSearchPage('ai', 1)
      expect(page.result?.hits[0]?.site?.title).toBe('github:' + id)
    }
    expect(probes.slice(1)).toEqual(Array(2).fill({ ttl: 0, tagged: false, signalled: true, personalized: false }))
    expect((await loadSearchPage('ai', 1)).unavailable[0]?.site?.title).toBe('broken-1')
    expect([origin.active.length, origin.broken.length]).toEqual([3, 3])
  })

  it('主搜 429 时明确失败，既不重试也不补查；下次独立访问可恢复', async () => {
    const { origin } = fixture({ kind: 'active', status: 429 })
    expect(await loadSearchPage('ai', 1)).toMatchObject({ failed: true, result: null, unavailable: [] })
    expect([origin.active.length, origin.broken.length]).toEqual([1, 0])
    expect((await loadSearchPage('ai', 1)).failed).toBe(false)
    expect([origin.active.length, origin.broken.length]).toEqual([2, 1])
  })

  it.each([429, 503])('补查 %i 不污染主搜，不缓存失败或即时重试，后续成功才复用', async (status) => {
    const { origin } = fixture({ kind: 'broken', status })
    const first = await loadSearchPage('ai', 1)
    expect(first).toMatchObject({ failed: false, unavailable: [] })
    expect(first.result?.hits[0]?.site?.title).toBe('active-1')
    expect(origin.broken).toHaveLength(1)
    const recovered = await loadSearchPage('ai', 1)
    expect(recovered.unavailable[0]?.site?.title).toBe('broken-2')
    const warm = await loadSearchPage('ai', 1)
    expect([origin.active.length, origin.broken.length]).toEqual([1, 2])
    expect(warm.unavailable).toEqual(recovered.unavailable)
  })
})
