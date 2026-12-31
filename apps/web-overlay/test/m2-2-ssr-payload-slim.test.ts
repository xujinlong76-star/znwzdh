// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NavigationData, NavigationItem, NavigationSubItem } from '@/types/navigation'
import { applyVideoTotalCounts } from '@/lib/video-count'
import { projectCardCategory, projectCardItem } from '@/lib/video-card-projection'
import { countCategorySites } from '@/lib/modular/category-counts'
import { trimInitialCategory } from '@/lib/modular/category-index'

// 固定读库边界，执行真实页面、计数、投影、ItemList 与浏览交互。封面已带代理路径。
const state = vi.hoisted(() => ({ home: [] as NavigationItem[], videos: [] as NavigationItem[] }))
vi.mock('next/cache', () => ({ cacheLife() {}, cacheTag() {} }))
vi.mock('@/lib/github', () => ({ getFileContent: async () => ({}), getFileContentFresh: async () => ({}) }))
vi.mock('@/lib/navigation-catalog-read', () => ({
  loadNavigationCatalog: async () => ({ data: { navigationItems: state.home }, degraded: false }),
  repairCatalogWithDoc: async (data: unknown) => data,
}))
vi.mock('@/lib/video-catalog-read', () => ({ loadVideoCatalog: async () => ({ data: { navigationItems: state.videos } }) }))
vi.mock('@/lib/data-loader', () => ({
  getProcessedData: (navigationData: NavigationData) => ({
    navigationData, siteData: { basic: { title: '导航', description: '站点导航'.repeat(16) }, appearance: {} },
  }),
}))
vi.mock('@/lib/server/categories', () => ({
  loadCategories: async () => state.home,
  loadActiveCategoryCounts: async () => new Map(state.home.map(c => [c.id, countCategorySites(c)])),
  categoryDisplayName: (c: NavigationItem) => c.title,
}))
vi.mock('@/lib/server/hub', () => ({ hubGet: async () => ({ items: [{
  id: 'p', slug: 'plug', name: '插件', kind: 'theme', manifest: {}, readme: '文档'.repeat(500), versions: ['v1'],
}] }) }))
vi.mock('@/lib/server/cinema-media', () => ({ getFirstDramaPoster: async () => null }))
vi.mock('@/lib/media-proxy', () => ({ withSignedVideoIcons: (data: NavigationData) => data }))
vi.mock('@/lib/seo/origin', () => ({ configuredSiteOrigin: () => 'https://example.com' }))
vi.mock('@/lib/seo/json-ld', () => ({ webSiteLd: () => ({}), organizationLd: () => ({}) }))
vi.mock('@/components/navigation-content', () => ({ NavigationContent: () => null }))
vi.mock('@/components/json-ld', () => ({ JsonLd: () => null }))
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/sidebar', () => ({ Sidebar: () => null }))
vi.mock('@/components/search-bar', () => ({ SearchBar: () => null }))
vi.mock('@/components/mode-toggle', () => ({ ModeToggle: () => null }))
vi.mock('@/components/density-toggle', () => ({ DensityToggle: () => null }))
vi.mock('@/components/video-card', () => ({ VideoCard: ({ item }: { item: NavigationSubItem }) => item.title }))
vi.mock('@/lib/client-auto-auth', () => ({ hasAdminAccess: async () => false }))

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8')
const site = (id: string) => ({
  id, title: `站点 ${id}`, href: `https://example.com/${id}`, slug: `site-${id}`,
  description: '精选开发工具与使用指南', tags: ['工具', '开发'], icon: `/icons/${id}.svg`,
})
// 仅使用旧白名单已保留的字段，避免拿未投影的大字段人为抬高基线。
const video = (id: string) => ({
  ...site(id), title: `视频 ${id}`, icon: `https://img.example.com/${id}.jpg`,
  mediaProxyIconUrl: `/api/media-proxy?url=https%3A%2F%2Fimg.example.com%2F${id}.jpg`,
  description: '实战视频教程，含示例与讲解。'.repeat(20),
  videoConfig: { type: 'bilibili' as const, author: '讲师', durationSec: 360, tags: ['工具', '开发'] },
})
function category(id: string, groups: number, size: number, make: (id: string) => NavigationSubItem): NavigationItem {
  const items = (key: string) => Array.from({ length: size }, (_, i) => make(`${key}-${i}`))
  return {
    id, title: `分类${id}`, items: items(id),
    subCategories: Array.from({ length: groups }, (_, i) => ({
      id: `${id}s${i}`, title: `方向${i}`, parentId: id, items: items(`${id}s${i}`),
    })),
  }
}
async function homeProps() {
  const { default: HomePage } = await import('../src/app/page')
  return (await HomePage({})).props.children[0].props
}
async function videoPage() {
  const { default: VideosPage } = await import('../src/app/videos/page')
  const [schema, content] = (await VideosPage()).props.children
  return { schema: schema?.props.data, props: content.props }
}
beforeEach(() => {
  for (const key of ['INITIAL_ITEMS_PER_GROUP', 'INITIAL_SSR_CATEGORIES', 'CARDS_PER_GROUP']) {
    vi.stubEnv(`NAVHUB_HOME_${key}`, '')
  }
  state.home = [category('a', 24, 40, site), category('b', 24, 40, site), category('c', 3, 20, site)]
  state.videos = Array.from({ length: 8 }, (_, i) => category(`v${i}`, 4, 12, video))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('M2-2 首页真实 props', () => {
  it('只给默认可见组预览，保留完整索引、目录带与精选，按同一份 props 比字节', async () => {
    const props = await homeProps()
    const old = { ...props, navigationData: { navigationItems: state.home.slice(0, 2).map(c => trimInitialCategory(c, 16)) } }
    console.info(`home props: ${bytes(old)} -> ${bytes(props)} B`)
    expect(bytes(props)).toBeLessThan(bytes(old) * 0.25)
    expect(props.navigationData.navigationItems).toHaveLength(2)
    for (const cat of props.navigationData.navigationItems) {
      expect(cat.previewTrimmed).toBe(true)
      expect(countCategorySites(cat)).toBe(1000)
      expect(cat.subCategories[0].items.length).toBeGreaterThanOrEqual(4)
      for (const sub of cat.subCategories.slice(1)) {
        expect(sub.items ?? []).toEqual([])
        expect(sub.totalCount).toBe(40)
      }
    }
    expect(props.categoryIndex).toHaveLength(3)
    expect(props.categoryIndex[2].totalCount).toBe(80)
    expect(props.directoryLinks).toHaveLength(3)
    expect(props.pluginItems).toEqual([{ id: 'p', name: '插件', slug: 'plug', kind: 'theme' }])
  })

  it('八组仍平铺，每组与 cardsPerGroup 对齐；显式 16 和 0 可恢复预载及全量', async () => {
    state.home[0] = category('small', 8, 20, site)
    const small = (await homeProps()).navigationData.navigationItems[0]
    expect(small.items).toHaveLength(4)
    expect(small.subCategories[7].items).toHaveLength(4)
    expect(small.subCategories[7].totalCount).toBe(20)
    vi.stubEnv('NAVHUB_HOME_CARDS_PER_GROUP', '6')
    vi.stubEnv('NAVHUB_HOME_INITIAL_SSR_CATEGORIES', '0')
    const wider = await homeProps()
    expect(wider.navigationData.navigationItems).toHaveLength(3)
    expect(wider.navigationData.navigationItems[0].items).toHaveLength(6)
    vi.stubEnv('NAVHUB_HOME_INITIAL_ITEMS_PER_GROUP', '16')
    expect((await homeProps()).navigationData.navigationItems[1].subCategories[12].items).toHaveLength(16)
    vi.stubEnv('NAVHUB_HOME_INITIAL_ITEMS_PER_GROUP', '0')
    expect((await homeProps()).navigationData.navigationItems).toEqual(state.home)
  })
})

describe('M2-2 视频首屏', () => {
  it('单卡只传一份标签，保留代理与原图，完整搜索池仍可匹配简介末尾', () => {
    const { slug: _, ...item } = video('card')
    const card = projectCardItem(item)
    console.info(`video card: ${bytes(item)} -> ${bytes(card)} B`)
    expect(bytes(card)).toBeLessThan(bytes(item) * 0.8)
    expect(card.tags).toEqual(item.tags)
    expect(card.videoConfig?.tags).toBeUndefined()
    expect(card.icon).toBe(item.icon)
    expect(card.mediaProxyIconUrl).toBe(item.mediaProxyIconUrl)
    expect([...card.description!].length).toBeLessThanOrEqual(180)
    const full = projectCardCategory({ id: 'c', title: '分类', items: [item] }).items![0]
    expect(full.description).toBe(item.description)
    expect(JSON.stringify(full).match(/"tags":/g)).toHaveLength(1)
  })

  it('只切前两类，后续组保留精确计数，ItemList 限首屏且不含 noindex', async () => {
    state.videos[0].items![0].videoConfig!.indexable = false
    const { props, schema } = await videoPage()
    const tree: NavigationItem[] = props.navigationData.navigationItems
    const legacyItems = (items: NavigationSubItem[] = []) => items.slice(0, 6).map(({ slug, videoConfig, ...item }) => {
      const { indexable, ...vc } = videoConfig!
      return { ...item, videoConfig: vc }
    })
    const old = applyVideoTotalCounts({ navigationItems: state.videos }).navigationItems.map(c => ({
      ...c, items: legacyItems(c.items), subCategories: c.subCategories!.map(({ parentId, ...s }) => ({ ...s, items: legacyItems(s.items) })),
    }))
    console.info(`video tree: ${bytes(old)} -> ${bytes(tree)} B`)
    expect(bytes(tree)).toBeLessThan(bytes(old) * 0.3)
    expect(tree).toHaveLength(8)
    tree.forEach((cat, i) => {
      expect(cat.totalCount).toBe(60)
      expect(cat.items).toHaveLength(i < 2 ? 6 : 0)
      expect(cat.subCategories).toHaveLength(4)
      for (const sub of cat.subCategories!) {
        expect(sub.totalCount).toBe(12)
        expect(sub.items).toHaveLength(i < 2 ? 6 : 0)
      }
    })
    expect(schema.numberOfItems).toBeGreaterThan(0)
    expect(schema.numberOfItems).toBeLessThanOrEqual(20)
    expect(JSON.stringify(schema)).not.toContain('v0-0')
  })

  it('默认不预取；点击第三类混合组及第四类纯直属小组，失败可重试且卡片实际出现', async () => {
    const { VideoContent } = await import('@/components/video-content')
    state.videos = [category('a', 0, 1, video), category('b', 0, 1, video), category('c', 1, 3, video), category('d', 0, 2, video)]
    const { props } = await videoPage()
    const request = vi.fn(async (url: string) => {
      const id = new URL(url, window.location.href).searchParams.get('categoryId')
      return Response.json({ navigationItems: [state.videos.find(c => c.id === id)] })
    }).mockRejectedValueOnce(new Error('offline'))
    vi.stubGlobal('fetch', request)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const container = document.createElement('div')
    const root = createRoot(container)
    const click = async (text: string) => {
      const button = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes(text))
      expect(button, text).toBeDefined()
      await act(async () => button!.click())
    }
    try {
      await act(async () => root.render(createElement(VideoContent, props)))
      expect(request).not.toHaveBeenCalled()
      expect(container.querySelector('#c h2')?.textContent).toContain('6')
      expect(container.querySelector('#d h2')?.textContent).toContain('2')
      await click('浏览此分类')
      expect(request.mock.calls[0]?.[0]).toBe('/api/videos?view=card&categoryId=c')
      await click('加载失败，重试')
      expect(container.querySelector('#c')?.textContent).toContain('视频 c-2')
      expect(container.querySelector('#cs0')?.textContent).toContain('视频 cs0-2')
      await click('分类d')
      expect(container.querySelector('#d')?.textContent).toContain('视频 d-1')
      expect(request).toHaveBeenCalledTimes(3)
    } finally {
      await act(async () => root.unmount())
    }
  })
})
