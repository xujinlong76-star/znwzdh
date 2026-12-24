import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildOpenSearchXml } from '../src/lib/seo/opensearch'

/**
 * OpenSearch 守卫（2026-12-25）：此前 /opensearch.xml 线上 404、
 * head 无 rel=search，浏览器无法把本站添加为地址栏搜索引擎。
 * 模板必须与 SearchAction JSON-LD 同口径（/search?q=…）。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))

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
})
