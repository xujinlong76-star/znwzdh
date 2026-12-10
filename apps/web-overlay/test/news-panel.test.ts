import { describe, expect, it, vi, afterAll } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      React.createElement('a', { href, ...props }, children),
  }
})

import { NewsPanel } from '../src/components/news/news-panel'
import type { NewsItemDto } from '../src/types/news'

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到跨模块 mock。
afterAll(() => {
  vi.resetModules()
})

const NOW = Date.parse('2026-12-05T08:00:00+08:00')

function newsItem(overrides: Partial<NewsItemDto> = {}): NewsItemDto {
  return {
    id: 'news-1',
    title: '本周新增三个工具站',
    summary: '从既有收录数据派生的一期试点快讯。',
    sourceUrl: 'https://www.example.com/posts/1',
    publishedAt: NOW - 3 * 24 * 60 * 60 * 1000,
    tags: ['工具', '新收录'],
    status: 'approved',
    derivedFrom: 'new-site',
    siteIds: ['site-1'],
    ...overrides,
  }
}

function renderPanel(props: Parameters<typeof NewsPanel>[0]) {
  return renderToStaticMarkup(createElement(NewsPanel, { now: NOW, ...props }))
}

describe('快讯面板：tab 条接线与数据分面', () => {
  it('默认 latest tab 渲染全部条目，三态 tab 文案与 API 同序', () => {
    const html = renderPanel({
      rawItems: [newsItem(), newsItem({ id: 'news-2', title: '第二条快讯', derivedFrom: null })],
      degraded: false,
    })
    expect(html).toContain('最新收录')
    expect(html).toContain('编辑精选')
    expect(html).toContain('标签趋势')
    expect(html).toContain('本周新增三个工具站')
    expect(html).toContain('第二条快讯')
    expect(html).toContain('data-news-state="ready"')
    // AC-C2：来源显示名由 sourceUrl host 派生（去 www.）
    expect(html).toContain('example.com')
  })

  it('编辑精选只含人工撰写（derivedFrom=null）', () => {
    const html = renderPanel({
      rawItems: [newsItem(), newsItem({ id: 'news-2', title: '第二条快讯', derivedFrom: null })],
      degraded: false,
      initialTab: 'editor',
    })
    expect(html).toContain('第二条快讯')
    expect(html).not.toContain('本周新增三个工具站')
  })

  it('标签趋势按标签频次降序，同频按发布时间降序', () => {
    const older = newsItem({
      id: 'old',
      title: '老条目',
      tags: ['冷门'],
      publishedAt: NOW - 2 * 24 * 60 * 60 * 1000,
    })
    const hotNew = newsItem({
      id: 'hot-new',
      title: '热标签新',
      tags: ['热门'],
      publishedAt: NOW - 1 * 24 * 60 * 60 * 1000,
    })
    const hotOld = newsItem({
      id: 'hot-old',
      title: '热标签旧',
      tags: ['热门'],
      publishedAt: NOW - 3 * 24 * 60 * 60 * 1000,
    })
    const html = renderPanel({ rawItems: [older, hotOld, hotNew], degraded: false, initialTab: 'trending' })
    const order = ['热标签新', '热标签旧', '老条目'].map((t) => html.indexOf(t))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('AC-C3：空表显示「暂无快讯」，不显示 0 条计数', () => {
    const html = renderPanel({ rawItems: [], degraded: false })
    expect(html).toContain('暂无快讯')
    expect(html).not.toContain('0 条')
  })

  it('AC-C4：降级时 tab 仍在、内容区如实说明、零条目渲染', () => {
    const html = renderPanel({ rawItems: null, degraded: true })
    expect(html).toContain('role="tablist"')
    expect(html).toContain('data-news-state="degraded"')
    expect(html).toContain('暂时不可用')
    expect(html).not.toContain('data-news-card')
  })

  it('AC-C5：siteIds 非空才渲染唯一关联站点覆盖层链接', () => {
    const linked = renderPanel({ rawItems: [newsItem({ siteIds: ['site-1'] })], degraded: false })
    expect(linked).toContain('href="/site/site-1"')
    const noLink = renderPanel({ rawItems: [newsItem({ siteIds: [] })], degraded: false })
    expect(noLink).not.toContain('<a ')
  })

  it('P1-9：loading=true 时优先展示 loading 状态机骨架，忽略数据与 degraded', () => {
    const html = renderPanel({
      rawItems: [newsItem()],
      degraded: true,
      loading: true,
    })
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('快讯加载中')
    expect(html).not.toContain('暂时不可用')
    expect(html).not.toContain('本周新增三个工具站')
  })
})