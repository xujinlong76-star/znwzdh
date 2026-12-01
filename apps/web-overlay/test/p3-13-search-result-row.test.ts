/**
 * P3-13 / U-37③：/search 结果行主次倒置修正。
 *
 * 原来：结果行标题本身是站外链接（target=_blank），站内「详情」反是
 * 26px 小按钮。现在：标题改为站内详情链（/site/:id），站外链接降为
 * 次级「直达」。
 *
 * 真渲染断言：用 react-dom/server 的 renderToStaticMarkup 直接渲染
 * ResultRow（search-plugin-results.test.ts 同款先例；node 无 jsdom）。
 * next/link 替成直通 <a>；SiteFavicon / AlgorithmHudBadge 替成桩，
 * 只测 ResultRow 自己的主次结构。
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ResultRow } from '../src/app/search/search-results'
import type { HubSearchHit, HubSite } from '../src/lib/navhub-api'

const HERE = dirname(fileURLToPath(import.meta.url))

// mock 卫生兜底：本文件有跨模块 vi.mock，isolate:false 下同 worker 的
// 后续文件会看到留下的 mock，这里统一清掉（drama-due-badge.test.ts 同款）。
afterAll(() => {
  vi.resetModules()
})

vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      React.createElement(
        'a',
        { href: typeof href === 'string' ? href : '#', ...props },
        children,
      ),
  }
})

vi.mock('@/components/site-favicon', () => ({
  SiteFavicon: () => null,
}))

vi.mock('@/components/algorithm-hud-badge', () => ({
  AlgorithmHudBadge: () => null,
}))

function siteHit(url: string): HubSearchHit {
  return {
    siteId: 'site-foo',
    score: 1,
    contributions: {},
    site: {
      id: 'site-foo',
      title: 'Foo Site',
      url,
      description: 'Foo Site 的描述',
      tags: [],
      status: 'active',
    } as unknown as HubSite,
  }
}

/** 查询词用不命中的词：标题不被 <mark> 切断，纯文本可直接断言。 */
function renderRow(url: string): string {
  return renderToStaticMarkup(createElement(ResultRow, { hit: siteHit(url), q: 'zzz' }))
}

describe('P3-13：结果行标题是站内详情，站外链接是次级「直达」', () => {
  it('标题链进站内详情 /site/:id，标题文本在该链内', () => {
    const html = renderRow('https://foo.example.com')
    expect(html).toContain('href="/site/site-foo"')
    expect(html).toContain('>Foo Site</a>')
  })

  it('站外链接是次级「直达」（target=_blank），且排在标题链之后', () => {
    const html = renderRow('https://foo.example.com')
    expect(html).toContain('href="https://foo.example.com"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('直达')
    expect(html.indexOf('href="/site/site-foo"')).toBeLessThan(
      html.indexOf('href="https://foo.example.com"'),
    )
  })

  it('不再有 26px 小「详情」按钮', () => {
    const html = renderRow('https://foo.example.com')
    expect(html).not.toContain('详情')
  })

  it('站外地址不可用时不渲染「直达」，标题仍链进站内详情', () => {
    const html = renderRow('not-a-url')
    expect(html).toContain('href="/site/site-foo"')
    expect(html).toContain('>Foo Site</a>')
    expect(html).not.toContain('直达')
    expect(html).not.toContain('target="_blank"')
  })
})

/**
 * AC-F1（收藏可达性，docs/specs/CHECK-收藏可达性-2026-11-30.md）：
 * 搜索结果卡一键收藏走「客户端岛」——服务端 ResultRow 渲染客户端子组件
 * FavoriteButton，父文件本身不得带客户端指令。
 * 真渲染断言同本文件既有口径（renderToStaticMarkup），不用 DOM 环境。
 */
describe('AC-F1：搜索结果卡一键收藏（客户端岛）', () => {
  const SRC = readFileSync(
    resolve(HERE, '..', 'src', 'app', 'search', 'search-results.tsx'),
    'utf8',
  )

  it('客户端岛纯度：父文件不含客户端指令字面量，且确实挂了 <FavoriteButton', () => {
    // 与 search-hotwords.test.ts:95-99 同口径：挂客户端子组件合规，父文件不得加指令
    expect(SRC).not.toContain("'use client'")
    expect(SRC).not.toContain('"use client"')
    expect(SRC).toContain('<FavoriteButton')
    expect(SRC).toContain("from '@/components/favorite-button'")
  })

  it('结果行渲染出收藏按钮，aria-label 非空且带站点名', () => {
    const html = renderRow('https://foo.example.com')
    // 未收藏态：aria-label = 「收藏：Foo Site」
    expect(html).toContain('aria-label="收藏：Foo Site"')
    expect(html).toContain('title="收藏：Foo Site"')
    // 是 <button>，不是链接——点击不应跳转（AC-F3 的结构前提）
    expect(html).toMatch(/<button[^>]*aria-label="收藏：Foo Site"/)
  })

  it('收藏按钮与「直达」并存，且「直达」仍是站外次级链接', () => {
    const html = renderRow('https://foo.example.com')
    expect(html).toContain('aria-label="收藏：Foo Site"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('直达')
    // 收藏按钮在「直达」之前（操作区左起，符合视觉顺序）
    expect(html.indexOf('aria-label="收藏：Foo Site"')).toBeLessThan(html.indexOf('直达'))
  })

  it('站外地址不可用时收藏按钮仍渲染（收藏不依赖外链可用）', () => {
    const html = renderRow('not-a-url')
    expect(html).toContain('aria-label="收藏：Foo Site"')
    expect(html).not.toContain('直达')
  })
})
