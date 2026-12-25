import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * W903 回归守卫：详情软 200 与 /feed.xml 503（先红后绿）。
 *
 * 旧行为（github/main 898b606c 证伪）：
 *   1) 详情页失败态用长命 cacheLife（30/60/600 与 30/300/3600）把 46KB 泛化壳
 *      写入快照缓存，元数据承诺「站点详情 / 官网入口、一句话简介与所属分类」，
 *      正文却无语义降级出口；存在性闸 site 探针过早超时 fail-open 成软 200。
 *   2) /feed.xml 取数/空集直接 503 且无 last-good 兜底，siteOrigin() 裸奔在 try 外。
 *
 * 口径衔接：W830 C6–C9 J4（降级不得输出假数字/假承诺）、W891 K7（降级态
 * 必须带语义说明与导航出口，不得无降级说明或元数据承诺）。
 */
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/site/soft200-degraded',
  useSearchParams: () => new URLSearchParams(),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('W903 详情软 200：不得无降级说明或元数据承诺', () => {
  it('loadSite / loadSiteMetadataData 失败态切短命缓存，禁止长期缓存失败壳', () => {
    const src = overlayFile('src/app/site/[id]/page.tsx')
    const loadSite = src.slice(src.indexOf('async function loadSite('), src.indexOf('export type RelatedScope'))
    // 旧代码：无条件 cacheLife({ stale: 30, revalidate: 60, expire: 600 })
    expect(loadSite, '失败态必须使用 homeCacheLife 短命档').toContain('homeCacheLife(')
    expect(loadSite, '必须按 probe.status === failed 分档').toContain("probe.status === 'failed'")
    expect(loadSite, '禁止无条件长命 30/60/600').not.toContain('cacheLife({ stale: 30, revalidate: 60, expire: 600 })')

    const meta = src.slice(src.indexOf('async function loadSiteMetadataData('), src.indexOf('export async function generateMetadata'))
    expect(meta, '元数据失败态必须按 site === null 分档').toContain('site === null')
    expect(meta, '禁止无条件长命 30/300/3600')
      .not.toMatch(/^\s*cacheLife\(\{\s*stale:\s*30,\s*revalidate:\s*300,\s*expire:\s*3600\s*\}\)/m)

    const genMeta = src.slice(src.indexOf('export async function generateMetadata'))
    expect(genMeta, '降级元数据必须 noindex').toMatch(/robots:\s*['"]noindex, follow['"]|index:\s*false/)
  })

  it('存在性闸 site 探针超时 ≥6000ms，防过早 fail-open 成软 200', () => {
    const src = overlayFile('src/lib/detail-gate.ts')
    const siteCase = src.slice(src.indexOf("case 'site':"), src.indexOf("case 'category':"))
    expect(siteCase, 'site 探针须给足 ≥6000ms').toMatch(/hubFetch\([^,]+,\s*(?:[6-9]\d{3}|[1-9]\d{4,})\)/)
  })

  it('降级壳（initialSite=null）带语义 h1 与 noscript 出口，不许纯空骨架 + 元数据承诺', async () => {
    const { SiteDetailView } = await import('../src/components/site-detail-view')
    const html = renderToStaticMarkup(React.createElement(SiteDetailView, { id: 'soft200-degraded', initialSite: null }))
    expect(html, 'J4/W891 K7：降级态必须给语义 h1').toContain('<h1')
    expect(html, '降级态必须给 noscript 降级说明与导航出口').toContain('<noscript>')
    expect(html).toContain('href="/"')
    expect(html).toContain('href="/search"')
  })
})

describe('W903 /feed.xml 200/503 明确判据', () => {
  it('成功 200 为 RSS XML 且可缓存，失败先回 last-good 200，无快照才 503 可重试', async () => {
    const route = overlayFile('src/app/feed.xml/route.ts')
    const originAt = route.indexOf('origin = await siteOrigin()')
    const firstTryAt = route.indexOf('try {')
    expect(originAt, 'siteOrigin() 必须在 try 内，异常转 503 而非 500').toBeGreaterThan(firstTryAt)
    expect(route, '成功即存 last-good 快照').toContain('feedLastGood.set(origin, xml)')
    expect(route, '成功响应必须是 RSS XML 类型').toContain("'content-type': 'application/rss+xml; charset=utf-8'")
    expect(route, '成功响应缓存口径 s-maxage=3600').toContain('s-maxage=3600')
    expect(route, '失败先回旧版 200（s-maxage=300）').toContain('s-maxage=300')
    expect(route, '无快照才回 503').toContain('feed temporarily unavailable')
    expect(route, '503 必须带 retry-after').toContain("'retry-after': '300'")

    const storeMod = await import('../src/lib/seo/feed-last-good')
    const store = storeMod.createFeedLastGoodStore()
    store.set('https://www.58q8.com', '<rss><item>ok</item></rss>', 1000)
    expect(store.get('https://www.58q8.com')?.xml).toBe('<rss><item>ok</item></rss>')
    store.set('https://www.58q8.com', '   ', 2000)
    expect(store.get('https://www.58q8.com')?.xml, '空 XML 不得覆盖好快照').toBe('<rss><item>ok</item></rss>')
    expect(store.get('https://example.com'), '按 origin 隔离，不串 feed').toBeNull()
  })
})
