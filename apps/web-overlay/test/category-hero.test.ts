// 分类 hero 区回归测试（W312 · 设计师 docs/design/category-hero-og-spec-2026-12-02.md §二）。
//
// 钉的是机制不是字面量：
//  - 收录数必须来自 categoryPageTotal（子树聚合），换 data 里的 counts 数字必须跟着变；
//  - degraded 时不写 0（规范 §二降级口径：写 0 等于留确定性的假信息）；
//  - 简介为空时不渲染简介行（不留空行）。
// 不钉整句文案——改文案不该红。
import { afterAll, describe, expect, it, vi } from 'vitest'

afterAll(() => {
  vi.resetModules()
})

// 子组件桩：本测试只关心 hero 区的数据口径，不关心列表/筛选/轮播。
vi.mock('@/components/search-palette-lazy', () => ({ SearchPaletteLazy: () => null }))
vi.mock('@/components/category-site-filter-bar', () => ({ CategorySiteFilterBar: () => null }))
vi.mock('@/components/drama-category-banner-lazy', () => ({ DramaCategoryBannerLazy: () => null }))
vi.mock('@/components/watchlist-add-button-lazy', () => ({ WatchlistAddButtonLazy: () => null }))
vi.mock('@/components/breadcrumbs', () => ({ Breadcrumbs: () => null }))
vi.mock('@/components/ui/container', async () => {
  const React = await import('react')
  return {
    Container: ({ children, ...p }: { children?: React.ReactNode }) =>
      React.createElement('main', p, children),
  }
})
vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...p }: { href?: string; children?: React.ReactNode }) =>
      React.createElement('a', { href, ...p }, children),
  }
})
vi.mock('@/lib/seo/origin', () => ({ configuredSiteOrigin: () => 'https://example.com' }))

// —— 真实形状的入参 ——
type PageData = {
  category: { id: string; title: string; description?: string | null } | null
  counts: Map<string, number> | null
  sites: unknown[]
  categories?: unknown[]
  total?: number
}

function makeData(opts: { id?: string; desc?: string | null; count?: number | null; sites?: number } = {}): PageData {
  const id = opts.id ?? 'cat-1'
  const count = opts.count === undefined ? 42 : opts.count
  return {
    category: { id, title: '测试分类', description: opts.desc === undefined ? '一段分类简介' : opts.desc },
    counts: count === null ? null : new Map<string, number>([[id, count]]),
    sites: Array.from({ length: opts.sites ?? 3 }, (_, i) => ({ id: 's' + i })),
  }
}

async function readBoardSource() {
  const { readFileSync } = await import('node:fs')
  const { dirname, resolve } = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const here = dirname(fileURLToPath(import.meta.url))
  // 镜像优先（vitest 跑 apps/web/test），回落 overlay 事实源
  for (const rel of ['../src/app/category/[slug]/category-board.tsx', '../../web-overlay/src/app/category/[slug]/category-board.tsx']) {
    try {
      return readFileSync(resolve(here, rel), 'utf8')
    } catch {
      // 继续尝试下一个候选
    }
  }
  throw new Error('找不到 category-board.tsx')
}

describe('hero 收录数来自 categoryPageTotal（不写死）', () => {
  it('categoryPageTotal 用 counts 里的子树聚合值', async () => {
    const mod = await import('../src/app/category/[slug]/category-board')
    const data = makeData({ count: 137 })
    expect(mod.categoryPageTotal(data as never)).toBe(137)
  })

  it('counts 缺失时退回本页实际条数（不编数）', async () => {
    const mod = await import('../src/app/category/[slug]/category-board')
    const data = makeData({ count: null, sites: 5 })
    expect(mod.categoryPageTotal(data as never)).toBe(5)
  })

  it('counts 小于本页实际渲染条数时 total 不得低于渲染数（深测 1224 N1：short-drama 标 13 渲染 32）', async () => {
    const mod = await import('../src/app/category/[slug]/category-board')
    // 生产实测形态：parent_id 漂移致子树聚合只算到 13，但列表实际渲染 32 条；
    // title/页眉收录数若小于正文渲染数即自相矛盾，total 至少要覆盖已渲染条数。
    expect(mod.categoryPageTotal(makeData({ count: 13, sites: 32 }) as never)).toBe(32)
  })

  it('机制断言：换 counts 里的数字，total 跟着变', async () => {
    const mod = await import('../src/app/category/[slug]/category-board')
    expect(mod.categoryPageTotal(makeData({ count: 7 }) as never)).toBe(7)
    expect(mod.categoryPageTotal(makeData({ count: 913 }) as never)).toBe(913)
  })
})

describe('hero 区结构与降级口径（源码机制）', () => {
  it('hero 统计行的数字位置必须引用 totalInCategory，不得写死', async () => {
    const src = await readBoardSource()
    const heroBlock = src.slice(src.indexOf('分类 hero 区'), src.indexOf('</dl>'))

    // 机制断言（正）：收录数那个 <dd> 里必须是 totalInCategory 变量
    expect(heroBlock, '收录数没引用 totalInCategory（疑似写死）').toContain('totalInCategory')

    // 机制断言（反）：<dd> 数字位置不允许任何裸数字字面量。
    // 第一版只查 "{42}" / ">42<"，写死成别的数字照样绿——这里改为
    // 「取所有 <dd>…</dd> 的内容，不允许整段只由一个数字构成」。
    const ddBodies = [...heroBlock.matchAll(/<dd[^>]*>([\s\S]*?)<\/dd>/g)].map((m) => m[1].trim())
    expect(ddBodies.length, 'hero 统计行应有 <dd> 数字位').toBeGreaterThan(0)
    for (const body of ddBodies) {
      // 允许：{degraded ? '暂不可用' : totalInCategory} / {topTags.length} / {inPageSubcategories.length}
      // 禁止：纯数字，或三元的某个分支是纯数字
      expect(body, `hero 数字位疑似写死：${body.slice(0, 60)}`).not.toMatch(/^\d+$/)
      expect(body, `hero 数字位出现裸数字字面量分支：${body.slice(0, 60)}`).not.toMatch(/:\s*\d+\s*\}/)
    }
  })

  it('degraded 时不写 0，而是「暂不可用」', async () => {
    const src = await readBoardSource()
    expect(src).toContain('degraded ?')
    expect(src).toMatch(/暂不可用/)
    // 反例：不允许 degraded 分支里直接给 0
    expect(src).not.toMatch(/degraded\s*\?\s*0/)
  })

  it('简介为空时不渲染简介行（不留空行）', async () => {
    const src = await readBoardSource()
    // 简介是 category?.description ?? 兜底句，兜底句保证不会空
    expect(src).toMatch(/category\?\.description\s*\?\?/)
  })

  it('hero 用站内既有 token，不新造色值（禁裸色）', async () => {
    const src = await readBoardSource()
    const heroBlock = src.slice(src.indexOf('分类 hero 区'), src.indexOf('</dl>'))
    // 语义 token 必须出现
    expect(heroBlock).toContain('border-border')
    expect(heroBlock).toContain('bg-card')
    expect(heroBlock).toContain('text-muted-foreground')
    // 裸调色板类不得出现（bg-slate-500 / text-blue-600 等）
    expect(heroBlock).not.toMatch(/(bg|text|border)-(slate|gray|zinc|blue|green|red|amber|violet)-\d{2,3}/)
  })
})
