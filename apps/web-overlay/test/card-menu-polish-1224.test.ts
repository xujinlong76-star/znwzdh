/**
 * 单2：卡片 / 菜单 / 悬停 / 计数单源 / popularity 契约 / 分类首屏 回归守卫（2026-12-24）。
 *
 * 先红后绿（基底 feat/dual-style-port-1224@67e8ffd7）：
 * 1) popularity 与 health.freshness/checkedAgeMs 契约与生成物同源（无手工交叉补丁）；
 * 2) 预览裁剪（previewTrimmed）与 DIY 占位 / LazyMount / 侧栏 / 下拉菜单子分类计数单源；
 * 3) 卡片四态：触屏 actionBar 边距兜底一致、rich 底部避让 58px、Bento 图标变量兜底 3rem、
 *    无简介不重复域名、data-layout="card" 允许 3 行简介、focus-visible 轮廓内缩不被裁切；
 * 4) category-menu-dropdown 不强锁死高（短列表无大空白、多组不半截裁行）且按实际可滚动提示；
 * 5) 分类页移动端 44px 触控目标（子分类筛选钮、外链钮）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as categoryCounts from '../src/lib/modular/category-counts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')
const readRepo = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), 'utf8')
const readOverlay = (rel: string) => readRepo(`apps/web-overlay/${rel}`)

describe('单2 · 1. popularity 与 health.freshness 契约单源', () => {
  it('packages/core SiteCardSignal 声明 checkedAgeMs / freshness / popularity，生成物与 site-signals 同源', () => {
    const coreMisc = readRepo('packages/core/src/rest-responses/misc.ts')
    const cardSignalBlock = coreMisc.slice(
      coreMisc.indexOf('export const SiteCardSignal'),
      coreMisc.indexOf('export const SiteDecisionBatchResponse'),
    )
    expect(cardSignalBlock).toContain('checkedAgeMs')
    expect(cardSignalBlock).toContain('freshness')
    expect(cardSignalBlock).toContain('popularity')

    const generated = readOverlay('src/lib/rest-contracts.generated.ts')
    const genBlock = generated.slice(
      generated.indexOf('export interface SiteDecisionBatchResponse'),
      generated.indexOf('export interface RelatedTagsResponse'),
    )
    expect(genBlock).toContain('freshness')
    expect(genBlock).toContain('popularity')

    const signals = readOverlay('src/lib/site-signals.ts')
    expect(signals).toContain("export type SiteCardSignal = SiteDecisionBatchResponse['signals'][string]")
    expect(signals).not.toContain('interface SiteCardPopularity')
  })
})

describe('单2 · 2. 计数单源（previewTrimmed 子分类 + DIY 占位 + LazyMount + 依赖数组）', () => {
  it('countSubCategorySites 在 previewTrimmed 时认真实 totalCount，非裁剪态只数 active', () => {
    const fn = (categoryCounts as {
      countSubCategorySites?: (
        sub: { items?: unknown[] | null; totalCount?: number } | undefined,
        parentPreviewTrimmed?: boolean,
      ) => number
    }).countSubCategorySites
    expect(typeof fn).toBe('function')
    expect(
      fn!({ items: Array.from({ length: 16 }, (_, i) => ({ id: `s${i}`, status: 'active' })), totalCount: 80 }, true),
    ).toBe(80)
    expect(
      fn!(
        {
          items: [
            { id: 'a', status: 'active' },
            { id: 'b', status: 'broken' },
            { id: 'c', status: 'pending' },
            { id: 'd', status: 'active', enabled: false },
          ],
          totalCount: 99,
        },
        false,
      ),
    ).toBe(1)
    expect(fn!({ items: undefined, totalCount: 12 }, false)).toBe(12)
  })

  it('navigation-category-section / sidebar / navigation-content / support 全走单源计数且无陈旧闭包', () => {
    const section = readOverlay('src/components/navigation-category-section.tsx')
    expect(section).toContain('countSubCategorySites')
    expect(section).not.toContain('sub.items ? countCountableItems(sub.items) : (sub.totalCount ?? 0)')
    expect(section).not.toContain('subCategory.items ? countCountableItems(subCategory.items) : (subCategory.totalCount ?? 0)')
    expect(section).toContain('countCountableItems(sortedDirectItems)')

    const sidebar = readOverlay('src/components/sidebar.tsx')
    expect(sidebar).toContain('countSubCategorySites')
    expect(sidebar).not.toContain('subCategory.items ? countCountableItems(subCategory.items) : (subCategory.totalCount ?? 0)')

    const content = readOverlay('src/components/navigation-content.tsx')
    expect(content).not.toContain('{countCategorySites(category)} 站点')
    expect(content).not.toContain('count={countCategorySites(category)}')
    // renderUnifiedBentoBlock 依赖数组须包含 pillCounts，防缓存旧计数
    const cbStart = content.indexOf('const renderUnifiedBentoBlock = useCallback')
    const cbEnd = content.indexOf('const [quickDockOpen', cbStart)
    const cbBody = content.slice(cbStart, cbEnd)
    const depsTail = cbBody.slice(cbBody.lastIndexOf('['))
    expect(depsTail).toContain('pillCounts')
    expect(content).toContain('activeTotalCount={pillCounts.get(')

    const support = readOverlay('src/components/navigation-content-support.tsx')
    expect(support).toContain('activeTotalCount')
  })
})

describe('单2 · 3. 卡片四态、图标、简介 3 行、域名去重与 focus-visible', () => {
  it('site-card 触屏 actionBar 负边距兜底与 SHELL_GRID_SURFACE.card 的 0.875rem 对齐', () => {
    const siteCard = readOverlay('src/components/site-card.tsx')
    expect(siteCard).not.toContain('-mx-[var(--density-card-padding,0.625rem)]')
    expect(siteCard).not.toContain('-mb-[var(--density-card-padding,0.625rem)]')
    expect(siteCard).toContain('-mx-[var(--density-card-padding,0.875rem)]')
    expect(siteCard).toContain('-mb-[var(--density-card-padding,0.875rem)]')
  })

  it('navigation-card Bento 图标兜底 3rem、rich 底距 58px、无简介时不重复渲染域名', () => {
    const card = readOverlay('src/components/navigation-card.tsx')
    expect(card).not.toContain('h-[var(--density-icon-size,2.5rem)]')
    expect(card).toContain("pb-[58px]")
    expect(card).toContain('const cleanedDesc = stripTemplateDescriptionTail(item.description)')
    expect(card).toContain('showBottomDomain')
  })

  it('display-mode.css card 骨架允许 3 行简介（与 SiteCard line-clamp-3 一致，不压回 2 行）', () => {
    const css = readOverlay('src/styles/display-mode.css')
    const cardDescMatch = css.match(/\.nav-site-grid\[data-layout="card"\]\s+\.nav-site-desc\s*\{([^}]*)\}/)
    expect(cardDescMatch).not.toBeNull()
    expect(cardDescMatch![1]).toContain('-webkit-line-clamp: 3')
  })

  it('visual-styles.css 卡片覆盖层链接 focus-visible 使用负 offset，防止被 overflow-hidden 裁切', () => {
    const css = readOverlay('src/styles/visual-styles.css')
    expect(css).toMatch(/focus-visible[\s\S]*outline-offset:\s*-2px/)
    expect(css).not.toContain('[aria-label*="子分类快速切换"] .overflow-x-auto')

    const navCard = readOverlay('src/components/navigation-card.tsx')
    expect(
      (navCard.match(/group-focus-within\/card:opacity-100 group-focus-within\/card:pointer-events-auto/g) ?? []).length,
    ).toBe(2)

    const siteCard = readOverlay('src/components/site-card.tsx')
    expect(siteCard).toContain('flex min-w-0 flex-wrap items-start gap-x-1.5 gap-y-0.5')
  })
})

describe('单2 · 4. category-menu-dropdown 自适应限高与真实滚动提示', () => {
  it('不使用固定 h-[316px] 强制拉空短列表，多组不腰斩末行，视口不越底边且按实际可滚提示', () => {
    const src = readOverlay('src/components/category-menu-dropdown.tsx')
    expect(src).not.toContain('h-[316px]')
    expect(src).not.toContain('min-h-[220px]')
    expect(src).toContain('scrollHeight > ')
    expect(src).toContain('openUpward')
    expect(src).toMatch(/(?:groups\.length|groupCount) > 1 \? 296 : 316/)
  })
})

describe('单2 · 5. 分类页移动端 44px 触控目标与搜索框宽度', () => {
  it('子分类筛选按钮、外链按钮具备移动端 >=44px 热区，且页头搜索框不裁切占位符', () => {
    const filterBar = readOverlay('src/components/category-site-filter-bar.tsx')
    const subStart = filterBar.indexOf('const renderSubcategoryButtons')
    const subEnd = filterBar.indexOf('const renderTagButtons')
    const subBlock = filterBar.slice(subStart, subEnd)
    expect(subBlock).toContain('min-h-11')

    const board = readOverlay('src/app/category/[slug]/category-board.tsx')
    const outStart = board.indexOf('<SiteOutboundLink')
    const outEnd = board.indexOf('</SiteOutboundLink>', outStart)
    const outBlock = board.slice(outStart, outEnd)
    expect(outBlock).toContain('min-h-11')
    expect(outBlock).toContain('min-w-11')
    expect(board).not.toContain('w-full sm:w-72 shrink-0')
  })
})
