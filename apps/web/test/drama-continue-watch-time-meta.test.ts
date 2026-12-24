// @vitest-environment jsdom
/**
 * B1 收尾：/drama「继续追」行 + 首页微胶囊的相对时间 meta。
 *
 * 口径（23:22 轮 W7 定稿，实施轮落实）：
 * - 时间只写真实改进度的时间：episode > 0 且 lastProgressAt 合法时写
 *   「上次进度 ×天前」（/drama）/「· ×天前」（首页微胶囊），复用
 *   formatRelativeTime，与 W3 G2 同口径；
 * - 还没开始看（episode = 0）的剧没有进度可写，不写时间；
 * - lastProgressAt 非法（NaN / 0 / 非数字）时整段省略，绝不渲染
 *   formatRelativeTime 的「—」；
 * - 时间只在页面刷新时重算，不承诺实时刷新。
 *
 * 仓库 vitest 是 node 环境、无 jsdom：用 react-dom/server 的 renderToString
 * 做服务端渲染断言（不挂载，effect 不跑，正好对应首屏输出）。next/link、
 * next/navigation 与 useWatchlist 等钩子用 vi.mock 隔离——本文件测两处
 * 时间 meta 的接线，不测 Link 与清单钩子本身。
 */
import { describe, expect, it, vi, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { DramaContent, progressTimeMeta } from '../src/components/drama-content'
import {
  dramaKeyFor,
  type WatchEntry,
} from '../src/lib/watchlist'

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

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
}))

// useWatchlist：可变的清单桩——每个用例先 setWatchlist 再渲染。
const watchlistState = vi.hoisted(() => ({
  ready: true,
  entries: [] as WatchEntry[],
  storageBlocked: null as string | null,
}))

vi.mock('@/hooks/useWatchlist', () => ({
  useWatchlist: () => ({
    ready: watchlistState.ready,
    entries: watchlistState.entries,
    storageBlocked: watchlistState.storageBlocked,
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

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.now()

function entry(over: Partial<WatchEntry> & { title: string }): WatchEntry {
  return {
    key: dramaKeyFor('nav-hongguo', over.title),
    platformSiteId: 'nav-hongguo',
    platformTitle: '红果短剧',
    playUrl: 'https://www.hongguo.com',
    episode: 3,
    priority: 'normal',
    cadence: { kind: 'daily' },
    remind: true,
    lastProgressAt: NOW - 3 * DAY_MS,
    createdAt: NOW - 10 * DAY_MS,
    updatedAt: NOW - 3 * DAY_MS,
    ...over,
  }
}

function setWatchlist(
  entries: WatchEntry[],
  opts?: { ready?: boolean; storageBlocked?: string | null },
): void {
  watchlistState.entries = entries
  watchlistState.ready = opts?.ready ?? true
  watchlistState.storageBlocked = opts?.storageBlocked ?? null
}

const SITES = [{ id: 'nav-hongguo', title: '红果短剧', href: 'https://www.hongguo.com' }]

// mounted 门控后追剧区只在挂载后渲染（水合对齐）：jsdom 真挂载并 flush effect。
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
function mountHtml(element: ReactElement): string {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => { root.render(element) })
  const html = container.innerHTML.replace(/<!-- -->/g, '')
  act(() => { root.unmount() })
  container.remove()
  return html
}

function renderDrama(): string {
  return mountHtml(createElement(DramaContent, { sites: SITES }))
}

// DS1204-C2b/C2d：首页「继续追」胶囊已并入 HomeCapsuleRow 的下拉菜单，
// Radix DropdownMenuContent 走 Portal，renderToString 拿不到菜单内容，
// 渲染半改为源码守卫（时间格式化语义本体由 /drama 渲染半覆盖）。
const HERE = dirname(fileURLToPath(import.meta.url))
const capsuleSrc = readFileSync(join(HERE, '..', 'src', 'components', 'home-capsule-row.tsx'), 'utf8')

describe('/drama「继续追」行：相对时间 meta', () => {
  // 追剧区渲染已加 mounted 闸（懒加载子树首帧与 SSR 对齐防水合失败），
  // renderToString 拿不到挂载后内容；时间 meta 语义改测导出的纯函数，
  // 另加一条 SSR 首帧不渲染追剧区的守卫。
  it('看到第 3 集、3 天前改进度：写「上次进度 3天前」', () => {
    expect(progressTimeMeta(entry({ title: '追更剧' }), new Date(NOW))).toBe('上次进度 3天前')
  })

  it('5 分钟前改进度：写「上次进度 5分钟前」，不写成天数', () => {
    const meta = progressTimeMeta(entry({ title: '刚看过剧', lastProgressAt: NOW - 5 * 60_000 }), new Date(NOW))
    expect(meta).toBe('上次进度 5分钟前')
  })

  it('还没开始看（episode = 0）：不写时间——没有进度可写', () => {
    expect(progressTimeMeta(entry({ title: '未开看剧', episode: 0 }), new Date(NOW))).toBeNull()
  })

  it('lastProgressAt 非法（NaN）：整段省略，绝不渲染「—」', () => {
    expect(progressTimeMeta(entry({ title: '脏数据剧', lastProgressAt: NaN }), new Date(NOW))).toBeNull()
  })

  it('lastProgressAt = 0：整段省略，不写时间', () => {
    expect(progressTimeMeta(entry({ title: '零时间剧', lastProgressAt: 0 }), new Date(NOW))).toBeNull()
  })

  it('SSR 首帧不渲染追剧区（mounted 闸与服务端对齐，防水合失败）', () => {
    setWatchlist([entry({ title: '追更剧' })])
    const ssr = renderToString(createElement(DramaContent, { sites: SITES }))
    expect(ssr).not.toContain('上次进度')
    expect(ssr).toContain('我的追剧')
    // mounted 后追剧区才出现，继续追行带真实相对时间 meta
    expect(renderDrama()).toContain('上次进度 3天前')
  })
})

describe('首页胶囊「继续追」：相对时间 meta（源码守卫）', () => {
  it('时间 meta 只在 episode > 0 且 lastProgressAt 合法时计算', () => {
    expect(capsuleSrc).toContain('latestWatch.episode > 0')
    expect(capsuleSrc).toContain('Number.isFinite(latestWatch.lastProgressAt)')
    expect(capsuleSrc).toContain('latestWatch.lastProgressAt > 0')
    expect(capsuleSrc).toContain('formatRelativeTime(latestWatch.lastProgressAt)')
  })

  it('下拉项写「继续追《剧名》 · 相对时间」，无进度时不写后缀', () => {
    expect(capsuleSrc).toContain('`继续追《${latestWatch.title}》`')
    expect(capsuleSrc).toContain("latestWatchProgress ? ` · ${latestWatchProgress}` : ''")
  })

  it('空清单退回「今日短剧热榜」', () => {
    expect(capsuleSrc).toContain("'今日短剧热榜'")
  })
})
