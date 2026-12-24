import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { GET as getSitemapIndex } from '../src/app/sitemap.xml/route'
import { GET as getSitemapShard } from '../src/app/sitemap/[shard]/route'
import * as sitemapServer from '../src/lib/seo/sitemap-server'
import * as htmlLangMod from '../src/lib/html-lang-prepaint'
import proxy from '../src/proxy'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(HERE, '..', 'src')

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('sitemap route origin/error resilience (503, never uncaught 500)', () => {
  it('NAVHUB_SITE_URL 未配置时 /sitemap.xml 与子片均回 503 + retry-after', async () => {
    vi.stubEnv('NAVHUB_SITE_URL', '')
    const idx = await getSitemapIndex()
    expect(idx.status).toBe(503)
    expect(idx.headers.get('retry-after')).toBe('300')

    const shard = await getSitemapShard(new Request('https://example.test/sitemap/core.xml'), {
      params: Promise.resolve({ shard: 'core.xml' }),
    })
    expect(shard.status).toBe(503)
    expect(shard.headers.get('retry-after')).toBe('300')
  })

  it.each([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'https://www.58q8.com/unexpected-path',
  ])('生产环境误配 NAVHUB_SITE_URL=%s 时回 503（不抛未捕获 500），且日志不泄露配置原值', async (badUrl) => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NAVHUB_E2E_PROD', '')
    vi.stubEnv('NAVHUB_SITE_URL', badUrl)
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const idx = await getSitemapIndex()
    expect(idx.status).toBe(503)
    expect(idx.headers.get('retry-after')).toBe('300')

    const shard = await getSitemapShard(new Request('https://example.test/sitemap/core.xml'), {
      params: Promise.resolve({ shard: 'core.xml' }),
    })
    expect(shard.status).toBe(503)
    expect(shard.headers.get('retry-after')).toBe('300')

    expect(errSpy).toHaveBeenCalled()
    const logged = errSpy.mock.calls.flat().map(String).join(' ')
    expect(logged).not.toContain(badUrl)
  })

  it('底层生成抛错时回 503 并输出可诊断错误日志', async () => {
    vi.stubEnv('NAVHUB_SITE_URL', 'https://www.58q8.com')
    vi.spyOn(sitemapServer, 'buildSitemapIndexXml').mockRejectedValueOnce(new Error('sites incomplete'))
    vi.spyOn(sitemapServer, 'buildSitemapShardXml').mockRejectedValueOnce(new Error('shard boom'))
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const idx = await getSitemapIndex()
    expect(idx.status).toBe(503)
    expect(idx.headers.get('retry-after')).toBe('300')

    const shard = await getSitemapShard(new Request('https://www.58q8.com/sitemap/core.xml'), {
      params: Promise.resolve({ shard: 'core.xml' }),
    })
    expect(shard.status).toBe(503)
    const logged = errSpy.mock.calls.flat().map(String).join(' ')
    expect(logged).toContain('sites incomplete')
    expect(logged).toContain('shard boom')
  })
})

describe('/en SSR html lang 根治（nonce 档首字节 lang=en，非 nonce 档保预绘脚本）', () => {
  it('resolveHtmlLangForPath 与 resolveHtmlLangHeader 口径严格收敛', () => {
    const mod = htmlLangMod as Record<string, unknown>
    expect(typeof mod.resolveHtmlLangForPath).toBe('function')
    expect(typeof mod.resolveHtmlLangHeader).toBe('function')
    const resolvePath = mod.resolveHtmlLangForPath as (p: string) => string
    const resolveHeader = mod.resolveHtmlLangHeader as (v: string | null | undefined) => string

    expect(resolvePath('/en')).toBe('en')
    expect(resolvePath('/en/')).toBe('en')
    expect(resolvePath('/en/guide')).toBe('en')
    expect(resolvePath('/english')).toBe('zh-CN')
    expect(resolvePath('/')).toBe('zh-CN')
    expect(resolvePath('/sites')).toBe('zh-CN')

    expect(resolveHeader('en')).toBe('en')
    expect(resolveHeader('zh-CN')).toBe('zh-CN')
    expect(resolveHeader('fr')).toBe('zh-CN')
    expect(resolveHeader('en;evil')).toBe('zh-CN')
    expect(resolveHeader(null)).toBe('zh-CN')
  })

  it('proxy 覆盖客户端伪造头，对 /en 下发 en、对 / 下发 zh-CN', async () => {
    const enRes = await proxy(
      new NextRequest(new URL('/en', 'http://localhost:3000'), {
        headers: { 'x-navhub-html-lang': 'zh-CN' },
      }),
    )
    expect(enRes.headers.get('x-middleware-request-x-navhub-html-lang')).toBe('en')

    const enSubRes = await proxy(new NextRequest(new URL('/en/about', 'http://localhost:3000')))
    expect(enSubRes.headers.get('x-middleware-request-x-navhub-html-lang')).toBe('en')

    const zhRes = await proxy(
      new NextRequest(new URL('/', 'http://localhost:3000'), {
        headers: { 'x-navhub-html-lang': 'en' },
      }),
    )
    expect(zhRes.headers.get('x-middleware-request-x-navhub-html-lang')).toBe('zh-CN')
  })

  it('根布局仅在 nonce 档读 x-navhub-html-lang 渲染 <html lang={htmlLang}>', () => {
    const layout = fs.readFileSync(path.join(SRC, 'app', 'layout.tsx'), 'utf8')
    expect(layout).toContain('HTML_LANG_HEADER')
    expect(layout).toContain('resolveHtmlLangHeader')
    expect(layout).toContain('<html lang={htmlLang}')
    const nonceBranch = layout.slice(layout.indexOf('cspNonceEnabled(process.env)'))
    expect(nonceBranch.slice(0, 300)).toContain('resolveHtmlLangHeader')
  })
})
