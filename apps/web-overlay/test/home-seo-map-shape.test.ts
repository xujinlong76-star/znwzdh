// 首页 SEO 合成的 Map 形状回归测试（W307 · P0 热修）。
//
// 事故：page.tsx 的 totalCollected 曾写成 rawCounts.reduce(...)，而
// loadActiveCategoryCounts 返回的是 Map<string, number>（lib/server/categories.ts:84），
// Map 没有 reduce → 首页 500，全站 e2e webServer 起不来。
//
// 为什么当时没测出来（W292 运行时捕获）：那次用了「行数组」形状的桩，
// 与真实返回类型不符，所以 Map 崩溃被桩掩盖。
// 本测试的**唯一价值**就是钉真实输入形状——桩必须是 Map，且必须走短 description 分支。
//
// 崩溃是条件触发的（总管 W301 实测补充）：只有 siteData.basic.description
// 长度 < 60 时才进 getHomeSeo 的合成块，:284 那行才被执行。
// 所以这里 site.json 必须给**短 description**，否则测不到崩溃路径。
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

afterAll(() => {
  vi.resetModules()
})

// —— 真实形状的入口桩 ——
const state = vi.hoisted(() => ({
  /** 首页 site.json 的 description；<60 字才进合成分支 */
  description: '短描述',
  featured: null as unknown,
  featuredCalls: 0,
  /** 分类计数：**Map**，与 categories.ts:84 的真实返回类型一致 */
  counts: new Map<string, number>(),
  /** 分类树：一个根类 + 一个子类 */
  categories: [
    { id: 'c-root', title: '根类', parentId: null, enabled: true },
    { id: 'c-sub', title: '子类', parentId: 'c-root', enabled: true },
  ] as unknown[],
}))

// getData()（page.tsx:67-80）实际是：
//   Promise.all([loadNavigationCatalog(), getFileContent(SITE_PATH)])
//   → getProcessedData(navigationLoad.data, siteRaw)
// 所以要同时桩这三层，且 navigationLoad 必须有 .data / .degraded，
// 否则 page.tsx:79 读 navigationLoad.data 会 null 崩（第一版就踩了这个）。
vi.mock('@/lib/data-loader', () => ({
  getProcessedData: () => ({
    siteData: {
      // generateMetadata 还读 keywords / appearance.favicon（page.tsx:325-327），补齐形状
      basic: {
        title: '58q8',
        description: state.description,
        keywords: '导航',
      },
      appearance: { favicon: '/favicon.ico' },
    },
    navigationData: { navigationItems: [{ id: 'root', title: 'Root', items: [{ id: 'n1', title: 'A', enabled: true }] }], replacementHistory: [{ internal: 'history-marker'.repeat(10_000) }] },
  }),
}))

vi.mock('@/lib/server/categories', () => ({
  loadCategories: async () => state.categories,
  // 关键：返回 Map，不是数组
  loadActiveCategoryCounts: async () => state.counts,
  categoryDisplayName: (c: { title: string }) => c.title,
}))

// 其余与 SEO 无关的重依赖一律桩掉，避免本测试变成集成测试。
vi.mock('next/cache', () => ({
  // Cache Components 的 cacheLife/cacheTag 只在 Next 运行时可用；vitest 直调
  // generateMetadata/服务端函数时无该运行时，桩为无操作（缓存分档不属本测试口径）
  cacheLife: () => {},
  cacheTag: () => {},
  revalidateTag: () => {},
  revalidatePath: () => {},
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}))
vi.mock('@/lib/server/hub', () => ({ hubGet: async () => { state.featuredCalls++; return state.featured } }))
vi.mock('@/lib/github', () => ({
  getFileContent: async () => JSON.stringify({ basic: { title: '58q8', description: '短描述' } }),
  // page.tsx 的 loadHomeData 走新鲜读（fresh）；桩同口径返回同一站点配置
  getFileContentFresh: async () => JSON.stringify({ basic: { title: '58q8', description: '短描述' } }),
  getFileContentFreshWithStatus: async () => ({
    data: JSON.stringify({ basic: { title: '58q8', description: '短描述' } }),
    degraded: false,
  }),
}))
vi.mock('@/lib/navigation-catalog-read', () => ({
  loadNavigationCatalog: async () => ({ data: { navigationItems: [] }, degraded: null }),
  // 真实实现对非 shard / 已降级的 load 原样返回；桩同口径透传，不伪造修复行为
  repairCatalogWithDoc: async (load: unknown) => load,
}))
vi.mock('@/lib/server/cinema-media', () => ({ getFirstDramaPoster: async () => null }))
vi.mock('@/lib/seo/origin', () => ({ configuredSiteOrigin: () => 'https://example.com' }))
vi.mock('@/lib/seo/json-ld', () => ({ webSiteLd: () => ({}), organizationLd: () => ({}) }))
vi.mock('@/lib/seo/metadata', async () => {
  const actual = await vi.importActual<typeof import('@/lib/seo/metadata')>('@/lib/seo/metadata')
  return { ...actual, pageShareMetadata: async () => ({}) }
})
vi.mock('@/components/json-ld', () => ({ JsonLd: () => null }))
vi.mock('@/components/navigation-content', () => ({ NavigationContent: () => null }))
vi.mock('@/components/route-skeleton', () => ({ RouteSkeleton: () => null }))
vi.mock('@/components/home-plugin-spotlight', () => ({ HomePluginSpotlight: () => null }))
vi.mock('@/components/home-drama-cinema', () => ({}))

async function runGenerateMetadata() {
  const mod = await import('../src/app/page')
  return mod.generateMetadata()
}

beforeEach(() => {
  state.description = '短描述'
  state.featured = null
  state.featuredCalls = 0
  state.counts = new Map<string, number>([
    ['c-root', 120],
    ['c-sub', 30],
  ])
})

describe('首页 SEO 合成：Map 形状不崩且求和正确（W307 P0）', () => {
  it('短 description 触发合成分支，Map 输入不抛异常', async () => {
    // 修前：这里会抛 TypeError: rawCounts.reduce is not a function
    await expect(runGenerateMetadata()).resolves.toBeTruthy()
  })

  it('totalCollected 等于 Map 值之和（口径：逐类活跃求和）', async () => {
    const expected = [...state.counts.values()].reduce((a, b) => a + b, 0) // 120 + 30 = 150
    const meta = await runGenerateMetadata()
    const desc = String(meta.description ?? '')
    // 数字必须出现在合成文案里，且等于 Map 求和
    expect(desc).toContain(String(expected))
  })

  it('机制断言：换 Map 里的数字，输出必须跟着变', async () => {
    state.counts = new Map<string, number>([
      ['c-root', 7],
      ['c-sub', 5],
    ])
    const meta = await runGenerateMetadata()
    expect(String(meta.description ?? '')).toContain('12') // 7 + 5
  })

  it('description 够长时跳过合成分支（不读 counts，也不崩）', async () => {
    state.description = '这是一段足够长的后台自述文案，超过六十个字符就会被视为已经认真写过，因此不该再走真实计数合成分支，避免覆盖运营文案。'
    // 即便 counts 是空的 Map 也应为正常返回
    state.counts = new Map<string, number>()
    const meta = await runGenerateMetadata()
    expect(String(meta.description ?? '')).toContain('足够长')
  })
})

describe('首页性能回归：真实页面 props 与独立读取', () => {
  // 2026-12-24 流式切分后 HomePage 是同步壳：数据区在页内 Suspense 的
  // HomeDataSection 里。直调测试须先取壳、再调用数据区元素（等价于
  // React 渲染 Suspense 子树），断言意图不变：精选读取与 params 并行
  // 启动、props 只带六条摘要。断言按新行为改写，不删除。
  async function renderDataSection(params?: Promise<{ mode?: string }>) {
    const { default: HomePage } = await import('../src/app/page')
    const shell = HomePage({ params }) as { props: { children: Array<{ props: { children: { type: (p: unknown) => Promise<{ props: Record<string, unknown> }>; props: unknown } } }> } }
    const dataEl = shell.props.children[0].props.children
    return dataEl.type(dataEl.props)
  }

  it('路由参数未完成时就启动精选读取；只序列化六条卡片摘要，不带运维历史', async () => {
    state.featured = { items: Array.from({ length: 7 }, (_, i) => ({
      id: `p-${i}`, slug: `slug-${i}`, name: `插件 ${i}`, kind: 'site-pack',
      manifest: { payload: { sites: 'manifest-marker'.repeat(10_000) } },
    })) }
    let release!: (value: { mode?: string }) => void
    const params = new Promise<{ mode?: string }>((resolve) => { release = resolve })
    const pending = renderDataSection(params)
    // 等数据区真正启动（import + 同步壳 + 调用 HomeDataSection）再读计数：
    // 精选读取应在 params 释放前就已发出（Promise.all 并行）。
    await vi.waitFor(() => expect(state.featuredCalls).toBe(1))
    const callsBeforeParams = state.featuredCalls
    release({})
    const page = await pending
    expect(callsBeforeParams).toBe(1)
    const props = page.props as { pluginItems: unknown; navigationData: { navigationItems: Array<{ items: Array<{ id: string }> }> } }
    expect(props.pluginItems).toEqual(Array.from({ length: 6 }, (_, i) => ({
      id: `p-${i}`, slug: `slug-${i}`, name: `插件 ${i}`, kind: 'site-pack',
    })))
    expect(props.navigationData.navigationItems[0].items[0].id).toBe('n1')
    const serialized = JSON.stringify(props)
    expect(serialized).not.toContain('manifest-marker')
    expect(serialized).not.toContain('history-marker')
    expect(Buffer.byteLength(serialized)).toBeLessThan(4096)
  })

  it('数组中的脏记录不阻断首页，保留有效摘要', async () => {
    state.featured = { items: [null, {}, { id: 'ok', slug: 'slug', name: '正常', kind: 'theme' }] }
    const page = await renderDataSection()
    expect(page.props.pluginItems).toEqual([{ id: 'ok', slug: 'slug', name: '正常', kind: 'theme' }])
  })

  it('非数组精选响应仍降级为 null', async () => {
    state.featured = { items: {} }
    const page = await renderDataSection()
    expect(page.props.pluginItems).toBeNull()
  })
})
