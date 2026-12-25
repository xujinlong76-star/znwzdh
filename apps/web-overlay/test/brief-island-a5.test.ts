/**
 * A5 今日简报活信息岛守卫测试（TDD 先红后绿）。
 *
 * 覆盖核心契约：
 *  1. 源挂 / HTTP 503 降级旧缓存并带真实缓存时间，绝不覆盖好缓存，热榜超 48h 旧缓存熔断不复活；
 *  2. 无真实源 / 空集 / 无变化 / 过期源一律不显示（不做假岛、不编热度、不编时间戳、不编收藏变化）；
 *  3. 关闭后零请求、按域开关关闭零该域请求、本地个性化一键关后零本地存储读取与零存活探测请求；
 *  4. 收藏存活探测只读本地非自定义收藏且封顶并发数，需 ≥2 条巡检记录且状态变化才报变化；
 *  5. 场景包今日入口按上海日期确定性轮换，只显真实 siteCount/updatedAt，不碰 scene-packs 源码；
 *  6. 首页接入仅在 navigation-content-lazy.tsx 走 ssr:false 懒加载，navigation-content.tsx 最小挂载；
 *  7. 零违禁文案、零 raw palette、零服务端模块泄露进客户端、全站图片直角、按钮可点高度 ≥44px；
 *  8. feed 503 旧缓存兜底：/feed.xml 与 /videos/feed.xml 均走 feedLastGood 且失败回旧版带缓存时间头。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  BRIEF_ISLAND_CACHE_KEY,
  BRIEF_ISLAND_DEFAULT_PREFS,
  BRIEF_ISLAND_DOMAINS,
  BRIEF_ISLAND_PREFS_KEY,
  MAX_FAVORITE_PROBES,
  buildBriefIslandVisibleDomains,
  detectHealthChange,
  extractDramaSection,
  extractHotlistSection,
  extractScenesSection,
  fetchBriefIslandDomain,
  loadBriefIslandSnapshot,
  parseBriefIslandCache,
  parseBriefIslandPrefs,
  type BriefIslandCache,
  type BriefIslandPrefs,
} from '@/lib/brief-island'
import { HOTLIST_CACHE_EXPIRED_MS } from '@/lib/relative-time'
import { BriefIsland } from '@/components/brief-island'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')

function overlayFile(rel: string): string {
  const hit = resolve(REPO_ROOT, 'apps/web-overlay', rel)
  if (!existsSync(hit)) throw new Error(`找不到 overlay 文件: ${rel}`)
  return readFileSync(hit, 'utf8')
}

function makeResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const FIXED_NOW = Date.parse('2026-12-26T10:00:00+08:00')

describe('A5 活信息岛：源挂 / 503 降级旧缓存带时间', () => {
  it('HTTP 503 / 502 / 网络异常 / 脏 JSON 时回落旧缓存并保留原缓存时间', async () => {
    const prevCachedAt = FIXED_NOW - 35 * 60_000
    const prevSourceAt = FIXED_NOW - 40 * 60_000
    const prevData = {
      sourceTimestamp: prevSourceAt,
      isStale: false,
      sources: [
        {
          id: 'weibo',
          name: '微博',
          homeUrl: 'https://s.weibo.com/top/summary',
          status: 'ok' as const,
          fetchedAt: prevSourceAt,
          items: [
            {
              title: '真实热榜标题',
              url: 'https://s.weibo.com/weibo?q=test',
              hotValue: 12340,
              hotText: '1.2万',
              hotLabel: '热',
            },
          ],
        },
      ],
    }

    for (const scenario of [
      () => Promise.resolve(makeResponse({ error: 'unavailable' }, 503)),
      () => Promise.resolve(makeResponse({ error: 'bad gateway' }, 502)),
      () => Promise.reject(new Error('network down')),
      () => Promise.resolve(new Response('{not-json', { status: 200 })),
    ]) {
      const result = await fetchBriefIslandDomain({
        domain: 'hotlist',
        url: '/api/hotlist',
        previousCache: { data: prevData, cachedAt: prevCachedAt, sourceTimestamp: prevSourceAt },
        parse: (raw, now) => extractHotlistSection(raw, now),
        fetchImpl: scenario,
        now: FIXED_NOW,
      })
      expect(result.status).toBe('stale')
      expect(result.fromCache).toBe(true)
      expect(result.cachedAt).toBe(prevCachedAt)
      expect(result.data).toEqual(prevData)
      expect(result.degradedReason).toBeTruthy()
    }
  })

  it('热榜旧缓存超过 48h 时熔断不复活，绝不冒充今日热榜', async () => {
    const expiredAt = FIXED_NOW - HOTLIST_CACHE_EXPIRED_MS - 60_000
    const result = await fetchBriefIslandDomain({
      domain: 'hotlist',
      url: '/api/hotlist',
      previousCache: {
        data: { sourceTimestamp: expiredAt, isStale: false, sources: [] },
        cachedAt: expiredAt,
        sourceTimestamp: expiredAt,
      },
      parse: (raw, now) => extractHotlistSection(raw, now),
      fetchImpl: () => Promise.resolve(makeResponse({ error: 'down' }, 503)),
      now: FIXED_NOW,
    })
    expect(result.status).toBe('unavailable')
    expect(result.data).toBeNull()
    expect(result.fromCache).toBe(false)
  })

  it('503 且无旧缓存时返回 unavailable + null，绝不造假数据', async () => {
    const result = await fetchBriefIslandDomain({
      domain: 'scenes',
      url: '/api/hub/scenes',
      previousCache: null,
      parse: (raw, now) => extractScenesSection(raw, now),
      fetchImpl: () => Promise.resolve(makeResponse({ error: 'down' }, 503)),
      now: FIXED_NOW,
    })
    expect(result.status).toBe('unavailable')
    expect(result.data).toBeNull()
    expect(result.cachedAt).toBeNull()
    expect(result.fromCache).toBe(false)
  })

  it('200 空源时不拿本地旧缓存掩盖，返回 empty + null', async () => {
    const prevCachedAt = FIXED_NOW - 10 * 60_000
    const result = await fetchBriefIslandDomain({
      domain: 'hotlist',
      url: '/api/hotlist',
      previousCache: {
        data: { sourceTimestamp: prevCachedAt, isStale: false, sources: [] },
        cachedAt: prevCachedAt,
        sourceTimestamp: prevCachedAt,
      },
      parse: (raw, now) => extractHotlistSection(raw, now),
      fetchImpl: () => Promise.resolve(makeResponse({ ok: true, generatedAt: null, sources: [], uncovered: [] }, 200)),
      now: FIXED_NOW,
    })
    expect(result.status).toBe('empty')
    expect(result.data).toBeNull()
  })
})

describe('A5 活信息岛：无源不显示、零造假与真实时间戳', () => {
  it('热榜：空源与 ≥48h stale 源过滤，无热度不编数字，危险 URL 丢弃，内部术语清除', () => {
    const freshAt = FIXED_NOW - 20 * 60_000
    const recentStaleAt = FIXED_NOW - 3 * 3600_000
    const expiredAt = FIXED_NOW - HOTLIST_CACHE_EXPIRED_MS - 1000
    const section = extractHotlistSection(
      {
        ok: true,
        generatedAt: freshAt,
        sources: [
          { id: 'empty-src', name: '空源', homeUrl: 'https://a.example', status: 'empty', fetchedAt: freshAt, items: [] },
          {
            id: 'expired-src',
            name: '过期源',
            homeUrl: 'https://b.example',
            status: 'stale',
            fetchedAt: expiredAt,
            items: [{ rank: 1, title: '两天前旧闻', url: 'https://b.example/1', hotValue: 999, hotLabel: null }],
          },
          {
            id: 'stale-src',
            name: '短过期源',
            homeUrl: 'https://c.example',
            status: 'stale',
            fetchedAt: recentStaleAt,
            items: [{ rank: 1, title: '缓存条目', url: 'https://c.example/1', hotValue: null, hotLabel: 'refuteRumors' }],
          },
          {
            id: 'zhihu',
            name: '知乎',
            homeUrl: 'https://www.zhihu.com/hot',
            status: 'ok',
            fetchedAt: freshAt,
            items: [
              { rank: 1, title: '坏链接', url: 'javascript:alert(1)', hotValue: 100, hotLabel: null },
              { rank: 2, title: '合法热榜（deleted_at IS NULL）', url: 'https://www.zhihu.com/question/1', hotValue: null, hotLabel: 'hot' },
            ],
          },
        ],
      },
      FIXED_NOW,
    )
    expect(section).not.toBeNull()
    expect(section!.sources.map((s) => s.id)).toEqual(['zhihu', 'stale-src'])
    expect(section!.isStale).toBe(true)
    const zhihuItem = section!.sources[0]!.items[0]!
    expect(zhihuItem.title).toBe('合法热榜')
    expect(zhihuItem.hotValue).toBeNull()
    expect(zhihuItem.hotText).toBeNull()
    expect(zhihuItem.hotLabel).toBe('热')
    expect(section!.sources[1]!.items[0]!.hotLabel).toBe('辟谣')

    expect(extractHotlistSection({ ok: true, generatedAt: null, sources: [] }, FIXED_NOW)).toBeNull()
    expect(extractHotlistSection(null, FIXED_NOW)).toBeNull()
  })

  it('追剧更新：空快照且无本地到期追剧时返回 null；有数据时保真实快照时间与历史峰值标注', () => {
    expect(extractDramaSection({ ok: true, status: 'empty', snapshotDate: null, total: 0, items: [] }, [], { localPersonalization: true }, FIXED_NOW)).toBeNull()
    expect(extractDramaSection(null, [], { localPersonalization: false }, FIXED_NOW)).toBeNull()

    const rankingsAt = FIXED_NOW - 2 * 3600_000
    const section = extractDramaSection(
      {
        ok: true,
        status: 'ok',
        snapshotDate: '2026-12-26',
        rankingsFetchedAt: rankingsAt,
        total: 1,
        items: [
          {
            id: 'dr_0123456789',
            title: '测试短剧',
            season: 1,
            format: 'live_action',
            platforms: ['红果'],
            genres: ['都市'],
            chart: { rank: 1, metricType: 'heat', metricValue: 84850000, isPeakMetric: true },
            schedule: { status: 'upcoming', releaseDate: '2026-12-26' },
            externalUrl: 'https://example.com/drama/1',
          },
        ],
      },
      [
        {
          key: 'plat::本地在追剧',
          title: '本地在追剧',
          platformSiteId: 'plat',
          platformTitle: '某平台',
          playUrl: 'https://example.com/watch/1',
          episode: 3,
          priority: 'high',
          cadence: { kind: 'daily' },
          remind: true,
          lastProgressAt: FIXED_NOW - 24 * 3600_000,
          createdAt: FIXED_NOW - 3 * 24 * 3600_000,
          updatedAt: FIXED_NOW - 24 * 3600_000,
        },
      ],
      { localPersonalization: true },
      FIXED_NOW,
    )
    expect(section).not.toBeNull()
    expect(section!.sourceTimestamp).toBe(rankingsAt)
    expect(section!.snapshotDate).toBe('2026-12-26')
    expect(section!.localDue).toHaveLength(1)
    expect(section!.items[0]!.isPeakMetric).toBe(true)

    // 关闭本地个性化后，localDue 必须为空
    const nonPersonal = extractDramaSection(
      {
        ok: true,
        status: 'ok',
        snapshotDate: '2026-12-26',
        rankingsFetchedAt: rankingsAt,
        total: 1,
        items: [
          {
            id: 'dr_0123456789',
            title: '测试短剧',
            season: 1,
            format: 'live_action',
            platforms: ['红果'],
            genres: ['都市'],
            externalUrl: 'https://example.com/drama/1',
          },
        ],
      },
      [
        {
          key: 'plat::本地在追剧',
          title: '本地在追剧',
          platformSiteId: 'plat',
          platformTitle: '某平台',
          playUrl: 'https://example.com/watch/1',
          episode: 3,
          priority: 'high',
          cadence: { kind: 'daily' },
          remind: true,
          lastProgressAt: FIXED_NOW - 24 * 3600_000,
          createdAt: FIXED_NOW - 3 * 24 * 3600_000,
          updatedAt: FIXED_NOW - 24 * 3600_000,
        },
      ],
      { localPersonalization: false },
      FIXED_NOW,
    )
    expect(nonPersonal!.localDue).toHaveLength(0)
  })

  it('收藏站存活变化：少于 2 次或无状态跳变不造假变化；真实跳变带准确时间', () => {
    const fav = { siteId: 'nav-abc', title: '示例站', href: 'https://example.com', createdAt: 1 }
    expect(detectHealthChange(fav, [])).toBeNull()
    expect(detectHealthChange(fav, [{ ok: true, checkedAt: FIXED_NOW - 1000 }])).toBeNull()
    expect(
      detectHealthChange(fav, [
        { ok: true, checkedAt: FIXED_NOW - 3600_000 },
        { ok: true, checkedAt: FIXED_NOW - 1000 },
      ]),
    ).toBeNull()

    const degraded = detectHealthChange(fav, [
      { ok: true, checkedAt: FIXED_NOW - 3600_000 },
      { ok: false, checkedAt: FIXED_NOW - 60_000 },
    ])
    expect(degraded).toEqual({
      siteId: 'nav-abc',
      title: '示例站',
      kind: 'degraded',
      checkedAt: FIXED_NOW - 60_000,
      previousCheckedAt: FIXED_NOW - 3600_000,
    })

    const recovered = detectHealthChange(fav, [
      { ok: false, checkedAt: FIXED_NOW - 3600_000 },
      { ok: true, checkedAt: FIXED_NOW - 60_000 },
    ])
    expect(recovered?.kind).toBe('recovered')
  })

  it('场景包今日入口：空/0站过滤、按上海日期确定性轮换、updatedAt 为 null 不编时间', () => {
    expect(extractScenesSection({ ok: true, scenes: [] }, FIXED_NOW)).toBeNull()
    expect(
      extractScenesSection(
        { ok: true, scenes: [{ id: 'empty', title: '空包', description: '', siteCount: 0, stepCount: 1, resolvedStepCount: 0, updatedAt: null }] },
        FIXED_NOW,
      ),
    ).toBeNull()

    const scenes = Array.from({ length: 6 }, (_, i) => ({
      id: `scene-${i}`,
      title: `场景 ${i}`,
      description: `说明 ${i}`,
      siteCount: i + 1,
      stepCount: 3,
      resolvedStepCount: 2,
      updatedAt: null,
    }))
    const day1A = extractScenesSection({ ok: true, degraded: null, scenes }, Date.parse('2026-12-26T08:00:00+08:00'))
    const day1B = extractScenesSection({ ok: true, degraded: null, scenes }, Date.parse('2026-12-26T22:00:00+08:00'))
    const day2 = extractScenesSection({ ok: true, degraded: null, scenes }, Date.parse('2026-12-27T08:00:00+08:00'))
    expect(day1A!.items.map((x) => x.id)).toEqual(day1B!.items.map((x) => x.id))
    expect(day1A!.items.length).toBeLessThanOrEqual(4)
    expect(day1A!.sourceTimestamp).toBeNull()
    expect(day2!.dateKey).toBe('2026-12-27')
    expect(day1A!.items.map((x) => x.id)).not.toEqual(day2!.items.map((x) => x.id))
  })
})

describe('A5 活信息岛：关闭零请求、可选域与个性化一键关', () => {
  it('enabled=false 时零网络请求、零本地存储读取', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(makeResponse({})))
    const readStorage = vi.fn(() => JSON.stringify([{ siteId: 'nav-1', title: 'A', href: 'https://a.example', createdAt: 1 }]))
    const prefs: BriefIslandPrefs = { ...BRIEF_ISLAND_DEFAULT_PREFS, enabled: false }
    const snapshot = await loadBriefIslandSnapshot({ prefs, cache: {}, fetchImpl, readStorage, now: FIXED_NOW })
    expect(fetchImpl).toHaveBeenCalledTimes(0)
    expect(readStorage).toHaveBeenCalledTimes(0)
    expect(snapshot.domains.hotlist.status).toBe('disabled')
    expect(snapshot.domains.drama.status).toBe('disabled')
    expect(snapshot.domains['favorites-health'].status).toBe('disabled')
    expect(snapshot.domains.scenes.status).toBe('disabled')
    expect(buildBriefIslandVisibleDomains(prefs, snapshot)).toEqual([])
  })

  it('关闭单个域后该域零请求；关闭本地个性化后零 favorites/watchlist 读取与零存活探测', async () => {
    const calls: string[] = []
    const fetchImpl = vi.fn((url: string) => {
      calls.push(url)
      return Promise.resolve(makeResponse({ ok: true, sources: [], scenes: [], status: 'empty', items: [], checks: [] }))
    })
    const readStorage = vi.fn((key: string) => {
      if (key === 'navhub.favorites.v1') {
        return JSON.stringify([
          { siteId: 'nav-1', title: 'A', href: 'https://a.example', createdAt: 10 },
        ])
      }
      return null
    })

    const prefs: BriefIslandPrefs = {
      enabled: true,
      expanded: true,
      localPersonalization: false,
      enabledDomains: {
        hotlist: false,
        drama: true,
        'favorites-health': true,
        scenes: true,
      },
    }
    await loadBriefIslandSnapshot({ prefs, cache: {}, fetchImpl, readStorage, now: FIXED_NOW })
    expect(calls.some((u) => u.includes('/hotlist'))).toBe(false)
    expect(calls.some((u) => u.includes('health-history'))).toBe(false)
    expect(readStorage).not.toHaveBeenCalledWith('navhub.favorites.v1')
    expect(readStorage).not.toHaveBeenCalledWith('navhub.watchlist.v1')
    expect(calls.some((u) => u.includes('/api/hub/drama/unified'))).toBe(true)
    expect(calls.some((u) => u.includes('/api/hub/scenes'))).toBe(true)
  })

  it('本地个性化开启时过滤 custom_site_ 并将存活探测封顶 MAX_FAVORITE_PROBES', async () => {
    const calls: string[] = []
    const fetchImpl = vi.fn((url: string) => {
      calls.push(url)
      return Promise.resolve(makeResponse({ checks: [] }))
    })
    const favs = [
      { siteId: 'custom_site_1', title: '自定义', href: 'https://c.example', createdAt: 999 },
      ...Array.from({ length: 10 }, (_, i) => ({
        siteId: `nav-site-${i}`,
        title: `站 ${i}`,
        href: `https://s${i}.example`,
        createdAt: i + 1,
      })),
    ]
    const prefs: BriefIslandPrefs = {
      enabled: true,
      expanded: true,
      localPersonalization: true,
      enabledDomains: {
        hotlist: false,
        drama: false,
        'favorites-health': true,
        scenes: false,
      },
    }
    await loadBriefIslandSnapshot({
      prefs,
      cache: {},
      fetchImpl,
      readStorage: (key) => (key === 'navhub.favorites.v1' ? JSON.stringify(favs) : null),
      now: FIXED_NOW,
    })
    expect(calls.some((u) => u.includes('custom_site_1'))).toBe(false)
    expect(calls.filter((u) => u.includes('health-history'))).toHaveLength(MAX_FAVORITE_PROBES)
  })

  it('脏 prefs / cache JSON 安全回退默认值，不抛异常', () => {
    expect(parseBriefIslandPrefs('{corrupt')).toEqual(BRIEF_ISLAND_DEFAULT_PREFS)
    expect(parseBriefIslandCache('{corrupt')).toEqual({} as BriefIslandCache)
    expect(BRIEF_ISLAND_PREFS_KEY).toBe('navhub.brief-island.prefs.v1')
    expect(BRIEF_ISLAND_CACHE_KEY).toBe('navhub.brief-island.cache.v1')
    expect(BRIEF_ISLAND_DOMAINS.map((d) => d.id)).toEqual(['hotlist', 'drama', 'favorites-health', 'scenes'])
  })
})

describe('A5 活信息岛：懒加载接入、复用与红线守卫', () => {
  it('首页仅做 ssr:false 懒加载最小接入，不破坏既有 BriefStripContent / TaskIntelBar / scene-packs', () => {
    const lazy = overlayFile('src/components/navigation-content-lazy.tsx')
    expect(lazy).toContain('export const BriefIsland = dynamic(')
    expect(lazy).toContain("import('@/components/brief-island')")
    expect(lazy).toContain('ssr: false')

    const nav = overlayFile('src/components/navigation-content.tsx')
    expect(nav).toContain('BriefIsland')
    expect(nav).toContain('<BriefIsland />')
    expect(nav.match(/BriefStripContent/g) ?? []).toHaveLength(2)

    const page = overlayFile('src/app/page.tsx')
    expect(page).not.toContain('BriefIsland')
  })

  it('数据层复用既有纯函数，零服务端模块 import', () => {
    const lib = overlayFile('src/lib/brief-island.ts')
    expect(lib).not.toContain('@/lib/server/')
    expect(lib).not.toContain('./server/')
    for (const reused of [
      'formatHotValue',
      'localizeHotLabel',
      'isHotlistCacheExpired',
      'sanitizeUserCopy',
      'safeHref',
      'parseFavorites',
      'isReminderDue',
      'formatDramaMetricValue',
      'readRaw',
      'writeRaw',
    ]) {
      expect(lib, `应复用 ${reused}`).toContain(reused)
    }
  })

  it('组件无违禁词、无 raw palette、无 aggregateRating，图片直角且触控高度达标', () => {
    const ui = overlayFile('src/components/brief-island.tsx')
    for (const forbidden of ['实时', '快讯', '秒级', '最新动态', '广告', '赞助', '推广', 'aggregateRating']) {
      expect(ui, `含违禁词 ${forbidden}`).not.toContain(forbidden)
    }
    expect(ui).not.toMatch(/\b(?:bg|text|border|ring)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}/)
    expect(ui).not.toMatch(/: any\b|as any\b/)
    expect(ui).toContain('min-h-11')
    expect(ui).toContain('isBriefIslandCacheEntryUsable')
    expect(ui).toContain('sourceStale')
    if (ui.includes('<img')) {
      expect(ui).toContain('rounded-none')
    }
    // 首帧 SSR 输出为空（无数据不造假岛）
    expect(renderToString(createElement(BriefIsland))).toBe('')
  })

  it('feed 503 旧缓存兜底：/feed.xml 与 /videos/feed.xml 均接入 feedLastGood 并带缓存标记', () => {
    for (const route of ['src/app/feed.xml/route.ts', 'src/app/videos/feed.xml/route.ts']) {
      const src = overlayFile(route)
      expect(src, `${route} 应使用 feedLastGood`).toContain('feedLastGood')
      expect(src, `${route} 应写快照`).toContain('feedLastGood.set(')
      expect(src, `${route} 失败应读快照`).toContain('feedLastGood.get(')
      expect(src, `${route} 旧缓存应标 stale-if-error`).toContain('stale-if-error')
      expect(src, `${route} 旧缓存应透传缓存时间`).toContain('x-feed-cached-at')
      expect(src, `${route} 无快照才 503`).toContain('status: 503')
    }
  })
})
