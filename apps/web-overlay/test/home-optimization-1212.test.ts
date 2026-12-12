import { describe, expect, it, vi, afterAll } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      React.createElement('a', { href, ...props }, children),
  }
})

import { NewsPanel } from '../src/components/news/news-panel'
import { SIDEBAR_COLLAPSED_KEY, SIDEBAR_PREPAINT_SCRIPT } from '../src/lib/sidebar-bootstrap'
import { isCategoryPartial, trimCategoryForInitialFlight } from '../src/lib/modular/category-index'
import { countCategorySites, estimateTruncatedSectionHeight } from '../src/lib/modular/category-counts'
import type { NewsItemDto } from '../src/types/news'
import type { NavigationItem } from '../src/types/navigation'

afterAll(() => {
  vi.resetModules()
})

const HERE = dirname(fileURLToPath(import.meta.url))
function readAppFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => existsSync(p))
  if (!hit) throw new Error(`找不到源文件: ${rel}`)
  return readFileSync(hit, 'utf8')
}

const NOW = Date.parse('2026-12-12T12:00:00+08:00')

function makeItems(count: number, ageMs: number): NewsItemDto[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `news-${i + 1}`,
    title: `快讯标题 ${i + 1}`,
    summary: `第 ${i + 1} 条快讯摘要`,
    sourceUrl: 'https://example.com/news',
    publishedAt: NOW - ageMs - i * 60_000,
    tags: ['AI', '工具', '精选'],
    status: 'approved',
    derivedFrom: 'new-site',
    siteIds: [`site-${i + 1}`],
  }))
}

describe('首页优化回归（2026-12-12）：首屏快讯折叠、侧栏防 CLS 与服务端并发', () => {
  it('NewsPanel 传入 maxCollapsed=3 时默认只渲染 3 张紧凑卡并提供展开按钮，不霸屏 20 条', () => {
    const html = renderToStaticMarkup(
      createElement(NewsPanel, {
        rawItems: makeItems(20, 2 * 60 * 60 * 1000),
        degraded: false,
        now: NOW,
        maxCollapsed: 3,
        compact: true,
      }),
    )
    const cards = html.match(/data-news-card=/g) ?? []
    expect(cards).toHaveLength(3)
    expect(html).toContain('展开全部 20 条')
    expect(html).toContain('grid-cols-1')
    expect(html).toContain('lg:grid-cols-3')
  })

  it('全量过期且传入 maxCollapsed=3 时仍诚实提示未更新并仅展示 3 张紧凑卡', () => {
    const html = renderToStaticMarkup(
      createElement(NewsPanel, {
        rawItems: makeItems(20, 4 * 24 * 60 * 60 * 1000),
        degraded: false,
        now: NOW,
        maxCollapsed: 3,
        compact: true,
      }),
    )
    const cards = html.match(/data-news-card=/g) ?? []
    expect(cards).toHaveLength(3)
    expect(html).toContain('未更新')
    expect(html).toContain('aria-label="过期快讯"')
    expect(html).toContain('展开全部 20 条')
  })

  it('SIDEBAR_PREPAINT_SCRIPT 使用与侧栏一致的存储键并写入 data-sidebar-collapsed', () => {
    expect(SIDEBAR_PREPAINT_SCRIPT).toContain(SIDEBAR_COLLAPSED_KEY)
    expect(SIDEBAR_PREPAINT_SCRIPT).toContain('data-sidebar-collapsed')
    expect(SIDEBAR_PREPAINT_SCRIPT).toContain('max-width: 1279px')
  })

  it('首页 page.tsx 合并单批 Promise.all（无 getHomeSeo / loadHomeTodayBadge 串行瀑布）', () => {
    const src = readAppFile('src/app/page.tsx')
    const homeStart = src.indexOf('export default async function HomePage')
    expect(homeStart).toBeGreaterThan(-1)
    const body = src.slice(homeStart)
    expect(body).not.toContain('const seo = await getHomeSeo()')
    expect(body).not.toContain('const todayBadge = await loadHomeTodayBadge()')
    expect(body).toContain('getHomeSeo()')
    expect(body).toContain('loadHomeTodayBadge()')
  })

  it('搜索面板清理了重复的「React vs Vue」即输即算胶囊', () => {
    const src = readAppFile('src/components/search-palette.tsx')
    const matches = src.match(/label:\s*'React vs Vue'/g) ?? []
    expect(matches).toHaveLength(1)
  })

  it('NavigationCard 通过 dynamic 懒加载扩展变体，不静态打包进默认首屏', () => {
    const src = readAppFile('src/components/navigation-card.tsx')
    expect(src).not.toMatch(/import\s*\{\s*NavigationCardVariant\s*\}\s*from/)
    expect(src).toContain("import('@/components/navigation-card-variants')")
    expect(src).toContain('<NavigationCardVariant')
  })

  it('二级分片 trimCategoryForInitialFlight 对大类按组截断并保持真实计数与估算高度一致', () => {
    const makeSites = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `${prefix}-${i}`,
        title: `站点 ${prefix}-${i}`,
        href: `https://example.com/${prefix}/${i}`,
      }))

    const bigCat: NavigationItem = {
      id: 'reg-ai-tools',
      title: 'AI 工具',
      enabled: true,
      items: makeSites('direct', 10),
      subCategories: Array.from({ length: 10 }, (_, idx) => ({
        id: `sub-${idx}`,
        title: `子类 ${idx}`,
        enabled: true,
        items: makeSites(`s${idx}`, 20),
      })),
    }

    const trimmed = trimCategoryForInitialFlight(bigCat, 6)
    expect(isCategoryPartial(trimmed)).toBe(true)
    expect(trimmed.items).toHaveLength(6)
    // >8 子分类时首个非空子类保留 12 条，其余保留 6 条
    expect(trimmed.subCategories?.[0].items).toHaveLength(12)
    expect(trimmed.subCategories?.[1].items).toHaveLength(6)
    expect(trimmed.subCategories?.[0].totalCount).toBe(20)
    expect(countCategorySites(trimmed)).toBe(210)
    expect(estimateTruncatedSectionHeight(trimmed, 6)).toBe(
      estimateTruncatedSectionHeight(bigCat, 6),
    )

    // cardsPerGroup=0 时不截断
    const untrimmed = trimCategoryForInitialFlight(bigCat, 0)
    expect(isCategoryPartial(untrimmed)).toBe(false)
    expect(untrimmed).toBe(bigCat)

    // 未超限的小类原样返回，不打 partial 标记
    const smallCat: NavigationItem = {
      id: 'reg-small',
      title: '小类',
      enabled: true,
      items: makeSites('small', 4),
      subCategories: [{ id: 'sm-1', title: '子一', enabled: true, items: makeSites('sm1', 5) }],
    }
    const untouched = trimCategoryForInitialFlight(smallCat, 6)
    expect(isCategoryPartial(untouched)).toBe(false)
    expect(untouched).toBe(smallCat)
  })
})
