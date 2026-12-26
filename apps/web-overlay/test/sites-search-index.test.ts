/**
 * /sites 全量筛选索引懒 fetch（2026-12-26 方案 A）。
 *
 * 覆盖：
 *  - 七字段投影白名单（含 slug）：facets/relations/health 等整份 HubSite
 *    字段绝不进索引 JSON（4.6MB flight 教训的同一批字段）。
 *  - 索引状态机纯函数：idle→loading→ready、single-flight 去重（loading/
 *    ready 期重复触发不重发）、error 可重试、loading 期不产生「未匹配」
 *    判定、失败不缓存成 ready。
 *  - grid 消费 failed（2026-12-26 复核打回项 1）：fetchSitesSearchIndex
 *    对 payload.failed / HTTP 502 / 坏形状一律抛错进 error 态，reducer
 *    success 收到 failed payload 也进 error 不假 0；模块级缓存同会话
 *    只拉一次、失败不缓存可重试。
 *  - 端点契约：GET /api/sites-search-index 返回 {sites,total,truncated,
 *    failed}、Cache-Control public max-age=60 + s-maxage=300 + 弱 ETag
 *    （If-None-Match 命中 304）、无 Set-Cookie；取数失败回 502 且不给
 *    public 缓存（失败不许被 CDN 缓存成空目录）。
 *
 * 未覆盖（仓库无 jsdom）：focus/输入触发 fetch 的真实点按、loading 文案
 * 运行时出现——逻辑面由状态机纯函数 + sites-directory-filter 源码守卫
 * 钉住，真实旅程等部署后公网复测。
 */
import { describe, expect, it, vi, afterAll } from 'vitest'
import {
  SITES_SEARCH_INDEX_URL,
  canShowSitesNoMatch,
  fetchSitesSearchIndex,
  getCachedSitesSearchIndex,
  loadSitesSearchIndex,
  parseSitesSearchIndexPayload,
  projectSearchableSites,
  resetSitesSearchIndexCacheForTests,
  shouldStartSitesIndexFetch,
  sitesIndexEtagMatches,
  sitesIndexReducer,
  sitesSearchIndexEtag,
  type SitesIndexFetch,
  type SitesIndexState,
  type SitesSearchIndexPayload,
} from '../src/lib/sites-search-index'
import type { HubSite } from '../src/lib/navhub-api/types'

const loadSitesPageMock = vi.fn()
vi.mock('@/app/sites/sites-directory', () => ({
  loadSitesPage: () => loadSitesPageMock(),
}))

afterAll(() => {
  vi.resetModules()
})

function makeHubSite(i: number): HubSite {
  return {
    id: `site-${i}`,
    slug: `slug-${i}`,
    title: `测试站 ${i}`,
    url: `https://example-${i}.com`,
    description: `描述 ${i}`,
    tags: [`标签${i}`],
    iconKey: `icon-${i}`,
    categoryId: 'test-category',
    status: 'active',
    // 整份 HubSite 的重字段：投影必须把它们全部挡在索引之外。
    facets: { pricing: ['free'] },
    relations: [{ siteId: 'x', kind: 'similar' }],
    health: { ok: true, lastCheckedAt: '2026-12-26T00:00:00Z' },
  } as unknown as HubSite
}

const payload: SitesSearchIndexPayload = {
  sites: projectSearchableSites([makeHubSite(1), makeHubSite(2)]),
  total: 2,
  truncated: false,
  failed: false,
}

describe('七字段投影白名单', () => {
  it('恰为 id/slug/title/url/description/tags/iconKey，重字段不出现', () => {
    const [site] = projectSearchableSites([makeHubSite(7)])
    expect(Object.keys(site).sort()).toEqual(
      ['description', 'iconKey', 'id', 'slug', 'tags', 'title', 'url'].sort(),
    )
    expect(site.slug).toBe('slug-7')
    const json = JSON.stringify(site)
    expect(json).not.toContain('facets')
    expect(json).not.toContain('relations')
    expect(json).not.toContain('health')
    expect(json).not.toContain('categoryId')
  })
})

describe('索引状态机', () => {
  it('idle→loading→ready；loading/ready 期重复触发不重发（single-flight）', () => {
    let state: SitesIndexState = { status: 'idle' }
    expect(shouldStartSitesIndexFetch(state)).toBe(true)
    state = sitesIndexReducer(state, { type: 'start' })
    expect(state.status).toBe('loading')
    expect(shouldStartSitesIndexFetch(state)).toBe(false)
    // loading 期再来 start（focus+输入双触发）保持同一状态，不产生第二次 fetch。
    expect(sitesIndexReducer(state, { type: 'start' })).toBe(state)
    state = sitesIndexReducer(state, { type: 'success', payload })
    expect(state).toEqual({ status: 'ready', payload })
    expect(shouldStartSitesIndexFetch(state)).toBe(false)
  })

  it('error 可重试：失败不缓存，下一次触发重新 loading', () => {
    let state: SitesIndexState = { status: 'loading' }
    state = sitesIndexReducer(state, { type: 'failure' })
    expect(state.status).toBe('error')
    expect(shouldStartSitesIndexFetch(state)).toBe(true)
    state = sitesIndexReducer(state, { type: 'start' })
    expect(state.status).toBe('loading')
  })

  it('loading/idle/error 期绝不判定「未匹配」；ready 且集合有站才判定', () => {
    expect(canShowSitesNoMatch({ status: 'idle' }, true, 0)).toBe(false)
    expect(canShowSitesNoMatch({ status: 'loading' }, true, 0)).toBe(false)
    expect(canShowSitesNoMatch({ status: 'error' }, true, 0)).toBe(false)
    expect(canShowSitesNoMatch({ status: 'ready', payload }, true, 0)).toBe(true)
    expect(canShowSitesNoMatch({ status: 'ready', payload }, true, 3)).toBe(false)
    expect(canShowSitesNoMatch({ status: 'ready', payload }, false, 0)).toBe(false)
    // ready 但集合为空（目录真空/取数半截）：不把「没站」说成「没匹配上」。
    const empty: SitesSearchIndexPayload = { sites: [], total: 0, truncated: false, failed: true }
    expect(canShowSitesNoMatch({ status: 'ready', payload: empty }, true, 0)).toBe(false)
  })

  it('payload 解析：形状不对回 null，不把坏数据当索引', () => {
    expect(parseSitesSearchIndexPayload(payload)).toEqual(payload)
    expect(parseSitesSearchIndexPayload(null)).toBeNull()
    expect(parseSitesSearchIndexPayload({ sites: 'x' })).toBeNull()
    expect(parseSitesSearchIndexPayload({ sites: [{ id: 1 }], total: 1 })).toBeNull()
  })
})

describe('grid 消费 failed：失败进 error 态不假 0（复核打回项 1）', () => {
  const failedPayload: SitesSearchIndexPayload = {
    sites: [],
    total: 0,
    truncated: false,
    failed: true,
  }
  const fakeFetch =
    (body: unknown, status = 200): SitesIndexFetch =>
    async () => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    })

  it('payload.failed（HTTP 200）抛错，不当 ready 返回', async () => {
    await expect(fetchSitesSearchIndex(fakeFetch(failedPayload))).rejects.toThrow(
      'payload failed',
    )
  })

  it('端点 502 抛错；坏形状抛错；正常 payload 原样返回', async () => {
    await expect(fetchSitesSearchIndex(fakeFetch(failedPayload, 502))).rejects.toThrow(
      '502',
    )
    await expect(fetchSitesSearchIndex(fakeFetch({ sites: 'x' }))).rejects.toThrow(
      'payload shape',
    )
    await expect(fetchSitesSearchIndex(fakeFetch(payload))).resolves.toEqual(payload)
  })

  it('reducer success 收到 failed payload 进 error 且可重试，不卡假 0', () => {
    const state = sitesIndexReducer(
      { status: 'loading' },
      { type: 'success', payload: failedPayload },
    )
    expect(state.status).toBe('error')
    expect(shouldStartSitesIndexFetch(state)).toBe(true)
    expect(canShowSitesNoMatch(state, true, 0)).toBe(false)
  })

  it('模块级缓存：同会话只拉一次；失败不缓存，下次重试真重拉', async () => {
    resetSitesSearchIndexCacheForTests()
    let calls = 0
    const counting: SitesIndexFetch = async () => {
      calls++
      return { ok: true, status: 200, json: async () => payload }
    }
    await loadSitesSearchIndex(counting)
    await loadSitesSearchIndex(counting)
    expect(calls).toBe(1)
    expect(getCachedSitesSearchIndex()).toEqual(payload)

    resetSitesSearchIndexCacheForTests()
    let failCalls = 0
    const flaky: SitesIndexFetch = async () => {
      failCalls++
      return failCalls === 1
        ? { ok: false, status: 502, json: async () => failedPayload }
        : { ok: true, status: 200, json: async () => payload }
    }
    await expect(loadSitesSearchIndex(flaky)).rejects.toThrow('502')
    expect(getCachedSitesSearchIndex()).toBeNull()
    await expect(loadSitesSearchIndex(flaky)).resolves.toEqual(payload)
    expect(failCalls).toBe(2)
    resetSitesSearchIndexCacheForTests()
  })

  it('ETag：内容变哈希变；If-None-Match 弱比较命中', () => {
    const etag = sitesSearchIndexEtag(payload)
    expect(etag).toMatch(/^W\/"[0-9a-f]+-\d+"$/)
    expect(sitesSearchIndexEtag({ ...payload, total: 3 })).not.toBe(etag)
    expect(sitesIndexEtagMatches(etag, etag)).toBe(true)
    expect(sitesIndexEtagMatches(etag.replace('W/', ''), etag)).toBe(true)
    expect(sitesIndexEtagMatches('"other"', etag)).toBe(false)
    expect(sitesIndexEtagMatches(null, etag)).toBe(false)
  })
})

describe('端点契约 GET /api/sites-search-index', () => {
  async function loadRoute() {
    return import('../src/app/api/sites-search-index/route')
  }

  it('URL 常量与路由路径一致', () => {
    expect(SITES_SEARCH_INDEX_URL).toBe('/api/sites-search-index')
  })

  it('成功：七字段投影 + total/truncated/failed 透传 + s-maxage/ETag 缓存头 + 无 Set-Cookie', async () => {
    loadSitesPageMock.mockResolvedValue({
      all: [makeHubSite(1), makeHubSite(2), makeHubSite(3)],
      totalPages: 1,
      truncated: true,
      failed: false,
    })
    const route = await loadRoute()
    const res = await route.GET(new Request('http://localhost/api/sites-search-index'))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('public')
    expect(res.headers.get('cache-control')).toContain('max-age=60')
    expect(res.headers.get('cache-control')).toContain('s-maxage=300')
    expect(res.headers.get('etag')).toMatch(/^W\//)
    expect(res.headers.get('set-cookie')).toBeNull()
    const body = (await res.json()) as SitesSearchIndexPayload
    expect(body.total).toBe(3)
    expect(body.truncated).toBe(true)
    expect(body.failed).toBe(false)
    expect(body.sites).toHaveLength(3)
    expect(Object.keys(body.sites[0]).sort()).toEqual(
      ['description', 'iconKey', 'id', 'slug', 'tags', 'title', 'url'].sort(),
    )
    expect(JSON.stringify(body)).not.toContain('facets')
  })

  it('If-None-Match 命中回 304 无 body，省全量 JSON 重传', async () => {
    loadSitesPageMock.mockResolvedValue({
      all: [makeHubSite(1)],
      totalPages: 1,
      truncated: false,
      failed: false,
    })
    const route = await loadRoute()
    const first = await route.GET(new Request('http://localhost/api/sites-search-index'))
    const etag = first.headers.get('etag')
    expect(etag).toBeTruthy()
    const second = await route.GET(
      new Request('http://localhost/api/sites-search-index', {
        headers: { 'if-none-match': etag as string },
      }),
    )
    expect(second.status).toBe(304)
    expect(second.headers.get('etag')).toBe(etag)
    expect(await second.text()).toBe('')
  })

  it('取数失败：502 + failed 透传且不给 public 缓存（失败不许被缓存成空目录）', async () => {
    loadSitesPageMock.mockResolvedValue({
      all: [],
      totalPages: 1,
      truncated: false,
      failed: true,
    })
    const route = await loadRoute()
    const res = await route.GET(new Request('http://localhost/api/sites-search-index'))
    expect(res.status).toBe(502)
    const body = (await res.json()) as SitesSearchIndexPayload
    expect(body.failed).toBe(true)
    expect(body.sites).toEqual([])
    expect(res.headers.get('cache-control') ?? '').not.toContain('public')
    expect(res.headers.get('set-cookie')).toBeNull()
  })
})
