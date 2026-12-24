// 简报详情可点守卫（2026-12-22 总表 R 线）：
// 历史时间线每一天必须能点进 /brief/<date> 详情页看全量条目，
// 不能只有截断摘要（新收录 4 个 / 热榜 3 条）且无处可点。
// 详情页本体走真实渲染（mock 取数三态），不只做字符串包含断言。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const probeState = vi.hoisted(() => ({
  current: { status: 'miss' } as
    | { status: 'miss' }
    | { status: 'failed' }
    | { status: 'ok'; data: Record<string, unknown> },
}))

vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...p }: { href?: string; children?: React.ReactNode }) =>
      React.createElement('a', { href, ...p }, children),
  }
})

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
}))

vi.mock('next/server', () => ({
  connection: async () => undefined,
}))

vi.mock('@/lib/server/brief', () => ({
  loadBriefByDate: async () => probeState.current,
  formatClock: () => '05:00',
}))

vi.mock('@/components/ui/container', async () => {
  const React = await import('react')
  return {
    Container: ({ children }: { children?: React.ReactNode }) =>
      React.createElement('main', null, children),
  }
})

vi.mock('@/components/footer', () => ({
  Footer: () => null,
}))

vi.mock('@/components/breadcrumbs', async () => {
  const React = await import('react')
  return {
    Breadcrumbs: ({ items }: { items: Array<{ label: string }> }) =>
      React.createElement('nav', null, items.map((i) => i.label).join(' / ')),
  }
})

afterAll(() => {
  vi.resetModules()
})

const here = dirname(fileURLToPath(import.meta.url))

function briefFixture(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    date: '2026-12-20',
    isToday: false,
    generatedAt: 1700000000000,
    opening: '今天的开场白',
    openingMode: 'template',
    hotPicks: [
      {
        source: 'weibo',
        sourceName: '微博热搜',
        rank: 1,
        title: '热点甲',
        url: 'https://s.weibo.com/weibo?q=a',
        hotValue: 1234567,
        hotLabel: '热',
        fetchedAt: 1700000000000,
      },
      {
        source: 'weibo',
        sourceName: '微博热搜',
        rank: 2,
        title: '热点乙',
        url: 'javascript:alert(1)',
        hotValue: null,
        hotLabel: null,
        fetchedAt: 1700000000000,
      },
      {
        source: 'baidu',
        sourceName: '百度热搜',
        rank: 1,
        title: '热点丙',
        url: 'https://top.baidu.com/board',
        hotValue: 5000,
        hotLabel: null,
        fetchedAt: 1700000000000,
      },
    ],
    newSitesScope: 'today',
    newSites: [
      {
        id: 'site-a',
        title: '新站甲',
        url: 'https://example.com',
        description: '一个新收录的站点',
        createdAt: 1700000000000,
        addedOn: '2026-12-20',
      },
      {
        id: 'site-b',
        title: '新站乙',
        url: 'https://example.org',
        description: null,
        createdAt: 1700000000000,
        addedOn: '2026-12-20',
      },
    ],
    watch: null,
    ...overrides,
  }
}

async function renderDetail(date = '2026-12-20') {
  const page = await import('../src/app/brief/[date]/page')
  const element = await page.default({ params: Promise.resolve({ date }) })
  return renderToStaticMarkup(element as never)
}

describe('简报详情可点', () => {
  it('时间线每一天渲染指向 /brief/<date> 的详情链接', async () => {
    const { BriefTimeline } = await import('../src/app/brief/brief-timeline')
    const day = {
      date: '2026-12-20',
      opening: '开场白',
      newSiteCount: 0,
      hotPickCount: 0,
      newSites: [],
      newSitesScope: 'recent' as const,
      hotPicks: [],
    }
    const html = renderToStaticMarkup(
      createElement(BriefTimeline, { history: { ok: true, days: [day], hasMore: false } as never }),
    )
    expect(html).toContain('href="/brief/2026-12-20"')
  })

  it('详情页路由存在且按日期取数、条目全量可点', () => {
    const pagePath = join(here, '../src/app/brief/[date]/page.tsx')
    expect(existsSync(pagePath)).toBe(true)
    const src = readFileSync(pagePath, 'utf8')
    // 按日期向中枢取那一天的简报（?date= 往期口径），不存在如实 404
    expect(src).toContain('loadBriefByDate')
    expect(src).toContain('notFound')
    // 热榜条目外链 + 新收录站内详情链，与今日版同口径
    expect(src).toContain('safeHref')
    // 2026-12-24 slug 化：内链走 siteDetailPath（slug 优先、缺失退 id）
    expect(src).toContain('siteDetailPath(site)')
  })

  it('详情页全量渲染：热榜外链/站内搜/新收录详情链都可点', async () => {
    probeState.current = { status: 'ok', data: briefFixture() }
    const html = await renderDetail()
    expect(html).toContain('2026-12-20 每日简报')
    expect(html).toContain('热榜精选（3 条）')
    expect(html).toContain('微博热搜')
    expect(html).toContain('百度热搜')
    // 热榜外链直达原平台（noopener），不安全 URL 落 '#'
    expect(html).toContain('href="https://s.weibo.com/weibo?q=a"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).not.toContain('javascript:alert')
    expect(html).toContain('href="#"')
    // 每条可站内搜
    expect(html).toContain(`href="/search?q=${encodeURIComponent('热点甲')}"`)
    // 新收录可点进站内详情，描述缺失不编造
    expect(html).toContain('当日新收录（2 个）')
    expect(html).toContain('href="/site/site-a"')
    expect(html).toContain('一个新收录的站点')
    expect(html).toContain('收录于 2026-12-20')
    // 回到今日版入口
    expect(html).toContain('href="/brief"')
  })

  it('空条目如实空态，不编造精选与新收录', async () => {
    probeState.current = {
      status: 'ok',
      data: briefFixture({ hotPicks: [], newSites: [], newSitesScope: 'recent' }),
    }
    const html = await renderDetail()
    expect(html).toContain('这一天的简报没有热榜精选和新收录条目')
    expect(html).not.toContain('热榜精选（')
  })

  it('往期不存在（miss）如实 404，不拿今日版冒充', async () => {
    probeState.current = { status: 'miss' }
    await expect(renderDetail('2026-12-19')).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it('中枢故障（failed）走错误边界，不伪装成 404', async () => {
    probeState.current = { status: 'failed' }
    await expect(renderDetail()).rejects.toThrow('brief-detail-unavailable')
  })

  it('取回日期与请求不一致时 404', async () => {
    probeState.current = { status: 'ok', data: briefFixture({ date: '2026-12-21' }) }
    await expect(renderDetail()).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it('非法日期页面与 metadata 都 404，不生成 canonical', async () => {
    const page = await import('../src/app/brief/[date]/page')
    await expect(renderDetail('2026-02-30')).rejects.toThrow('NEXT_NOT_FOUND')
    await expect(
      page.generateMetadata({ params: Promise.resolve({ date: 'garbage' }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND')
    const meta = await page.generateMetadata({ params: Promise.resolve({ date: '2026-12-20' }) })
    expect(meta.title).toBe('2026-12-20 每日简报')
    expect(meta.alternates?.canonical).toBe('/brief/2026-12-20')
    expect(meta.robots).toMatchObject({ index: false })
  })
})
