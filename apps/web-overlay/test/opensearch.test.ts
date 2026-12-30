import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi, afterAll } from 'vitest'
import { buildOpenSearchXml } from '../src/lib/seo/opensearch'

vi.mock('@/lib/seo/origin', () => ({
  configuredSiteOrigin: () => {
    throw new Error('NAVHUB_SITE_URL 非公网 origin')
  },
}))
vi.mock('@/lib/site-config-source', () => ({ readSiteSettings: async () => null }))
vi.mock('@/lib/brand', () => ({ normalizeBrandName: (v: string) => v }))

/**
 * OpenSearch 守卫（2026-12-25）：此前 /opensearch.xml 线上 404、
 * head 无 rel=search，浏览器无法把本站添加为地址栏搜索引擎。
 * 模板必须与 SearchAction JSON-LD 同口径（/search?q=…）。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

describe('OpenSearch 描述', () => {
  it('模板指向 /search?q={searchTerms} 且 self/图标为绝对地址', () => {
    const xml = buildOpenSearchXml('https://www.58q8.com/', '58q8')
    expect(xml).toContain('template="https://www.58q8.com/search?q={searchTerms}"')
    expect(xml).toContain('template="https://www.58q8.com/opensearch.xml"')
    expect(xml).toContain('https://www.58q8.com/favicon.ico')
    expect(xml).toContain('<ShortName>58q8</ShortName>')
  })

  it('品牌名 XML 转义，空品牌回退 58q8', () => {
    expect(buildOpenSearchXml('https://www.58q8.com', 'a<b>&"c')).not.toContain('<ShortName>a<b>')
    expect(buildOpenSearchXml('https://www.58q8.com', '  ')).toContain('<ShortName>58q8</ShortName>')
  })

  it('ShortName 限 16 字：超长品牌回退 58q8，恰 16 字保留，Description 保留全称', () => {
    // OpenSearch 1.1 规范 ShortName 须 ≤16 字符；basic.title 上限
    // 120 字，完整标题作品牌时超限会让浏览器拒绝注册搜索引擎。
    const longBrand = '58q8网址导航 - AI工具与网址大全'
    expect([...longBrand].length).toBeGreaterThan(16)
    const xml = buildOpenSearchXml('https://www.58q8.com', longBrand)
    expect(xml).toContain('<ShortName>58q8</ShortName>')
    expect(xml).toContain(`<Description>${longBrand} 站内搜索`)
    const exact16 = '1234567890123456'
    expect(buildOpenSearchXml('https://www.58q8.com', exact16)).toContain(
      `<ShortName>${exact16}</ShortName>`,
    )
    const over17 = '12345678901234567'
    expect(buildOpenSearchXml('https://www.58q8.com', over17)).toContain(
      '<ShortName>58q8</ShortName>',
    )
  })

  it('路由只读配置 origin（缺配置 503）且 layout 有 rel=search 发现链接', () => {
    const route = fs.readFileSync(
      path.resolve(HERE, '..', 'src', 'app', 'opensearch.xml', 'route.ts'),
      'utf8',
    )
    expect(route).toContain('configuredSiteOrigin()')
    expect(route).toContain('status: 503')
    expect(route).not.toMatch(/headers\(\)|x-forwarded-host/i)
    const layout = fs.readFileSync(
      path.resolve(HERE, '..', 'src', 'app', 'layout.tsx'),
      'utf8',
    )
    expect(layout).toContain('rel="search"')
    expect(layout).toContain('href="/opensearch.xml"')
  })

  it('配置 origin 非法抛错时回 503+retry-after，不变 500', async () => {
    // configuredSiteOrigin 对非法/非公网 NAVHUB_SITE_URL 是 fail-loud 抛错
    // （origin.ts assertPublicConfiguredOrigin），不是回 null；路由注释承诺
    // 未配置回 503 可重试，抛错路径必须同款 503（feed.xml #844 先例）。
    const { GET } = await import('../src/app/opensearch.xml/route')
    const res = await GET()
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('300')
  })
})
