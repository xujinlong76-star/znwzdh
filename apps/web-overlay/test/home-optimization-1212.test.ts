import { describe, expect, it, vi, afterAll } from 'vitest'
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

import { SIDEBAR_COLLAPSED_KEY, SIDEBAR_PREPAINT_SCRIPT } from '../src/lib/sidebar-bootstrap'
import { isCategoryPartial, trimCategoryForInitialFlight } from '../src/lib/modular/category-index'
import { countCategorySites, estimateTruncatedSectionHeight } from '../src/lib/modular/category-counts'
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

describe('首页优化回归（2026-12-12）：首屏快讯折叠、侧栏防 CLS 与服务端并发', () => {
  it('SIDEBAR_PREPAINT_SCRIPT 使用与侧栏一致的存储键并写入 data-sidebar-collapsed', () => {
    expect(SIDEBAR_PREPAINT_SCRIPT).toContain(SIDEBAR_COLLAPSED_KEY)
    expect(SIDEBAR_PREPAINT_SCRIPT).toContain('data-sidebar-collapsed')
    // 2026-12-15 对齐：7fe6ec664（Priority+ 跨端收敛）把预涂抹断点从 1279 放宽到 1439，
    // 覆盖 1024–1439 窄桌面；断言随实现更新（原值 1279 是历史口径）。
    expect(SIDEBAR_PREPAINT_SCRIPT).toContain('max-width: 1439px')
  })

  it('首页 page.tsx 合并单批 Promise.all（无 getHomeSeo 串行瀑布；今日徽标随 #619 删除）', () => {
    const src = readAppFile('src/app/page.tsx')
    const homeStart = src.indexOf('export default async function HomePage')
    expect(homeStart).toBeGreaterThan(-1)
    const body = src.slice(homeStart)
    expect(body).not.toContain('const seo = await getHomeSeo()')
    expect(body).not.toContain('loadHomeTodayBadge')
    expect(body).toContain('getHomeSeo()')
  })

  it('搜索面板清理了重复的「React vs Vue」即输即算胶囊', () => {
    // main 拆分架构：壳 + 控制器 + 呈现层合并读取（断言语义不变：全架构只剩 1 处）
    const src = ['src/components/search-palette.tsx','src/hooks/use-search-palette-controller.ts','src/components/search/search-palette-presentation.tsx'].map((rel) => readAppFile(rel)).join('\n')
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
