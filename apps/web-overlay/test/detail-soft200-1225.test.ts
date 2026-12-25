import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gateDetailRequest, decideSiteGate } from '../src/lib/detail-gate'
import proxy from '../src/proxy'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/site/test',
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

describe('单32 详情页软200 + 46KB 泛化壳化根治守卫', () => {
  it('page.tsx loadSite 与 loadSiteMetadataData 对失败态使用短命 cacheLife（5/5/30），禁长期缓存失败壳', () => {
    const src = overlayFile('src/app/site/[id]/page.tsx')
    const loadSiteSlice = src.slice(src.indexOf('async function loadSite('), src.indexOf('export type RelatedScope'))
    expect(loadSiteSlice).toContain('homeCacheLife(')
    expect(loadSiteSlice).toContain("probe.status === 'failed'")
    expect(loadSiteSlice).not.toContain('cacheLife({ stale: 30, revalidate: 60, expire: 600 })')
    // 瞬时 failed 应有一次有界实时重试
    expect(loadSiteSlice).toMatch(/hubGetProbe<HubSite>\([\s\S]*?,\s*0,\s*4_?000\)/)

    const metaSlice = src.slice(src.indexOf('async function loadSiteMetadataData('), src.indexOf('export async function generateMetadata'))
    expect(metaSlice).toContain('site === null')
    expect(metaSlice).not.toMatch(/^\s*cacheLife\(\{\s*stale:\s*30,\s*revalidate:\s*300,\s*expire:\s*3600\s*\}\)/m)
  })

  it('detail-gate.ts site 存在性探针超时 ≥6000ms（防 2 核高负载截杀 fail-open 为软 200）', () => {
    const src = overlayFile('src/lib/detail-gate.ts')
    const siteCase = src.slice(src.indexOf("case 'site':"), src.indexOf("case 'category':"))
    expect(siteCase).toMatch(/hubFetch\([^,]+,\s*(?:[6-9]\d{3}|[1-9]\d{4,})\)/)
  })

  it('假 id 经 proxy 返回真 HTTP 404（含页面未找到、搜索表单与导航出口、noindex）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'NOT_FOUND' }), { status: 404, headers: { 'content-type': 'application/json' } })))
    const res = await proxy(new NextRequest('http://127.0.0.1:3000/site/nonexistent-fake-id-1225'))
    expect(res.status).toBe(404)
    expect(res.headers.get('x-robots-tag')).toBe('noindex, follow')
    const html = await res.text()
    expect(html).toContain('404 NOT FOUND')
    expect(html).toContain('页面未找到')
    expect(html).toContain('action="/search"')
    expect(html).toContain('href="/"')
  })

  it('首跳传输抖动 + 二跳 404 仍能收敛为真 404；已失效站 broken 保留 200 不误杀 404', async () => {
    let n = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      n++
      if (n === 1) throw new Error('transient reset')
      return new Response(JSON.stringify({ error: 'NOT_FOUND' }), { status: 404, headers: { 'content-type': 'application/json' } })
    }))
    expect(await gateDetailRequest('/site/fake-after-jitter')).toBe('notfound')
    expect(n).toBe(2)

    expect(decideSiteGate('dead-site-slug', 200, { id: 'nav-dead', slug: 'dead-site-slug', status: 'broken' })).toBe('pass')
  })

  it('SiteDetailView 降级态（initialSite=null）保留语义 h1 与 <noscript> 导航/搜索出口，不吐纯空骨架', async () => {
    const { SiteDetailView } = await import('../src/components/site-detail-view')
    const html = renderToStaticMarkup(
      React.createElement(SiteDetailView, {
        id: 'degraded-id',
        initialSite: null,
      }),
    )
    expect(html).toContain('<h1')
    expect(html).toContain('<noscript>')
    expect(html).toContain('href="/"')
    expect(html).toContain('href="/search"')
  })

  it('真详情 SSR 直出站名/简介/分类/子站链接；已失效站保留 200+已失效提示+平替链接', async () => {
    const { SiteDetailView } = await import('../src/components/site-detail-view')
    const activeHtml = renderToStaticMarkup(
      React.createElement(SiteDetailView, {
        id: 'google',
        initialSite: {
          id: 'site-google',
          slug: 'google',
          title: 'Google',
          url: 'https://www.google.com/',
          description: '全球搜索引擎与 AI 生态',
          categoryId: 'reg-ai-tools',
          status: 'active',
          enabled: true,
          tags: ['搜索'],
          actions: [
            { id: 'cloud-google-com', label: 'Google Cloud', urlTemplate: 'https://cloud.google.com/', group: '开发与云', description: '云计算平台' },
          ],
          createdAt: Date.now() - 86_400_000 * 10,
          updatedAt: Date.now(),
        } as never,
        category: { id: 'reg-ai-tools', slug: 'ai-tools', title: 'AI 工具' },
        canLinkCategory: true,
        categoryCount: 100,
        initialRelated: [
          { id: 'site-bing', slug: 'bing', title: '必应 Bing', url: 'https://www.bing.com/', description: '微软搜索', categoryId: 'reg-ai-tools', status: 'active', enabled: true } as never,
        ],
      }),
    )
    expect(activeHtml).toContain('<h1')
    expect(activeHtml).toContain('Google')
    expect(activeHtml).toContain('全球搜索引擎与 AI 生态')
    expect(activeHtml).toContain('href="/category/ai-tools"')
    expect(activeHtml).toContain('cloud.google.com')
    expect(activeHtml).toContain('Google Cloud')
    expect(activeHtml).toContain('/site/bing')

    const brokenHtml = renderToStaticMarkup(
      React.createElement(SiteDetailView, {
        id: 'dead-tool',
        initialSite: {
          id: 'site-dead',
          slug: 'dead-tool',
          title: '旧示例工具',
          url: 'https://dead.example.com/',
          description: '已停运工具示例',
          categoryId: 'reg-ai-tools',
          status: 'broken',
          enabled: true,
          tags: ['AI'],
          createdAt: Date.now() - 86_400_000 * 30,
          updatedAt: Date.now(),
        } as never,
        category: { id: 'reg-ai-tools', slug: 'ai-tools', title: 'AI 工具' },
        canLinkCategory: true,
        categoryCount: 100,
        initialRelations: [
          {
            id: 'rel-1',
            sourceSiteId: 'site-dead',
            targetSiteId: 'site-alt',
            targetSlug: 'alt-tool',
            targetTitle: '平替工具A',
            relationType: 'alternative',
            weight: 1,
            site: { id: 'site-alt', slug: 'alt-tool', title: '平替工具A', url: 'https://alt.example.com/', description: '可用平替方案', status: 'active', enabled: true },
          } as never,
        ],
      }),
    )
    expect(brokenHtml).toContain('已失效')
    expect(brokenHtml).toContain('平替工具A')
  })
})
