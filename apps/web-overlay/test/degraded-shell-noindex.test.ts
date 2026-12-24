import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'

/**
 * 降级壳 noindex 守卫（#844 战略轮次39）。
 *
 * site/[id] 已实测：中枢抖动时降级壳会被当作正常 ISR 快照落盘
 * （一轮审计 997 个详情页有 551 个是降级壳），带全站共用通用标题、
 * 正文靠客户端补，爬虫拿到的是可索引空页。解法是给坏快照盖章
 * noindex,follow：不收录、仍顺内链走，正常快照覆盖回来后标记消失。
 *
 * 六类详情页（collections/pub/pub-compare/marketplace/author/scenes）
 * 与 site 页同一 ISR 机制、同一三态 probe，降级分支此前漏盖章。
 * 这是「读源码才能发现」的静默回归：metadata 少一行 robots 运行时
 * 不报错，所以在这里逐页锁住。正常分支不得被误伤为 noindex——
 * scenes 的 generated 分支除外（用户生成清单本就不收录）。
 */
// 真执行降级分支（不只读源码）：probe 全 failed 时逐页调 generateMetadata
// 断言 robots。静态守卫锁不住运行时回归，且改动行零覆盖会让 patch 覆盖
// 门禁恒红——执行段同时解决两件事。
vi.mock('@/lib/server/hub', () => ({
  hubGet: async () => null,
  hubGetProbe: async () => ({ status: 'failed' }),
}))
vi.mock('@/lib/server/plugin-detail', () => ({
  loadPluginDetail: async () => ({ status: 'failed' }),
}))
vi.mock('@/lib/server/plugin-author', () => ({
  AUTHOR_KEY_RE: /^[\w-]+$/,
  loadPluginAuthor: async () => ({ status: 'failed' }),
}))
vi.mock('@/lib/server/scenes', () => ({
  loadScenes: async () => null,
  loadSceneDetail: async () => ({ status: 'failed' }),
}))
vi.mock('@/lib/seo/metadata', () => ({ pageShareMetadata: async () => ({}) }))
vi.mock('next/cache', () => ({ cacheLife: () => {}, cacheTag: () => {} }))
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NEXT_NOT_FOUND') },
}))

// mock 卫生（isolate:false 前提，mock-hygiene 守卫）：跨模块 vi.mock 须清理模块注册表
afterAll(() => {
  vi.resetModules()
})

const PAGES: Array<{ route: string; path: string; degradedTitle: string }> = [
  { route: '/collections/[slug]', path: '../src/app/collections/[slug]/page.tsx', degradedTitle: '合集详情' },
  { route: '/pub/[slug]', path: '../src/app/pub/[slug]/page.tsx', degradedTitle: '公开导航页' },
  { route: '/pub/compare/[slug]', path: '../src/app/pub/compare/[slug]/page.tsx', degradedTitle: '对照表分享' },
  { route: '/marketplace/[slug]', path: '../src/app/marketplace/[slug]/page.tsx', degradedTitle: '插件详情与安装' },
  { route: '/marketplace/author/[key]', path: '../src/app/marketplace/author/[key]/page.tsx', degradedTitle: '作者主页与插件作品' },
  { route: '/scenes/[id]', path: '../src/app/scenes/[id]/page.tsx', degradedTitle: '场景包详情' },
]

describe('降级壳 noindex,follow（六类详情页）', () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

  for (const { route, path, degradedTitle } of PAGES) {
    it(`${route} 降级分支带 noindex,follow`, () => {
      const page = read(path)
      // 标题两种等价形态：return 内字面量，或 const 抽取后简写（分享卡
      // 工厂同源重构后 scenes 走后者）——语义同一，守卫都认。
      const litAt = page.indexOf(`title: '${degradedTitle}'`)
      const constAt = page.indexOf(`const title = '${degradedTitle}'`)
      const titleAt = litAt > -1 ? litAt : constAt
      expect(titleAt, `${route} 应有降级通用标题`).toBeGreaterThan(-1)
      // 降级 return 块内（标题后 600 字符内）必须盖章；robots 对象形
      // 与字符串形 'noindex, follow' 都是 Next Metadata 合法等价形态
      // （site/[id] 先例即字符串形），两种都认、缺章仍红。
      const block = page.slice(titleAt, titleAt + 600)
      expect(block).toMatch(
        /robots:\s*(\{\s*index:\s*false,\s*follow:\s*true\s*\}|'noindex, follow')/,
      )
    })
  }

  it('site/[id] 先例仍在（守卫锚点）', () => {
    const page = read('../src/app/site/[id]/page.tsx')
    expect(page).toContain("robots: 'noindex, follow'")
  })
})

describe('降级壳 noindex,follow（真执行 generateMetadata）', () => {
  const cases: Array<{ route: string; load: () => Promise<{ generateMetadata: (a: never) => Promise<unknown> }>; arg: unknown; title: string }> = [
    { route: '/collections/[slug]', load: () => import('../src/app/collections/[slug]/page'), arg: { params: Promise.resolve({ slug: 'x' }) }, title: '合集详情' },
    { route: '/pub/[slug]', load: () => import('../src/app/pub/[slug]/page'), arg: { params: Promise.resolve({ slug: 'x' }) }, title: '公开导航页' },
    { route: '/pub/compare/[slug]', load: () => import('../src/app/pub/compare/[slug]/page'), arg: { params: Promise.resolve({ slug: 'x' }) }, title: '对照表分享' },
    { route: '/marketplace/[slug]', load: () => import('../src/app/marketplace/[slug]/page'), arg: { params: Promise.resolve({ slug: 'x' }) }, title: '插件详情与安装' },
    { route: '/marketplace/author/[key]', load: () => import('../src/app/marketplace/author/[key]/page'), arg: { params: Promise.resolve({ key: 'some-author' }) }, title: '作者主页与插件作品' },
    { route: '/scenes/[id]', load: () => import('../src/app/scenes/[id]/page'), arg: { params: Promise.resolve({ id: 'x' }) }, title: '场景包详情' },
  ]
  for (const { route, load, arg, title } of cases) {
    it(`${route} probe failed 时 metadata 带 noindex,follow`, async () => {
      const page = await load()
      const meta = (await page.generateMetadata(arg as never)) as {
        title?: unknown
        robots?: unknown
      }
      expect(meta.title).toBe(title)
      // robots 字符串形与对象形等价（见静态段注释），归一后断言
      const robots =
        meta.robots === 'noindex, follow' ? { index: false, follow: true } : meta.robots
      expect(robots).toEqual({ index: false, follow: true })
    })
  }
})

