import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'

import {
  decideSimilarGate,
  gateDetailRequest,
  planDetailGate,
} from '../src/lib/detail-gate'

// similar-rate-limit 守卫：路由层计算面限流，计算函数在边界替换为桩
vi.mock('@/lib/server/similar-fallback', () => ({
  getSimilarSuggestionsServer: async () => ({ items: [] }),
  getSiteSimilarInsightsServer: async () => ({ siteId: 'x' }),
  lookupSimilarSitesServer: async () => ({ items: [] }),
}))

/**
 * /similar/[domain] 软 404 守卫（2026-12-22 深扫 P1）。
 *
 * 旧口径：零命中仅 robots noindex，页面无 notFound()，generateMetadata
 * 为任意域名生成「最相似/平替推荐」标题——任意拼出的域名都是 200 薄壳，
 * 无限软 404 空间。新口径与 A-03 v2 详情闸同构：
 * - proxy 存在性闸渲染前判定：hub lookup 成功且 items=0 → 真 404；
 *   有命中放行（200 可索引）；lookup 失败/形状异常 fail-open 放行，
 *   绝不把上游抖动误杀成 404；
 * - 页面与 generateMetadata 同口径 notFound() 兜底（闸放行后的
 *   noindex 兜底，零命中不再生成假实体标题）；
 * - 构建哨兵 __cc-prerender__ 闸放行、页面预渲染 404 壳，不 500。
 */
describe('/similar/[domain] 软404：proxy 存在性闸分诊', () => {
  it('域名段进 similar 判定，列表页与多段路径放行', () => {
    expect(planDetailGate('/similar/cursor.com')).toEqual({
      kind: 'similar',
      domain: 'cursor.com',
    })
    expect(planDetailGate('/similar')).toEqual({ kind: 'pass' })
    expect(planDetailGate('/similar/a/b')).toEqual({ kind: 'pass' })
  })

  it('构建哨兵放行（预渲染 404 壳供构建校验，不进 hub 判定）', () => {
    expect(planDetailGate('/similar/__cc-prerender__')).toEqual({ kind: 'pass' })
  })

  it('坏编码直接 404（与其它详情段同口径，不变 500）', () => {
    expect(planDetailGate('/similar/%E0%A4%A')).toEqual({ kind: 'notfound' })
  })
})

describe('/similar/[domain] 软404：lookup 判定', () => {
  it('lookup 成功且零命中 → 真 404', () => {
    expect(decideSimilarGate({ lookupOk: true, itemCount: 0, hasTarget: true })).toBe('notfound')
  })

  it('有命中且目标站在库 → 放行 200 可索引（平替页）', () => {
    expect(decideSimilarGate({ lookupOk: true, itemCount: 1, hasTarget: true })).toBe('pass')
    expect(decideSimilarGate({ lookupOk: true, itemCount: 24, hasTarget: true })).toBe('pass')
  })

  it('不存在域名：topic-discovery 泛化命中 target=null → 真 404（2026-12-23 深测 N2）', () => {
    // /similar/nonexistent-domain-xyz.example 曾回 200 并拼「13 款替代」标题：
    // lookup 对未收录域名走主题发现，items>0 但 target=null，不是真实体。
    expect(decideSimilarGate({ lookupOk: true, itemCount: 13, hasTarget: false })).toBe('notfound')
    expect(decideSimilarGate({ lookupOk: true, itemCount: 0, hasTarget: false })).toBe('notfound')
  })

  it('lookup 失败/形状异常 → fail-open 放行给页面降级', () => {
    expect(decideSimilarGate({ lookupOk: false, itemCount: 0, hasTarget: false })).toBe('pass')
  })
})

describe('/similar/[domain] 软404：页面与 metadata 兜底', () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

  it('页面零命中 notFound()，不再只靠 noindex 薄壳', () => {
    const page = read('../src/app/similar/[domain]/page.tsx')
    expect(page).toContain("import { notFound } from 'next/navigation'")
    // generateMetadata 与页面体两处同口径（与 category/collections 一致）
    expect(page.match(/notFound\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    expect(page).toMatch(/items\.length === 0/)
    // 不存在域名 target=null（topic-discovery）同口径真 404，不拼平替标题
    expect(page).toMatch(/!report\.target/)
  })

  it('哨兵仍由 generateStaticParams 预渲染（构建不 500）', () => {
    const page = read('../src/app/similar/[domain]/page.tsx')
    expect(page).toContain("'__cc-prerender__'")
    expect(page).toContain('generateStaticParams')
  })
})

/**
 * IO 层（gateSimilar 经 gateDetailRequest 分发）：stub 全局 fetch 模拟
 * hub lookup，钉住「只缓存确认判定、fail-open 不缓存、60s TTL、
 * 512 上限淘汰最旧」——纯判定表覆盖不到的缓存/异常路径。
 * 每用例用唯一域名，避免模块级缓存跨用例串扰（isolate:false）。
 */
describe('/similar/[domain] 软404：gateSimilar IO 与缓存', () => {
  type FetchHandler = (url: string) => Promise<{ status: number; text: () => Promise<string> }>
  const jsonRes = (status: number, body: unknown) => ({
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  })

  let handler: FetchHandler = async () => jsonRes(200, { items: [] })
  const fetchMock = vi.fn((input: unknown) => handler(String(input)))
  vi.stubGlobal('fetch', fetchMock)
  afterAll(() => {
    vi.unstubAllGlobals()
  })

  const callsFor = (domain: string) =>
    fetchMock.mock.calls.filter(([u]) => String(u).includes(encodeURIComponent(domain))).length

  it('lookup 成功零命中 → notfound，且只问 limit=1 并编码域名', async () => {
    handler = async () => jsonRes(200, { items: [] })
    await expect(gateDetailRequest('/similar/zero-hit-1222.example')).resolves.toBe('notfound')
    const url = String(fetchMock.mock.calls.at(-1)?.[0])
    expect(url).toContain('/api/similar/lookup?q=zero-hit-1222.example&limit=1')
  })

  it('有命中 → pass；60s 内同域名走缓存，不重复打 hub', async () => {
    handler = async () => jsonRes(200, { items: [{ site: { title: 'x' } }], target: { site: { title: 't' } } })
    await expect(gateDetailRequest('/similar/has-hit-1222.example')).resolves.toBe('pass')
    // 上游随后变零命中，缓存期内仍回确认过的 pass 且不再发请求
    handler = async () => jsonRes(200, { items: [] })
    await expect(gateDetailRequest('/similar/has-hit-1222.example')).resolves.toBe('pass')
    expect(callsFor('has-hit-1222.example')).toBe(1)
  })

  it('确认零命中同样缓存（爬虫重复探测不重复付实抓成本）', async () => {
    handler = async () => jsonRes(200, { items: [] })
    await expect(gateDetailRequest('/similar/zero-cached-1222.example')).resolves.toBe('notfound')
    handler = async () => jsonRes(200, { items: [{}], target: { site: {} } })
    await expect(gateDetailRequest('/similar/zero-cached-1222.example')).resolves.toBe('notfound')
    expect(callsFor('zero-cached-1222.example')).toBe(1)
  })

  it('不存在域名 items>0 但 target=null → notfound（不生成可索引平替页）', async () => {
    handler = async () =>
      jsonRes(200, { items: Array.from({ length: 13 }, () => ({})), target: null, matchType: 'topic-discovery' })
    await expect(
      gateDetailRequest('/similar/nonexistent-domain-xyz.example'),
    ).resolves.toBe('notfound')
  })

  it('TTL 过期后重新判定（60s 边界内缓存、过期重打 hub）', async () => {
    const nowSpy = vi.spyOn(Date, 'now')
    try {
      const t0 = 1_800_000_000_000
      nowSpy.mockReturnValue(t0)
      handler = async () => jsonRes(200, { items: [{}], target: { site: {} } })
      await expect(gateDetailRequest('/similar/ttl-1222.example')).resolves.toBe('pass')
      handler = async () => jsonRes(200, { items: [] })
      nowSpy.mockReturnValue(t0 + 59_999)
      await expect(gateDetailRequest('/similar/ttl-1222.example')).resolves.toBe('pass')
      expect(callsFor('ttl-1222.example')).toBe(1)
      nowSpy.mockReturnValue(t0 + 60_001)
      await expect(gateDetailRequest('/similar/ttl-1222.example')).resolves.toBe('notfound')
      expect(callsFor('ttl-1222.example')).toBe(2)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('hub 非 200 / 形状异常 / 非 JSON → fail-open，且不缓存（恢复后立即真判定）', async () => {
    for (const [domain, body] of [
      ['err500-1222.example', jsonRes(500, { items: [] })],
      ['badshape-1222.example', jsonRes(200, { items: 'nope' })],
      ['nullbody-1222.example', jsonRes(200, 'null')],
      ['notjson-1222.example', jsonRes(200, '<html>oops</html>')],
    ] as const) {
      handler = async () => body
      await expect(gateDetailRequest('/similar/' + domain)).resolves.toBe('pass')
      // fail-open 不进缓存：hub 恢复且确认零命中时必须回到 notfound
      handler = async () => jsonRes(200, { items: [] })
      await expect(gateDetailRequest('/similar/' + domain)).resolves.toBe('notfound')
      expect(callsFor(domain)).toBe(2)
    }
  })

  it('传输失败重试一次仍失败 → fail-open 不缓存', async () => {
    handler = async () => {
      throw new Error('network down')
    }
    await expect(gateDetailRequest('/similar/down-1222.example')).resolves.toBe('pass')
    expect(callsFor('down-1222.example')).toBe(2) // hubFetch 传输重试一次
    handler = async () => jsonRes(200, { items: [] })
    await expect(gateDetailRequest('/similar/down-1222.example')).resolves.toBe('notfound')
    expect(callsFor('down-1222.example')).toBe(3)
  })

  it('哨兵与坏编码不打 hub（分发层直接定）', async () => {
    const before = fetchMock.mock.calls.length
    await expect(gateDetailRequest('/similar/__cc-prerender__')).resolves.toBe('pass')
    await expect(gateDetailRequest('/similar/%E0%A4%A')).resolves.toBe('notfound')
    expect(fetchMock.mock.calls.length).toBe(before)
  })

  it('缓存上限 512：超限淘汰最旧，最新判定仍命中缓存', async () => {
    handler = async () => jsonRes(200, { items: [{}], target: { site: {} } })
    // 填 520 个唯一域名必然越过 512 上限（此前用例至多占个位数），
    // 最早填入者必被淘汰、最后填入者必仍在缓存。
    for (let i = 0; i < 520; i++) {
      await expect(gateDetailRequest(`/similar/evict-${i}-1222.example`)).resolves.toBe('pass')
    }
    await expect(gateDetailRequest('/similar/evict-519-1222.example')).resolves.toBe('pass')
    expect(callsFor('evict-519-1222.example')).toBe(1)
    await expect(gateDetailRequest('/similar/evict-0-1222.example')).resolves.toBe('pass')
    expect(callsFor('evict-0-1222.example')).toBe(2)
  })
})

describe('/api/similar 计算面限流（fixall 2026-12-30）', () => {
  it('同 IP lookup 超 60/min 回 429，换 IP 不受影响，suggestions 不计预算', async () => {
    const { NextRequest } = await import('next/server')
    const { GET } = await import('../src/app/api/similar/route')
    const lookup = (ip: string) =>
      GET(
        new NextRequest('http://localhost/api/similar?q=cursor.com', {
          headers: { 'x-real-ip': ip },
        }),
      )
    for (let i = 0; i < 60; i++) {
      expect((await lookup('203.0.113.7')).status).toBe(200)
    }
    const denied = await lookup('203.0.113.7')
    expect(denied.status).toBe(429)
    expect(denied.headers.get('Retry-After')).toBe('60')
    expect((await lookup('203.0.113.8')).status).toBe(200)
    for (let i = 0; i < 70; i++) {
      const res = await GET(
        new NextRequest('http://localhost/api/similar?mode=suggestions', {
          headers: { 'x-real-ip': '203.0.113.7' },
        }),
      )
      expect(res.status).toBe(200)
    }
  })
})
