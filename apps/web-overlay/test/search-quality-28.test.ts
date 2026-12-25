/**
 * 单28 搜索质量根治守卫（feat/search-quality-1225）：
 * 1. /?q= 首页带词深链经 proxy 跳到 /search?q=...（不破首页 ISR 与匿名缓存）；
 * 2. SearchFacetBar 在无 q/tag 但已选分面时也明示「计数为全站分布」；
 * 3. 零结果 → /submit 预填闭环（关键词走 title、域名走 url、安全丢弃非法协议）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { homeQueryRedirectTarget } from '../src/lib/search-page'
import { parseSubmitPrefill, submitPrefillHref } from '../src/lib/submit-prefill'
import { SearchFacetBar, type FacetGroup } from '../src/components/search-facet-bar'

afterAll(() => {
  vi.resetModules()
})

vi.mock('next/link', async () => {
  const R = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      R.createElement('a', { href: typeof href === 'string' ? href : '#', ...props }, children),
  }
})

const HERE = dirname(fileURLToPath(import.meta.url))
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('overlay 缺少文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('单28 /?q= 深链直达搜索结果页', () => {
  it('首页带词跳 /search 并归一化编码，空词或非首页放行', () => {
    expect(homeQueryRedirectTarget('/', '  ChatGPT  工具 ')).toBe(
      `/search?q=${encodeURIComponent('ChatGPT 工具')}`,
    )
    expect(homeQueryRedirectTarget('/', ['a+b', 'ignored'])).toBe('/search?q=a%2Bb')
    expect(homeQueryRedirectTarget('/', undefined)).toBeNull()
    expect(homeQueryRedirectTarget('/', '   ')).toBeNull()
    expect(homeQueryRedirectTarget('/sites', 'ChatGPT')).toBeNull()
    expect(homeQueryRedirectTarget('/search', 'ChatGPT')).toBeNull()
  })

  it('proxy.ts 在首页缓存/渲染分支前调用 homeQueryRedirectTarget', () => {
    const proxy = overlaySource('src/proxy.ts')
    const callAt = proxy.indexOf('homeQueryRedirectTarget(')
    const homeBranchAt = proxy.indexOf("if (req.nextUrl.pathname === '/')")
    expect(callAt).toBeGreaterThan(-1)
    expect(homeBranchAt).toBeGreaterThan(-1)
    expect(callAt).toBeLessThan(homeBranchAt)
  })
})

describe('单28 SearchFacetBar 已选分面时标注全站分布口径', () => {
  const groups: FacetGroup[] = [
    {
      key: 'pricing',
      label: '付费模式',
      options: [{ value: 'free', label: '完全免费', count: 2037 }],
    },
    {
      key: 'language',
      label: '语言',
      multiselect: true,
      options: [{ value: 'zh', label: '中文友好', count: 2915 }],
    },
  ]

  it('无 q/tag 但已选分面时提示「计数为全站分布」', () => {
    const html = renderToStaticMarkup(
      React.createElement(SearchFacetBar, {
        groups,
        q: '',
        tag: null,
        category: null,
        selected: { pricing: ['free'], language: ['zh'] },
      }),
    )
    expect(html).toContain('计数为全站分布')
    expect(html).toContain('已选 2')
  })
})

describe('单28 零结果 → /submit 预填闭环', () => {
  it('关键词与域名往返一致，非法协议被丢弃', () => {
    const kwHref = submitPrefillHref('不存在的小众工具')
    expect(kwHref).toBe(`/submit?title=${encodeURIComponent('不存在的小众工具')}`)
    expect(parseSubmitPrefill({ title: '不存在的小众工具' })).toEqual({
      initialTitle: '不存在的小众工具',
    })

    const domHref = submitPrefillHref('cooltool.example.com')
    expect(domHref).toBe(`/submit?url=${encodeURIComponent('https://cooltool.example.com/')}`)
    expect(parseSubmitPrefill({ url: 'https://cooltool.example.com/' })).toEqual({
      initialUrl: 'https://cooltool.example.com/',
    })

    expect(parseSubmitPrefill({ url: 'javascript:alert(1)' })).toEqual({})
    expect(submitPrefillHref('   ')).toBe('/submit')
  })
})

describe('单28 搜索结果标题高亮不吞空格且正确省略号截断', () => {
  it('ResultRow / PluginSection 标题 Highlight 包裹于非 flex 的 truncate span 内', () => {
    const src = overlaySource('src/app/search/search-results.tsx')
    const support = overlaySource('src/app/search/search-results-support.tsx')
    expect(src).toMatch(/<span className="truncate">\s*<Highlight text=\{(?:site\.title|displayTitle)\} query=\{q\} \/>\s*<\/span>/)
    expect(src).toContain("const displayTitle = lang === 'en' ? site.titleEn?.trim() || site.title : site.title")
    expect(support).toMatch(/<span className="truncate">\s*<Highlight text=\{plugin\.name\} query=\{q\} \/>\s*<\/span>/)
  })
})
