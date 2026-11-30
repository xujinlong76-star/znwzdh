/**
 * 搜索下拉「最近搜索 + 大家都在搜」（#4）。
 *
 * 锁：
 * 1. 热搜词源 = GET /api/search/hotwords（站内真查询词，前 8 条），经同源
 *    代理 /api/hub/search/hotwords 客户端取数；/hot 是站点榜不是热搜词，
 *    不用 /api/rank/trending；池子按实际返回动态算，不 hardcode 条数；
 * 2. 每页 4 条、两页循环，池 ≤4 条时藏换批按钮；换批纯本地轮换、零请求；
 * 3. 文案用「大家都在搜」「换一批」（「热门搜索」「换一换」站内零命中）；
 * 4. 两区去重与 /search 空态同口径（最近优先，热词区让位，大小写/空白归一）；
 * 5. 取数失败/空池时热词组整组隐藏，不提示、不占位。
 *
 * 测法（node 环境无 jsdom，见 search-panel.test.ts 同款范式）：
 * ① 纯函数单测；② 轻量取数用 fetch 替身；③ 面板接线用源码守卫。
 * 真交互（聚焦出下拉、↑↓ 走到热词行、点词回填、点换一批翻页、Esc 收起）
 * 测不了，留给 e2e/search.spec.ts + 人工验收，文件头如实记缺口。
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  HOTWORD_PAGE_SIZE,
  RECENT_DROPDOWN_LIMIT,
  buildSearchDropdownSections,
  hotwordPageCount,
  hotwordRotateAnnouncement,
  rotateHotwords,
} from '../src/lib/search-dropdown'
import { fetchHotwords } from '../src/lib/hotwords-fetch'
import { excludeHotwords } from '../src/components/search/recent-search-chips'

// mock 卫生兜底：本文件有跨模块 vi.stubGlobal，isolate:false 下同 worker 的
// 后续文件会看到留下的替身，这里统一清掉（drama-due-badge.test.ts 同款）。
afterAll(() => {
  vi.resetModules()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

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

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

const PALETTE = 'src/components/search-palette.tsx'
const FETCHER = 'src/lib/hotwords-fetch.ts'
const DROPDOWN = 'src/lib/search-dropdown.ts'

const POOL8 = ['考研', '短剧', 'AI 办公', '小说', '壁纸', '音乐', '电影', '天气']

describe('rotateHotwords：热搜轮换取数', () => {
  it('第 0 页取前 4 条（每页 4 条）', () => {
    expect(rotateHotwords(POOL8, 0)).toEqual(['考研', '短剧', 'AI 办公', '小说'])
    expect(rotateHotwords(POOL8, 0, 4)).toEqual(['考研', '短剧', 'AI 办公', '小说'])
  })

  it('第 1 页取后 4 条', () => {
    expect(rotateHotwords(POOL8, 1)).toEqual(['壁纸', '音乐', '电影', '天气'])
  })

  it('第 2 页循环回第 0 页（取模，不抛错）', () => {
    expect(rotateHotwords(POOL8, 2)).toEqual(['考研', '短剧', 'AI 办公', '小说'])
    expect(rotateHotwords(POOL8, 3)).toEqual(['壁纸', '音乐', '电影', '天气'])
  })

  it('池不足一页返回全部、不补空、不重复', () => {
    expect(rotateHotwords(['考研', '短剧', '小说'], 0)).toEqual(['考研', '短剧', '小说'])
    expect(rotateHotwords(['考研', '短剧', '小说'], 1)).toEqual(['考研', '短剧', '小说'])
  })

  it('空池返回 []', () => {
    expect(rotateHotwords([], 0)).toEqual([])
    expect(rotateHotwords(['  ', ''], 0)).toEqual([])
  })

  it('页码为负/NaN 按 0 页计，不崩', () => {
    expect(rotateHotwords(POOL8, -1)).toEqual(['考研', '短剧', 'AI 办公', '小说'])
    expect(rotateHotwords(POOL8, Number.NaN)).toEqual(['考研', '短剧', 'AI 办公', '小说'])
  })

  it('pageSize <= 0 返回 []（锁死，不返回全量）', () => {
    expect(rotateHotwords(POOL8, 0, 0)).toEqual([])
    expect(rotateHotwords(POOL8, 0, -2)).toEqual([])
  })

  it('不改传入数组（快照比对）', () => {
    const input = [...POOL8]
    const before = JSON.stringify(input)
    rotateHotwords(input, 1)
    expect(JSON.stringify(input)).toBe(before)
    expect(HOTWORD_PAGE_SIZE).toBe(4)
    expect(RECENT_DROPDOWN_LIMIT).toBe(8)
  })
})

describe('buildSearchDropdownSections：两区合并与去重', () => {
  it('最近与热词重叠的词只在最近区出现（大小写/空白归一）', () => {
    const out = buildSearchDropdownSections({
      recent: ['考研', '短剧'],
      hotwords: ['考研', 'AI 办公', '小说', '壁纸', '音乐'],
      hotPage: 0,
    })
    expect(out.recent).toEqual(['考研', '短剧'])
    expect(out.hot).toEqual(['AI 办公', '小说', '壁纸', '音乐'])
  })

  it('最近为空时热词区照常展示', () => {
    const out = buildSearchDropdownSections({ recent: [], hotwords: POOL8, hotPage: 1 })
    expect(out).toEqual({ recent: [], hot: ['壁纸', '音乐', '电影', '天气'], hotTotal: 8 })
  })

  it('热词为空/拉取失败时最近区照常展示（不白屏）', () => {
    const out = buildSearchDropdownSections({ recent: ['考研'], hotwords: [], hotPage: 0 })
    expect(out).toEqual({ recent: ['考研'], hot: [], hotTotal: 0 })
  })

  it('两区皆空时两区皆空（调用方整组隐藏）', () => {
    expect(buildSearchDropdownSections({ recent: [], hotwords: [], hotPage: 0 })).toEqual({
      recent: [],
      hot: [],
      hotTotal: 0,
    })
  })

  it('最近超过上限只取前 8 条', () => {
    const recent = ['词1', '词2', '词3', '词4', '词5', '词6', '词7', '词8', '词9']
    const out = buildSearchDropdownSections({ recent, hotwords: POOL8, hotPage: 0 })
    expect(out.recent).toHaveLength(8)
    expect(out.recent).not.toContain('词9')
  })

  it('热词区翻页不影响最近区顺序', () => {
    const input = { recent: ['短剧', '考研'], hotwords: POOL8, hotPage: 0 }
    const p0 = buildSearchDropdownSections(input)
    const p1 = buildSearchDropdownSections({ ...input, hotPage: 1 })
    expect(p0.recent).toEqual(['短剧', '考研'])
    expect(p1.recent).toEqual(['短剧', '考研'])
    expect(p0.hot).not.toEqual(p1.hot)
  })

  it('被排重的热词不占换批名额（排重后再轮换）', () => {
    const out = buildSearchDropdownSections({
      recent: ['考研'],
      hotwords: POOL8,
      hotPage: 0,
    })
    // 池去掉「考研」后剩 7 条，第 0 页应为短剧/AI 办公/小说/壁纸（不是只剩 3 条）
    expect(out.hot).toEqual(['短剧', 'AI 办公', '小说', '壁纸'])
  })

  it('去重口径与 /search 空态 excludeHotwords 等价（同一样本同结果）', () => {
    const recent = ['考研', '短剧', 'AI 办公']
    const hot = ['考研', 'ai 办公', '小说']
    expect(excludeHotwords(recent, hot)).toEqual(['短剧'])
    const out = buildSearchDropdownSections({ recent, hotwords: hot, hotPage: 0 })
    expect(out.hot).toEqual(['小说'])
  })
})

describe('fetchHotwords：客户端取数（仿 recent-search-fetch.ts 模式）', () => {
  function stubFetch(ok: boolean, body: unknown) {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init })
        return { ok, json: async () => body } as Response
      }),
    )
    return calls
  }

  it('成功时走同源代理 /api/hub/search/hotwords，去空去重、上限 8 条', async () => {
    const calls = stubFetch(true, {
      hotwords: ['考研', '  ', '短剧', '考研', 'AI 办公', '小说', '壁纸', '音乐', '电影', '天气', '多一条'],
    })
    const words = await fetchHotwords()
    expect(words).toEqual(['考研', '短剧', 'AI 办公', '小说', '壁纸', '音乐', '电影', '天气'])
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('/api/hub/search/hotwords')
    expect((calls[0].init?.headers as Record<string, string>)['Accept']).toBe('application/json')
  })

  it('非 2xx 时返回 []，不抛错', async () => {
    stubFetch(false, { error: 'x' })
    await expect(fetchHotwords()).resolves.toEqual([])
  })

  it('抛错时返回 []，不抛错', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('boom')
    }))
    await expect(fetchHotwords()).resolves.toEqual([])
  })

  it('形状不对时返回 []，不抛错', async () => {
    stubFetch(true, { hotwords: 'not-an-array' })
    await expect(fetchHotwords()).resolves.toEqual([])
    stubFetch(true, {})
    await expect(fetchHotwords()).resolves.toEqual([])
  })
})

describe('hotwordPageCount / hotwordRotateAnnouncement', () => {
  it('总页数按实际池子动态算（8 条 2 页、9 条 3 页、3 条 1 页、空池 0 页）；单页时换批播报为空串', () => {
    expect(hotwordPageCount(8)).toBe(2)
    expect(hotwordPageCount(9)).toBe(3)
    expect(hotwordPageCount(3)).toBe(1)
    expect(hotwordPageCount(0)).toBe(0)
    expect(hotwordPageCount(8, 0)).toBe(0)
    expect(hotwordRotateAnnouncement(0, 1)).toBe('')
    expect(hotwordRotateAnnouncement(0, 0)).toBe('')
  })

  it('多页时播报批号（第 2 批，共 2 批），不报全部词', () => {
    const text = hotwordRotateAnnouncement(1, 2)
    expect(text).toBe('已换一批，大家都在搜第 2 批，共 2 批')
    expect(text).not.toContain('考研')
  })

  it('播报页码取模循环（第 2 页回到第 1 批）', () => {
    expect(hotwordRotateAnnouncement(2, 2)).toBe('已换一批，大家都在搜第 1 批，共 2 批')
  })
})

describe('SearchPalette 接线守卫：下拉两区挂在空面板', () => {
  it('面板 import 纯函数模块与轻量取数（不 import /hot 榜单取数）', () => {
    const src = overlaySource(PALETTE)
    expect(src).toContain('search-dropdown')
    expect(src).toContain('buildSearchDropdownSections')
    expect(src).toContain('fetchHotwords')
    expect(src).not.toContain("from '@/lib/hotlist")
  })

  it('热词组标题是「大家都在搜」、按钮是「换一批」，排在「最近搜索」之后', () => {
    const src = overlaySource(PALETTE)
    expect(src).toContain('大家都在搜')
    expect(src).toContain('换一批')
    expect(src).toContain('aria-label="大家都在搜"')
    // 「热门搜索」只允许留在既有零结果兜底区，新分组标题不用它
    const hotGroupAt = src.indexOf('aria-label="大家都在搜"')
    expect(hotGroupAt).toBeGreaterThan(-1)
    expect(src.slice(hotGroupAt, hotGroupAt + 800)).not.toContain('热门搜索')
    expect(src).not.toContain('换一换')
    const recentAt = src.indexOf('最近搜索')
    const hotAt = src.indexOf('大家都在搜')
    const nextAt = src.indexOf('下一代认知推测')
    expect(recentAt).toBeGreaterThan(-1)
    expect(hotAt).toBeGreaterThan(recentAt)
    expect(nextAt).toBeGreaterThan(hotAt)
  })

  it('取数走 /api/hub/search/hotwords，不直取 /api/search/hotwords，不用 /api/rank/trending', () => {
    const fetchSrc = overlaySource(FETCHER)
    expect(fetchSrc).toContain("'/api/hub/search/hotwords'")
    const paletteSrc = overlaySource(PALETTE)
    expect(paletteSrc).not.toContain("fetch('/api/search/hotwords'")
    expect(paletteSrc).not.toContain('/api/rank/trending')
    expect(paletteSrc).not.toContain('fetchHotlist')
  })

  it('热词行进键盘导航表（data-nav-index + role="option"），触摸目标 ≥44px', () => {
    const src = overlaySource(PALETTE)
    expect(src).toContain('data-nav-item="hot"')
    expect(src).toContain('data-nav-item="recent"')
    // 热词行用 min-h-11（44px）按钮；组头换一批同样 min-h-11
    const hotAt = src.indexOf('data-nav-item="hot"')
    expect(hotAt).toBeGreaterThan(-1)
    expect(src.slice(hotAt - 600, hotAt)).toContain('min-h-11')
  })

  it('换一批只改本地页码 state、不发新请求（轮换是纯本地计算）', () => {
    const src = overlaySource(PALETTE)
    const at = src.indexOf('handleRotateHotwords')
    expect(at).toBeGreaterThan(-1)
    const body = src.slice(at, at + 600)
    expect(body).toContain('setHotPage')
    expect(body).not.toContain('fetch(')
    expect(body).not.toContain('fetchHotwords(')
  })

  it('换批后 live region 播报；热词当次会话只取一次（ref 守卫）', () => {
    const src = overlaySource(PALETTE)
    expect(src).toContain('hotAnnouncement')
    expect(src).toContain('hotwordsFetchedRef')
    // 取数失败/空池时整组隐藏：渲染门控用当页热词长度
    expect(src).toContain('dropdownSections.hot.length > 0')
  })
})
