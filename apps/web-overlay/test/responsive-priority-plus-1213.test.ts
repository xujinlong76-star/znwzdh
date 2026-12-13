import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SIDEBAR_RAIL_TITLES, sidebarRailTitle } from '../src/lib/sidebar-titles'
import { SIDEBAR_PREPAINT_SCRIPT } from '../src/lib/sidebar-bootstrap'

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

describe('Priority+ 跨端响应式收敛守卫（2026-12-13）', () => {
  it('sidebarRailTitle 为 13 寸本 68px 导轨提供 ≤2 字无歧义短标', () => {
    expect(sidebarRailTitle('AI 工具')).toBe('AI')
    expect(sidebarRailTitle('后端云与运维')).toBe('云端')
    expect(sidebarRailTitle('开发者资源')).toBe('研发')
    expect(sidebarRailTitle('设计与创意')).toBe('设计')
    expect(sidebarRailTitle('效率办公')).toBe('效率')
    for (const v of Object.values(SIDEBAR_RAIL_TITLES)) {
      expect(v.length).toBeGreaterThan(0)
      expect(v.length).toBeLessThanOrEqual(2)
    }
    expect(sidebarRailTitle('未知超长分类名')).toBe('未知')
  })

  it('1024–1439px 预绘与运行时默认 68px 微缩导轨 + position: fixed 防 CLS 悬浮展开 + 核心/更多分组', () => {
    expect(SIDEBAR_PREPAINT_SCRIPT).toContain('(min-width: 1024px) and (max-width: 1439px)')
    const css = read('../src/styles/globals.css')
    expect(css).toContain('width: 68px;')

    const sidebar = read('../src/components/sidebar.tsx')
    expect(sidebar).toContain('sidebarRailTitle(category.title)')
    expect(sidebar).toContain("width: '68px'")
    expect(sidebar).toContain("width: '220px'")
    expect(sidebar).toContain('fixed! left-0 top-0 bottom-0 z-40')
    expect(sidebar).toContain('data-sidebar-overlay={isOverlayFloating')
    expect(sidebar).toContain('data-testid="sidebar-more-categories-toggle"')
    expect(sidebar).toContain('250')
  })

  it('顶栏 Priority+ 降噪、平板去 DIY 误触与单搜索框作用域吸收', () => {
    const toolbar = read('../src/components/navigation-toolbar.tsx')
    expect(toolbar).toContain('focusedCategoryTitle?: string | null')
    expect(toolbar).toContain('中搜索，或按 Tab 搜全站')
    // 13 寸本及以下多选模式收敛进下拉菜单，宽屏 >=1440px 才行内显示
    expect(toolbar).toContain('hidden min-[1440px]:inline-flex')
    // 平板端隐藏顶栏 DIY 排版防触屏拖拽冲突，收进菜单标注桌面端更佳
    expect(toolbar).toContain('md:hidden lg:inline-flex')
    expect(toolbar).toContain('DIY 排版（桌面端体验更佳）')
    // 用户中心平板起可见
    expect(toolbar).toContain('hidden md:inline-flex')

    const section = read('../src/components/navigation-category-section.tsx')
    expect(section).toContain('<SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />')
    expect(section).not.toContain('<span className="hidden text-[11px] xl:inline">类目筛选</span>')
  })

  it('平板端横滑分类胶囊条具备 Headroom 自动显隐模式', () => {
    const bar = read('../src/components/category-quick-jump-bar.tsx')
    expect(bar).toContain('data-headroom-hidden=')
    expect(bar).toContain('-translate-y-full opacity-0 pointer-events-none')
  })
})
