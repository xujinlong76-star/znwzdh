/**
 * 单41 国际化 /en 全链路先红守卫（2026-12-25，feat/i18n-en-fullchain-1225）。
 *
 * 覆盖：
 * 1. /en SearchAction 指向国际优先搜索（region=GLOBAL&lang=en），JSON-LD inLanguage=en，禁 aggregateRating；
 * 2. sitemap core 片为 / 与 /en 输出去重互指的 xhtml:link hreflang（zh-CN / en / x-default），非双语片不加 xmlns:xhtml；
 * 3. /search?region=GLOBAL&lang=en 无关键词时仍进入检索（hasFilter 与空态门放行 lang=en），元数据切英文与 en_US；
 * 4. SearchResults 的分页/重试/标签/纠正/零结果链接保留 region=GLOBAL&lang=en，零结果与结果行对 lang=en 诚实英文展示（不造假翻译）；
 * 5. EnInternationalHighlights 在缺 titleEn/descriptionEn 且标题含汉字时如实标 Chinese title；
 * 6. 根布局不重复输出 hreflang，预绘脚本哈希匹配，图片直角。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { staticEntries } from '../src/lib/seo/sitemap-entries'
import { assembleShards, sitemapShardXml } from '../src/lib/seo/sitemap-shards'
import { HTML_LANG_PREPAINT_SCRIPT } from '../src/lib/html-lang-prepaint'
import { PREPAINT_SCRIPT_HASHES } from '../src/lib/csp-script-hashes'
import { SearchResults } from '../src/app/search/search-results'
import type { HubSearchResult } from '../src/lib/navhub-api/types'

vi.mock('next/link', async () => {
  const R = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      R.createElement('a', { href: typeof href === 'string' ? href : '#', ...props }, children),
  }
})

vi.mock('../src/components/footer', () => ({ Footer: () => null }))
vi.mock('../src/components/search/search-engine-switch', () => ({ SearchEngineSwitch: () => null }))
vi.mock('../src/components/search/recent-search-chips', () => ({ RecentSearchChips: () => null }))
vi.mock('../src/components/search/search-history-recorder', () => ({ SearchHistoryRecorder: () => null }))
vi.mock('../src/components/search/zero-result-actions', () => ({ ZeroResultActions: () => null }))
vi.mock('../src/components/search/wanted-actions', () => ({ WantedActions: () => null }))
vi.mock('../src/components/favorite-button', () => ({ FavoriteButton: () => null }))
vi.mock('../src/components/site-favicon', () => ({ SiteFavicon: () => null }))

afterAll(() => {
  vi.resetModules()
})

const ROOT = resolve(process.cwd())
const readOverlay = (rel: string) => readFileSync(resolve(ROOT, 'apps/web-overlay', rel), 'utf8')
const ORIGIN = 'https://www.58q8.com'

describe('单41 /en JSON-LD 与 hreflang 互指去重', () => {
  it('/en SearchAction 保留 region=GLOBAL&lang=en，无 aggregateRating', () => {
    const enSrc = readOverlay('src/app/en/page.tsx')
    expect(enSrc).toContain('/search?q={search_term_string}&region=GLOBAL&lang=en')
    expect(enSrc).toContain("inLanguage: 'en'")
    expect(enSrc).not.toContain('aggregateRating')
  })

  it('根布局不重复声明 alternates.languages，预绘脚本哈希仍匹配 CSP 白名单', () => {
    const layout = readOverlay('src/app/layout.tsx')
    expect(layout).not.toContain('languages:')
    const hash = 'sha256-' + createHash('sha256').update(HTML_LANG_PREPAINT_SCRIPT).digest('base64')
    expect(PREPAINT_SCRIPT_HASHES).toContain(hash)
  })
})

describe('单41 sitemap /en 与 / 互指 xhtml:link', () => {
  it('staticEntries 对 / 与 /en 附带去重互指 alternates.languages，XML 仅在含 alternates 片输出 xmlns:xhtml', () => {
    const entries = staticEntries(ORIGIN)
    const home = entries.find((e) => e.url === `${ORIGIN}/`)
    const en = entries.find((e) => e.url === `${ORIGIN}/en`)
    expect(home?.alternates?.languages).toEqual({
      'zh-CN': `${ORIGIN}/`,
      en: `${ORIGIN}/en`,
      'x-default': `${ORIGIN}/`,
    })
    expect(en?.alternates?.languages).toEqual({
      'zh-CN': `${ORIGIN}/`,
      en: `${ORIGIN}/en`,
      'x-default': `${ORIGIN}/`,
    })

    const shards = assembleShards([
      { name: 'core', entries },
      { name: 'plugins', entries: [{ url: `${ORIGIN}/marketplace/foo` }] },
    ])
    const coreXml = sitemapShardXml(shards.find((s) => s.name === 'core')!)
    expect(coreXml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"')
    expect(coreXml).toContain(`hreflang="en" href="${ORIGIN}/en"`)
    expect(coreXml).toContain(`hreflang="zh-CN" href="${ORIGIN}/"`)
    expect(coreXml).toContain(`hreflang="x-default" href="${ORIGIN}/"`)

    const pluginsXml = sitemapShardXml(shards.find((s) => s.name === 'plugins')!)
    expect(pluginsXml).not.toContain('xmlns:xhtml')
    expect(pluginsXml).not.toContain('xhtml:link')
  })
})

describe('单41 /search 英文国际优先全链路（无关键词入口 / 链接透传 / 英文元数据与零结果）', () => {
  it('search/page.tsx hasFilter 放行 rawLang=en，generateMetadata 在 lang=en 下输出英文 title/description/en_US', () => {
    const pageSrc = readOverlay('src/app/search/page.tsx')
    expect(pageSrc).toMatch(/hasFilter\s*=[\s\S]{0,120}rawLang\s*===\s*'en'/)
    expect(pageSrc).toContain("locale: 'en_US'")
    expect(pageSrc).toMatch(/Search:\s*\$\{|International/)
  })

  it('SearchResults lang=en 无关键词直出结果（不掉回空态）、分页/重试/标签/零结果保留 region=GLOBAL&lang=en 且含英文零结果提示', () => {
    const resultWithPages: HubSearchResult = {
      hits: [
        {
          siteId: 's1',
          score: 1,
          contributions: { region: { rank: 1, value: 0.0025 } },
          site: {
            id: 's1',
            title: '示例英文站',
            titleEn: 'Example Tool',
            description: '中文描述',
            descriptionEn: 'Verified English summary.',
            url: 'https://example.org',
            categoryId: 'ai',
            tags: ['AI'],
            status: 'active',
            enabled: true,
            sort: 1,
            weight: 1,
            featured: false,
            createdAt: 0,
            updatedAt: 0,
          },
        },
      ],
      hasMore: true,
      offset: 0,
      limit: 20,
      total: 40,
      semanticAvailable: true,
      relatedTags: [{ name: 'AI', slug: 'ai', count: 1 }],
    } as unknown as HubSearchResult

    const html = renderToStaticMarkup(
      React.createElement(SearchResults, {
        q: '',
        page: 1,
        tag: null,
        result: resultWithPages,
        failed: false,
        unavailable: [],
        region: 'GLOBAL',
        lang: 'en',
      }),
    )
    expect(html).not.toContain('输入关键词开始搜索')
    expect(html).toContain('Example Tool')
    expect(html).toContain('Verified English summary.')
    expect(html).toContain('lang="en"')
    // 分页下一页与相关主题芯片必须保留 region=GLOBAL&lang=en
    expect(html).toMatch(/href="\/search\?[^"]*page=2[^"]*region=GLOBAL[^"]*lang=en|href="\/search\?[^"]*region=GLOBAL[^"]*lang=en[^"]*page=2/)
    expect(html).toMatch(/href="\/search\?[^"]*tag=ai[^"]*region=GLOBAL[^"]*lang=en/)
    expect(html).not.toContain('aggregateRating')

    const zeroHtml = renderToStaticMarkup(
      React.createElement(SearchResults, {
        q: 'nonexistenttoolxyz',
        page: 1,
        tag: null,
        result: {
          hits: [],
          hasMore: false,
          offset: 0,
          limit: 20,
          total: 0,
          semanticAvailable: true,
          suggestions: ['chatgpt'],
          popular: ['github'],
        } as unknown as HubSearchResult,
        failed: false,
        unavailable: [],
        region: 'GLOBAL',
        lang: 'en',
      }),
    )
    expect(zeroHtml).toMatch(/No listed sites matched|No matching sites/i)
    expect(zeroHtml).toContain('href="/en"')
    expect(zeroHtml).toMatch(/href="\/search\?q=chatgpt[^"]*region=GLOBAL[^"]*lang=en/)
    expect(zeroHtml).toMatch(/href="\/search\?q=github[^"]*region=GLOBAL[^"]*lang=en/)

    const failHtml = renderToStaticMarkup(
      React.createElement(SearchResults, {
        q: 'chatgpt',
        page: 1,
        tag: null,
        result: null,
        failed: true,
        unavailable: [],
        region: 'GLOBAL',
        lang: 'en',
      }),
    )
    expect(failHtml).toMatch(/href="\/search\?q=chatgpt[^"]*region=GLOBAL[^"]*lang=en/)
  })

  it('EnInternationalHighlights 对无 titleEn/descriptionEn 的纯中文标题如实标注 Chinese title', () => {
    const src = readOverlay('src/components/en-international-highlights.tsx')
    expect(src).toContain('Chinese title')
    expect(src).not.toContain('aggregateRating')
  })
})
