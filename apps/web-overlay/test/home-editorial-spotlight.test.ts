import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { HomeEditorialSpotlight } from '@/components/home-editorial-spotlight'

describe('HomeEditorialSpotlight（同行优点 1-8 融合）', () => {
  it('渲染搜索触发、热门词 chips、收藏/对比入口及精选真实站点卡（0px 直角，无假评分/无快讯）', () => {
    const html = renderToString(
      createElement(HomeEditorialSpotlight, {
        sourceLabel: 'AI 工具',
        featuredSites: [
          {
            id: 'nav-1',
            title: 'Cursor',
            href: 'https://cursor.com',
            description: 'AI 编程编辑器，AI 写作与办公工具，文案生成与内容处理',
            enabled: true,
          },
          {
            id: 'nav-2',
            title: 'LangGraph',
            href: 'https://github.com/langchain-ai/langgraph',
            description: '多智能体编排框架',
            enabled: true,
          },
        ] as never,
        recentVisits: [
          { id: 'nav-1', title: 'Cursor', href: 'https://cursor.com', visitedAt: Date.now() },
        ] as never,
      }),
    )
    expect(html).toContain('data-testid="home-editorial-spotlight"')
    expect(html).toContain('data-testid="hero-search-trigger"')
    expect(html).toContain('href="/search?q=AI%20%E7%BC%96%E7%A8%8B"')
    expect(html).toContain('href="/favorites"')
    expect(html).toContain('href="/compare"')
    expect(html).toContain('Cursor')
    expect(html).toContain('LangGraph')
    expect(html).toContain('data-testid="home-recent-visits"')
    expect(html).not.toContain('hidden xl:flex')
    expect(html).not.toContain('文案生成与内容处理')
    expect(html).not.toContain('AI快讯')
    expect(html).not.toContain('rounded-full')
  })

  it('无最近访问时不渲染伪造历史；无精选站点时不渲染空精选栏', () => {
    const html = renderToString(
      createElement(HomeEditorialSpotlight, {
        featuredSites: [],
        recentVisits: [],
      }),
    )
    expect(html).not.toContain('data-testid="home-curated-shelf"')
    expect(html).not.toContain('data-testid="home-recent-visits"')
    expect(html).not.toContain('最近访问')
  })
})
