import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { Sidebar } from '../src/components/sidebar'
import { NavigationToolbar } from '../src/components/navigation-toolbar'
import { HomeBriefStrip } from '../src/components/home-brief-strip'
import { ThemeProvider } from '../src/components/theme-provider'
import type { NavigationData } from '../src/types/navigation'
import type { SiteConfig } from '../src/types/site'

/**
 * 首页收缩方案 C 渲染守卫（2026-12-12）：侧栏高频大类 + 探索/实验室聚合、
 * 顶栏只留登录/DIY/更多（快讯入口在更多→/brief）、简报胶囊首帧不渲染
 * （首页正文无快讯，胶囊仅今日中心小窗内且取数后才出现）。
 */
const siteInfo: SiteConfig = {
  basic: { title: '58q8网址导航大全', description: '导航', keywords: '导航' },
  appearance: { logo: '', favicon: '', theme: 'system' },
  navigation: { linkTarget: '_blank' },
}

const titles = ['AI 工具', '后端与云', '开发者资源', '前端开发', '设计与创意', '效率办公', '学习成长', '资讯媒体', '短剧', '影音娱乐']
const navigationData = {
  navigationItems: titles.map((title, i) => ({
    id: `cat-${i}`,
    title,
    items: [{ id: `sub-${i}`, title: `${title}子类`, items: [] }],
  })),
} as unknown as NavigationData

describe('首页收缩渲染', () => {
  it('侧栏：高频大类直达 + 探索/实验室聚合入口', () => {
    const html = renderToString(createElement(Sidebar, { navigationData, siteInfo }))
    expect(html).toContain('AI 工具')
    expect(html).toContain('探索/实验室')
  })

  it('顶栏：DIY 排版与更多入口在，热榜/今日不再直达', () => {
    const html = renderToString(
      createElement(ThemeProvider, null, createElement(NavigationToolbar, {
        siteConfig: siteInfo,
        onToggleSidebar: () => {},
        isSidebarOpen: false,
        onOpenTools: () => {},
        onOpenShortcuts: () => {},
        selectionMode: false,
        selectedIds: [],
        visibleSiteCount: 0,
        onToggleSelectMode: () => {},
        onSelectAllVisible: () => {},
        onToggleDiyLayout: () => {},
      })),
    )
    expect(html).toContain('DIY 排版')
    expect(html).toContain('aria-label="更多"')
    expect(html).not.toContain('title="热榜：全站高频与新品趋势"')
  })

  it('简报胶囊首帧不渲染（无数据不编假快讯）', () => {
    const html = renderToString(createElement(HomeBriefStrip))
    expect(html).toBe('')
  })
})
