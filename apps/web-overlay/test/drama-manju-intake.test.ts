/**
 * 2026-12-02 01:22 进化轮：短剧/漫剧 intake 锁定测试。
 *
 * 锁定 navigation.json 实测（与 data-management 的基线锁互补）：
 * 漫剧 2 站、平台 12 站、短剧总数 26、4 新站 href/tags；同时锁定
 * 短剧横幅的 manjuCount 接线（drama-category-banner 文案含「漫剧 X 个」）。
 *
 * 口径（W4 纠正后）：/drama 页 22→26 站；「观看入口」（免费+平台+漫剧，
 * 不含创作者分发后台）18→22 站。本文件不许出现「/drama 22 站」的断言。
 *
 * 横幅渲染用 react-dom/server 的 renderToString（仓库 vitest 是 node 环境、
 * 无 jsdom，照抄 drama-due-badge.test.ts 的做法）；next/link 与
 * useWatchlist 用 vi.mock 隔离，effect 不跑，正好对应首屏输出。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { DramaCategoryBanner } from '../src/components/drama-category-banner'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayJson(rel: string): unknown {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return JSON.parse(readFileSync(hit, 'utf8')) as unknown
}

interface NavSite {
  id: string
  hubId: string
  title: string
  href: string
  description: string
  icon: string
  enabled: boolean
  tags: string[]
}

interface NavSub {
  id: string
  title: string
  parentId: string
  enabled: boolean
  items: NavSite[]
}

interface NavTop {
  id: string
  subCategories?: NavSub[]
  items?: NavSite[]
}

function shortDramaSubs(): NavSub[] {
  const nav = overlayJson('src/navsphere/content/navigation.json') as { navigationItems: NavTop[] }
  const drama = nav.navigationItems.find((c) => c.id === 'reg-short-drama')
  if (!drama) throw new Error('navigation.json 缺少 reg-short-drama')
  return drama.subCategories ?? []
}

describe('短剧/漫剧 intake：navigation.json 实测', () => {
  it('全库 397 站、58 二级；短剧 26 站（免费 8 / 平台 12 / 分发 4 / 漫剧 2）', () => {
    const nav = overlayJson('src/navsphere/content/navigation.json') as { navigationItems: NavTop[] }
    const total =
      nav.navigationItems.reduce((n, c) => n + (c.items?.length ?? 0), 0) +
      nav.navigationItems.reduce(
        (n, c) => n + (c.subCategories ?? []).reduce((m, s) => m + (s.items?.length ?? 0), 0),
        0,
      )
    const subs = nav.navigationItems.reduce((n, c) => n + (c.subCategories?.length ?? 0), 0)
    expect(total).toBe(397)
    expect(subs).toBe(58)
    const got: Record<string, number> = {}
    for (const s of shortDramaSubs()) got[s.id] = s.items.length
    expect(got).toEqual({
      'reg-short-drama-free': 8,
      'reg-short-drama-platform': 12,
      'reg-short-drama-distribute': 4,
      'reg-short-drama-manju': 2,
    })
  })

  it('漫剧子分类 2 站：红果漫剧、河马剧场；简介含「漫剧」，标签含「漫剧」', () => {
    const manju = shortDramaSubs().find((s) => s.id === 'reg-short-drama-manju')
    expect(manju).toBeDefined()
    expect(manju!.title).toBe('漫剧')
    expect(manju!.parentId).toBe('reg-short-drama')
    expect(manju!.items.map((i) => i.title)).toEqual(['红果漫剧', '河马剧场'])
    for (const site of manju!.items) {
      expect(site.description).toContain('漫剧')
      expect(site.tags).toContain('漫剧')
      expect(site.tags).toContain('免费')
      expect(site.enabled).toBe(true)
      expect(site.hubId).toBe(site.id)
    }
  })

  it('4 新站 href/tags 与描述红线', () => {
    const byTitle = new Map<string, NavSite>()
    for (const s of shortDramaSubs()) for (const i of s.items) byTitle.set(i.title, i)
    const hongguo = byTitle.get('红果漫剧')!
    expect(hongguo.href).toBe(
      'https://apps.apple.com/cn/app/%E7%BA%A2%E6%9E%9C%E6%BC%AB%E5%89%A7-%E7%83%AD%E9%97%A8%E7%B2%BE%E5%BD%A9%E6%BC%AB%E5%89%A7/id6745890963',
    )
    expect(hongguo.tags).toEqual(['免费', '漫剧', '热门'])
    expect(hongguo.description).toContain('免费')
    expect(hongguo.description).not.toContain('全免费')
    expect(hongguo.description).not.toContain('无广告')
    const hema = byTitle.get('河马剧场')!
    expect(hema.href).toBe('https://www.kuaikaw.cn/')
    expect(hema.tags).toEqual(['免费', '漫剧'])
    expect(hema.description).toContain('广告解锁')
    const fanhua = byTitle.get('繁花剧场')!
    expect(fanhua.href).toContain('apps.apple.com/cn/app/')
    expect(fanhua.href).toContain('/id6502927070')
    expect(fanhua.tags).toEqual(['免费'])
    expect(fanhua.tags).not.toContain('漫剧')
    const xifan = byTitle.get('喜番短剧')!
    expect(xifan.href).toContain('/id6744434275')
    expect(xifan.tags).toEqual(['免费'])
    expect(xifan.description).not.toContain('提现')
    expect(xifan.description).not.toContain('赚钱')
    // 4 站一律：不写榜单名次、不称官网、图标先空（真实品牌图标另轮补）
    for (const site of [hongguo, hema, fanhua, xifan]) {
      expect(site.description).not.toMatch(/#\d+|榜单第|排名第/)
      expect(site.description).not.toContain('官网')
      expect(site.icon).toBe('')
    }
  })

  it('平台短剧 12 站：繁花剧场、喜番短剧在列', () => {
    const platform = shortDramaSubs().find((s) => s.id === 'reg-short-drama-platform')
    expect(platform!.items.map((i) => i.title)).toContain('繁花剧场')
    expect(platform!.items.map((i) => i.title)).toContain('喜番短剧')
    expect(platform!.items.length).toBe(12)
  })
})

// next/link 在 node 测试环境没有 Next 运行时：替成直通 <a>，只保留 href/文案。
vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      React.createElement(
        'a',
        { href: typeof href === 'string' ? href : '#', ...props },
        children,
      ),
  }
})

// useWatchlist：空清单桩——本文件只测横幅计数文案，不测追剧清单。
vi.mock('@/hooks/useWatchlist', () => ({
  useWatchlist: () => ({
    ready: true,
    entries: [],
    storageBlocked: null,
    isWatching: () => false,
    findByPlatformAndTitle: () => undefined,
    add: () => null,
    setEpisode: () => false,
    update: () => false,
    dismissToday: () => false,
    remove: () => undefined,
    replaceAll: () => false,
    resetLocal: () => ({ backedUp: true }),
  }),
}))

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock，这里统一清掉。
afterAll(() => {
  vi.resetModules()
})

describe('短剧横幅 manjuCount 接线', () => {
  // renderToString 会在 JSX 文本与表达式之间插 `<!-- -->` 注释分隔符
  // （如「已收录 <!-- -->26<!-- --> 个短剧入口」），断言前先剥掉再比文本。
  const text = (html: string) => html.replace(/<!-- -->/g, '')

  it('manjuCount=2 时文案含「漫剧 2 个」，筛选文案补「漫剧」', () => {
    const html = text(
      renderToString(
        createElement(DramaCategoryBanner, { totalSites: 26, freeCount: 8, platformCount: 12, manjuCount: 2 }),
      ),
    )
    expect(html).toContain('已收录 26 个短剧入口')
    expect(html).toContain('漫剧 2 个')
    expect(html).toContain('畅看短剧 / 平台短剧 / 漫剧')
  })

  it('缺省 manjuCount 时不显示漫剧计数段（老调用方不受影响）', () => {
    const html = text(
      renderToString(
        createElement(DramaCategoryBanner, { totalSites: 22, freeCount: 8, platformCount: 10 }),
      ),
    )
    expect(html).toContain('已收录 22 个短剧入口')
    // 「漫剧制作」场景入口与筛选文案里的「漫剧」本就存在，只断言计数段没有漫剧
    expect(html).not.toContain('· 漫剧')
    expect(html).not.toContain('漫剧 0 个')
  })
})
