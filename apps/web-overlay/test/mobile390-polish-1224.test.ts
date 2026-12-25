/**
 * 重力单4：390×844 移动端全站视觉巡检修复守卫（2026-12-24）。
 *
 * 先红后绿（基底 github/main@0b5c4e3b6）：
 * 1) 首页触屏卡片：actionBar 非桌面端改正常文档流（不再压盖标签与排名造成浅色幽灵字）；
 *    子分类 chip 隐形热区扩至 44px（after:-inset-y-2）；移动端移除重复视觉「58q8导航」标题。
 * 2) sites 目录页：SiteCard row meta 允许换行 + SiteSignalMeta 标签 nowrap/shrink-0，消除 1 字竖排。
 * 3) marketplace 插件市场：英雄区按钮网格化（grid-cols-2），消除 390px 下右缘越界 svg (418px)。
 * 4) category 分类页：筛选按钮/目录链/查看全部分类 44px 触控；推广条移动端换行不撞右缘；
 *    深色图标浅托盘保证 GitHub Copilot 等黑标可读。
 * 5) search 搜索页：搜索按钮 h-11、展开钮 min-h-11、高亮 mark 不插 px-0.5 防劈断品牌词。
 * 6) detail 详情页：测速/复制链接/复制 Markdown/信息有误/主 CTA 移动端均 >=44px。
 * 7) globals.css：移动端 footer 链接/订阅、面包屑、分页 >=44px 且隐藏 40×40 xm-tab 避免遮挡卡片右缘。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')
const readOverlay = (rel: string) => readFileSync(resolve(REPO_ROOT, 'apps/web-overlay', rel), 'utf8')

describe('单4 · 390×844 移动端视觉与触控回归守卫', () => {
  it('首页卡片触屏 actionBar 不压盖标签/排名（防浅色幽灵字），子分类 chip 扩至 44px，去重复标题', () => {
    const siteCard = readOverlay('src/components/site-card.tsx')
    expect(siteCard).toContain('pointer-fine:absolute pointer-fine:inset-x-0 pointer-fine:bottom-0')

    const navCard = readOverlay('src/components/navigation-card.tsx')
    expect(navCard).not.toContain('bg-card/98 dark:bg-card/95')

    const section = readOverlay('src/components/navigation-category-section.tsx')
    expect(section).not.toContain('after:-inset-y-1.5')
    expect(section).toContain('after:-inset-y-2')

    // 集成合入 card-menu 后，主语义标题由 navigation-toolbar.tsx 唯一承载（role="heading" aria-level={1} 58q8），
    // home-capsule-row 不再重复输出移动端 58q8导航 标题。
    const capsule = readOverlay('src/components/home-capsule-row.tsx')
    const capsuleCode = capsule.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(capsuleCode).not.toContain('58q8导航')

    const lazy = readOverlay('src/components/lazy-mount-section.tsx')
    expect(lazy).toContain('min-h-11 sm:min-h-0')
  })

  it('sites 目录行卡：meta 允许 flex-wrap 且健康/定价徽标 nowrap 防竖排 1 字挤压', () => {
    const siteCard = readOverlay('src/components/site-card.tsx')
    const rowBlock = siteCard.slice(siteCard.indexOf("if (variant === 'row')"), siteCard.indexOf('// compact'))
    expect(rowBlock).toContain('flex-wrap items-center gap-1.5')

    const signalMeta = readOverlay('src/components/site-signal-meta.tsx')
    expect(signalMeta).toContain('whitespace-nowrap shrink-0')

    const promo = readOverlay('src/components/promo-banner.tsx')
    expect(promo).toContain('absolute right-2.5 top-2.5 sm:static')
  })

  it('marketplace 英雄区操作按钮在 390px 下使用 grid-cols-2 换行，不产生横向越界 SVG', () => {
    const market = readOverlay('src/components/plugin-market-board.tsx')
    const groupStart = market.indexOf('aria-label="市场操作"')
    const groupTag = market.slice(groupStart, market.indexOf('>', groupStart) + 1)
    expect(groupTag).toContain('grid grid-cols-2')
    expect(groupTag).not.toContain('overflow-x-auto')
  })

  it('category 页：筛选钮/目录链 44px，推广条移动端竖排防拥挤，图标帧深色浅托盘防黑标隐形', () => {
    const filterBar = readOverlay('src/components/category-site-filter-bar.tsx')
    const filterBtnStart = filterBar.indexOf('setMobileExpanded(true)')
    const filterBtnTag = filterBar.slice(filterBtnStart, filterBar.indexOf('>', filterBtnStart) + 1)
    expect(filterBtnTag).toContain('min-h-11')

    const board = readOverlay('src/app/category/[slug]/category-board.tsx')
    expect(board).toContain('dark:bg-zinc-200/90')
    expect(board).toContain('placeholder="搜索全部站点（中文/拼音）（按 / 快速搜索）"')
    const pluginSecStart = board.indexOf('data-testid="category-related-plugins"')
    const pluginSec = board.slice(pluginSecStart, board.indexOf('</section>', pluginSecStart))
    expect(pluginSec).toContain('flex-col')
    expect(pluginSec).toContain('sm:flex-row')
  })

  it('search 页：搜索按钮 h-11、展开钮 min-h-11、高亮 mark 去掉 px-0.5 防劈词', () => {
    const search = readOverlay('src/app/search/search-results.tsx')
    expect(search).toContain('h-11 sm:h-10 shrink-0 rounded-xl bg-primary')
    expect(search).not.toContain('px-0.5 text-foreground')
    // 集成兼容单5（search-decision-1224）：保留 >=44px 触控与截断语义（inline-flex min-h-11 max-w-full ... truncate），不钉 inline-block/min-h-6 字面量。
    expect(search).toContain('min-h-11 max-w-full')
    expect(search).toContain('truncate')

    const facet = readOverlay('src/components/search-facet-bar.tsx')
    const toggleStart = facet.indexOf('setMobileExpanded((v) => !v)')
    const toggleOpen = facet.lastIndexOf('<button', toggleStart)
    const toggleTag = facet.slice(toggleOpen, facet.indexOf('aria-expanded=', toggleStart))
    const toggleClass = facet.slice(facet.indexOf('className=', toggleStart), facet.indexOf('>', facet.indexOf('className=', toggleStart)))
    expect(toggleOpen).toBeGreaterThan(-1)
    expect(toggleTag.length).toBeGreaterThan(0)
    expect(toggleClass).toContain('min-h-11')
  })

  it('detail 页：测速/复制链接/主 CTA/Markdown/信息有误移动端 >=44px', () => {
    const detail = readOverlay('src/components/site-detail-view.tsx')
    const speedStart = detail.indexOf('<span>本机测速</span>')
    const speedOpen = detail.lastIndexOf('<button', speedStart)
    const speedTagEnd = detail.indexOf('>', speedOpen)
    expect(speedOpen).toBeGreaterThan(-1)
    expect(detail.slice(speedOpen, speedTagEnd)).toContain('min-h-11')
    expect(detail).toContain('min-h-11 min-w-11 sm:min-h-0 sm:min-w-0')
    expect(detail).toContain('h-11 sm:h-9 text-xs px-4')
    expect(detail).toContain('h-11 sm:h-9 text-xs px-3')
  })

  it('globals.css 移动端 <640px 兜底 footer/面包屑/分页 44px 并隐藏 40×40 xm-tab 避免压卡', () => {
    const css = readOverlay('src/styles/globals.css')
    expect(css).toContain('footer nav a')
    expect(css).toContain('main nav[aria-label*="分页"] a')
    expect(css).toContain('nav[aria-label="面包屑"] a')
    expect(css).toContain('min-width: 2.75rem;')
    expect(css).toContain('data-chart-bar="true"')
    expect(css).toMatch(/max-width:\s*639px[\s\S]*\.xm-tab[\s\S]*display:\s*none\s*!important/)
  })
})
