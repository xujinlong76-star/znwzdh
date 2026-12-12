// 快讯栏目骨架期回归（SPEC-NEWS-PILOT-2026-12-04 §3 AC-C3/C4/C5/C6 + 设计规范 §一/§二）。
//
// 断言纪律：钉机制、钉状态出口，不整段 HTML 快照。
//   AC-C3：空态如实显示「暂无快讯」，不出现 0 条计数；
//   AC-C4：降级与空表分开断言，降级时一张卡都不渲染；
//   AC-C5：siteIds 有/无决定**唯一**那条覆盖层链接是否存在；
//   AC-C6：卡片时间复用全站 formatRelativeTime/formatAbsoluteTime（固定 Asia/Shanghai）。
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

import { NewsItemCard } from '../src/components/news/news-item-card'
import { NewsStream } from '../src/components/news/news-stream'
import { NewsTabStrip } from '../src/components/news/news-tab-strip'
import { isNewsFresh, newsSiteHref, newsSourceLabel, splitNewsByFreshness, toNewsCardModel } from '../src/components/news/news-feed'
import { formatRelativeTime } from '../src/lib/format-relative-time'

const NOW = Date.parse('2026-12-05T08:00:00+08:00')

function card(overrides: Record<string, unknown> = {}) {
  return toNewsCardModel({
    id: 'news-1',
    title: '本周新增三个工具站',
    summary: '从既有收录数据派生的一期试点快讯。',
    sourceUrl: 'https://www.example.com/posts/1',
    publishedAt: NOW - 3 * 24 * 60 * 60 * 1000,
    tags: ['工具', '新收录'],
    siteIds: ['site-1'],
    ...overrides,
  })
}

function renderCard(model: ReturnType<typeof card>) {
  return renderToStaticMarkup(createElement(NewsItemCard, { item: model, now: NOW }))
}

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

describe('快讯视图模型：数据诚实', () => {
  it('来源标签取可解析 http(s) URL 的 host，去掉 www.，脏值不渲染', () => {
    expect(newsSourceLabel('https://www.example.com/a')).toBe('example.com')
    expect(newsSourceLabel('not a url')).toBeNull()
    expect(newsSourceLabel('javascript:alert(1)')).toBeNull()
  })

  it('AC-C5：siteIds 为空不硬凑链接；有 id 时按站内详情路由生成', () => {
    expect(newsSiteHref([])).toBeNull()
    expect(newsSiteHref(['', '  '])).toBeNull()
    expect(newsSiteHref(['site 1'])).toBe('/site/site%201')
  })
})

describe('AC-C2/C5/C6：卡片五要素与关联站点', () => {
  it('渲染来源/标题/摘要/时间/标签，整卡覆盖层链到关联站点', () => {
    const html = renderCard(card())
    expect(html).toContain('example.com')
    expect(html).toContain('本周新增三个工具站')
    expect(html).toContain('从既有收录数据派生的')
    expect(html).toContain('href="/site/site-1"')
    expect(html).toContain('aria-label="查看关联站点：')
    expect(html).toContain('<time')
    // AC-C6：时间复用全站 relative-time 口径（固定 Asia/Shanghai），不另写一套格式化
    expect(html).toContain(`>${formatRelativeTime(NOW - 3 * 24 * 60 * 60 * 1000, NOW)}</time>`)
    expect(html).toContain('工具')
    expect(html).toContain('新收录')
    expect(html).toContain('focus-visible:ring-primary/50')
  })

  it('无 siteIds 时不渲染任何链接，标题仍完整渲染', () => {
    const html = renderCard(card({ siteIds: [] }))
    expect(html).not.toContain('<a ')
    expect(html).toContain('本周新增三个工具站')
  })
})

describe('AC-C3/C4：空态与降级分开', () => {
  it('空表显示「暂无快讯」和回首页出口，不显示 0 条计数', () => {
    const html = renderToStaticMarkup(createElement(NewsStream, { state: { status: 'ready', items: [] } }))
    expect(html).toContain('暂无快讯')
    expect(html).not.toContain('0 条')
    expect(html).toContain('href="/"')
    expect(html).toContain('data-news-state="ready"')
  })

  it('降级时如实说明且一张卡都不渲染（不拿旧条目冒充成功）', () => {
    const html = renderToStaticMarkup(createElement(NewsStream, {
      state: { status: 'degraded', message: '中枢未响应' },
    }))
    expect(html).toContain('data-news-state="degraded"')
    expect(html).toContain('暂时不可用')
    expect(html).not.toContain('data-news-card')
    expect(html).not.toContain('aria-busy="true"')
  })

  it('加载态是骨架 + aria-busy + 读屏文本', () => {
    const html = renderToStaticMarkup(createElement(NewsStream, { state: { status: 'loading' } }))
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('快讯加载中')
    expect(html).not.toContain('data-news-card')
  })

  it('ready 有条目时逐条渲染卡片', () => {
    const html = renderToStaticMarkup(createElement(NewsStream, {
      state: { status: 'ready', items: [card(), card({ id: 'news-2', title: '第二条快讯' })] },
      now: NOW,
    }))
    expect(html).toContain('data-news-card="news-1"')
    expect(html).toContain('data-news-card="news-2"')
  })
})

describe('过期分区：超 48h 的条目不进新鲜流', () => {
  it('全部新鲜时无横幅、无过期分区', () => {
    const html = renderToStaticMarkup(createElement(NewsStream, {
      state: { status: 'ready', items: [card({ publishedAt: NOW - 60 * 60 * 1000 }), card({ id: 'news-2', title: '第二条快讯', publishedAt: NOW - 2 * 60 * 60 * 1000 })] },
      now: NOW,
    }))
    expect(html).not.toContain('已过期')
    expect(html).not.toContain('未更新')
    expect(html).not.toContain('过期快讯')
    expect(html).toContain('data-news-card="news-1"')
    expect(html).toContain('data-news-card="news-2"')
  })

  it('混有 3 天前条目时横幅出现，过期条目只在过期分区内', () => {
    const html = renderToStaticMarkup(createElement(NewsStream, {
      state: { status: 'ready', items: [card({ publishedAt: NOW - 60 * 60 * 1000 }), card({ id: 'news-2', title: '三天前的快讯', publishedAt: NOW - 3 * 24 * 60 * 60 * 1000 })] },
      now: NOW,
    }))
    expect(html).toContain('已过期')
    expect(html).toContain('aria-label="过期快讯"')
    const staleSection = html.indexOf('aria-label="过期快讯"')
    expect(html.indexOf('data-news-card="news-1"')).toBeLessThan(staleSection)
    expect(html.indexOf('data-news-card="news-2"')).toBeGreaterThan(staleSection)
  })

  it('全部过期时仍渲染卡片（不谎称暂无快讯），横幅出现', () => {
    const html = renderToStaticMarkup(createElement(NewsStream, {
      state: { status: 'ready', items: [card(), card({ id: 'news-2', title: '第二条快讯' })] },
      now: NOW,
    }))
    expect(html).toContain('未更新')
    expect(html).toContain('aria-label="过期快讯"')
    expect(html).toContain('data-news-card="news-1"')
    expect(html).not.toContain('暂无快讯')
  })

  it('未注入 now 时静态首帧不读真实时钟分区，挂载后再按当前时刻分区', () => {
    const html = renderToStaticMarkup(createElement(NewsStream, {
      state: { status: 'ready', items: [card(), card({ id: 'news-2', title: '第二条快讯' })] },
    }))
    expect(html).toContain('data-news-card="news-1"')
    expect(html).toContain('data-news-card="news-2"')
    expect(html).not.toContain('aria-label="过期快讯"')
    expect(html).not.toContain('未更新')
  })

  it('边界：恰好 48h 为新鲜、48h+1ms 为过期', () => {
    expect(isNewsFresh(NOW - 48 * 60 * 60 * 1000, NOW)).toBe(true)
    expect(isNewsFresh(NOW - 48 * 60 * 60 * 1000 - 1, NOW)).toBe(false)
    expect(splitNewsByFreshness([card({ publishedAt: NOW - 48 * 60 * 60 * 1000 })], NOW).fresh).toHaveLength(1)
    expect(splitNewsByFreshness([card({ publishedAt: NOW - 48 * 60 * 60 * 1000 - 1 })], NOW).stale).toHaveLength(1)
  })
})

describe('快讯 tab 条：roving tabindex 与状态出口', () => {
  it('active tab 唯一，aria-selected/tabindex/aria-controls 对齐', () => {
    const html = renderToStaticMarkup(createElement(NewsTabStrip, {
      tabs: [
        { id: 'latest', label: '最新收录' },
        { id: 'editor', label: '编辑精选' },
      ],
      activeId: 'latest',
    }))
    expect(html).toContain('role="tablist"')
    expect((html.match(/role="tab"/g) ?? []).length).toBe(2)
    expect(html).toContain('aria-selected="true"')
    expect(html).toContain('aria-selected="false"')
    expect(html).toContain('tabindex="0"')
    expect(html).toContain('tabindex="-1"')
    expect(html).toContain('aria-controls="news-stream-panel"')
  })
})
