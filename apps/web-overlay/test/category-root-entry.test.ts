// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { CategoryBoard } from '../src/app/category/[slug]/category-board'
import { CategoryIndexFilterableList } from '../src/components/category-index-filterable-list'
import { DirectoryPillToolbar } from '../src/components/directory-pill-toolbar'
import { countCategorySites } from '../src/lib/modular/category-counts'
import { categoryUrlKey } from '../src/lib/seo/category-url'
import { MIN_SITES_FOR_CATEGORY_INDEX } from '../src/lib/seo/thresholds'
import type { HubCategory } from '../src/lib/server/categories'
import type { NavigationDataRaw } from '../src/types/navigation'

// 仅隔离异步壳、站点设置和无关搜索面板。分类渲染、Link、排序、计数与 JSON-LD 均走真实实现。
vi.mock('@/components/footer', () => ({ Footer: () => null }))
vi.mock('@/components/breadcrumbs', () => ({ Breadcrumbs: () => null }))
vi.mock('@/components/search-palette-lazy', () => ({ SearchPaletteLazy: () => null }))
vi.mock('@/lib/seo/origin', () => ({ configuredSiteOrigin: () => 'https://example.org' }))
vi.mock('@/lib/site-config-source', () => ({ readSiteSettings: async () => ({ navigation: {} }) }))
afterAll(() => { vi.resetModules() })

const root = { id: 'root', slug: 'root-test', title: '分类甲' }
const other = { id: 'other', slug: 'other-test', title: '分类乙' }
const leaves = Array.from({ length: 14 }, (_, i) => ({
  id: 'child-' + i, slug: 'leaf-' + i, title: '分组' + i, parentId: root.id, sort: i + 1,
}))
const counts = new Map<string, number>([
  [root.id, 231], [other.id, 12], ['off', 10], ['thin', 1],
  ...leaves.map((leaf, i): [string, number] => [leaf.id, 10 + i]),
])
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html')
const links = (page: Document, slug: string) =>
  Array.from(page.querySelectorAll<HTMLAnchorElement>('a[href="/category/' + slug + '"]'))

const fixture = [root, other, ...leaves.slice().reverse(),
  { id: 'off', title: '停用', parentId: root.id, enabled: false },
  { id: 'thin', title: '薄分类', parentId: root.id },
]
const catalogPath = resolve(dirname(fileURLToPath(import.meta.url)), '../src/navsphere/content/navigation.json')
const { navigationItems }: NavigationDataRaw = JSON.parse(readFileSync(catalogPath, 'utf8'))
const visibleRoots = navigationItems.filter(c => c.enabled !== false && countCategorySites(c) >= MIN_SITES_FOR_CATEGORY_INDEX)

async function board(category: HubCategory, requested = 1, categories: HubCategory[] = fixture, totals = counts) {
  return parse(renderToStaticMarkup(await CategoryBoard({
    name: category.title, urlKey: categoryUrlKey(category), requested,
    data: { categories, category, counts: totals, sites: [], res: { hits: [] }, degraded: false, qualifies: true },
  })))
}

describe('分类入口按当前页面的目的地址唯一', () => {
  it('首页目录带和分类总览各自只链接每个根一次', () => {
    const roots = visibleRoots.map(c => ({ id: c.id, title: c.title, slug: categoryUrlKey(c), count: countCategorySites(c) }))
    expect(roots.length).toBeGreaterThan(0)
    const home = parse(renderToStaticMarkup(createElement(DirectoryPillToolbar, { links: roots })))
    const index = parse(renderToStaticMarkup(createElement(CategoryIndexFilterableList, {
      groups: roots.map(c => ({ ...c, href: '/category/' + c.slug, rootCount: c.count, leaves: [] })),
      totalLeaves: 0,
    })))
    for (const page of [home, index]) {
      expect(roots.map(c => links(page, c.slug).length)).toEqual(roots.map(() => 1))
    }
  })

  it('导航整包的每个达标子分类均有且仅有一条直达链接，不按历史最大叶数截断', async () => {
    for (const parent of visibleRoots) {
      const children = (parent.subCategories ?? []).map(c => ({ ...c, parentId: parent.id }))
      const categories = [parent, ...children]
      const totals = new Map(categories.map(c => [c.id, countCategorySites(c)]))
      const page = await board(parent, 1, categories, totals)
      for (const child of children) {
        const eligible = child.enabled !== false && totals.get(child.id)! >= MIN_SITES_FOR_CATEGORY_INDEX
        expect.soft(links(page, categoryUrlKey(child)).length, child.id).toBe(eligible ? 1 : 0)
      }
    }
  })

  it('同一目的页的新旧 slug 同时存在时，只保留排序靠前的计数入口', async () => {
    const current = { ...leaves[0]!, slug: 'chat-assistants' }
    const legacy = { ...leaves[1]!, slug: 'ai-chat' }
    const page = await board(root, 1, [root, legacy, current])
    const entries = links(page, current.slug)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.textContent).toContain('(10)')
  })

  it.each([1, 2])('根分类第 %i 页只保留有计数的直达轨，末项不丢且顺序不变', async requested => {
    const page = await board(root, requested)
    expect(leaves.map(c => links(page, c.slug).length)).toEqual(leaves.map(() => 1))
    const entries = Array.from(page.querySelectorAll('a[href^="/category/leaf-"]'))
    expect(entries.map(a => a.getAttribute('href'))).toEqual(leaves.map(c => '/category/' + c.slug))
    entries.forEach((a, i) => {
      expect(a.textContent).toContain(leaves[i]!.title)
      expect(a.textContent).toContain('(' + (10 + i) + ')')
    })
    expect([...links(page, 'off'), ...links(page, 'thin')]).toHaveLength(0)
  })

  it('策展与子分类重合时直达轨优先，不丢跨树入口或根页 ItemList', async () => {
    const page = await board({ ...root, relatedCategories: ['child-0', 'other'] })
    expect([links(page, 'leaf-0').length, links(page, 'other-test').length]).toEqual([1, 1])
    const script = page.querySelector('script[type="application/ld+json"]')!
    const items: { url: string }[] = JSON.parse(script.textContent!).itemListElement
    expect(items.map(item => item.url)).toEqual(leaves.map(c => 'https://example.org/category/' + c.slug))
  })

  it('叶页仍有同级与跨树推荐，不指回自己', async () => {
    const page = await board({ ...leaves[0]!, relatedCategories: ['other'] })
    expect(links(page, 'leaf-0')).toHaveLength(0)
    expect(links(page, 'leaf-1')).toHaveLength(1)
    expect(links(page, 'other-test')).toHaveLength(1)
  })
})
