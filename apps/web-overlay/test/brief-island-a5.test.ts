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
import * as briefIslandLib from '@/lib/brief-island'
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
  type BriefIslandSnapshot,
} from '@/lib/brief-island'
import { HOTLIST_CACHE_EXPIRED_MS } from '@/lib/relative-time'
import * as briefIslandUi from '@/components/brief-island'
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
    expect(detectHealthChange(fav, [], FIXED_NOW)).toBeNull()
    expect(detectHealthChange(fav, [{ ok: true, checkedAt: FIXED_NOW - 1000 }], FIXED_NOW)).toBeNull()
    expect(
      detectHealthChange(fav, [
        { ok: true, checkedAt: FIXED_NOW - 3600_000 },
        { ok: true, checkedAt: FIXED_NOW - 1000 },
      ], FIXED_NOW),
    ).toBeNull()

    const previousCheckedAt = FIXED_NOW - 3600_000
    const checkedAt = FIXED_NOW - 60_000
    const checks = [
      { ok: true, checkedAt: previousCheckedAt },
      { ok: false, checkedAt },
    ]
    const degraded = detectHealthChange(fav, checks, FIXED_NOW)
    expect(degraded).toEqual({
      siteId: 'nav-abc',
      title: '示例站',
      kind: 'degraded',
      checkedAt,
      previousCheckedAt,
    })
    const expiresAt = checkedAt + 7 * 86_400_000
    expect(detectHealthChange(fav, checks, expiresAt - 1)).toEqual(degraded)
    expect(detectHealthChange(fav, checks, expiresAt)).toBeNull()

    const recovered = detectHealthChange(fav, [
      { ok: false, checkedAt: previousCheckedAt },
      { ok: true, checkedAt },
    ], FIXED_NOW)
    expect(recovered).toEqual({
      siteId: 'nav-abc',
      title: '示例站',
      kind: 'recovered',
      checkedAt,
      previousCheckedAt,
    })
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
    expect(ui).toContain('buildCachedSnapshot')
    expect(overlayFile('src/lib/brief-island.ts')).toContain('isBriefIslandCacheEntryUsable')
    expect(ui).toContain('sourceStale')
    if (ui.includes('<img')) {
      expect(ui).toContain('rounded-none')
    }
    // 首帧 SSR 输出为空（无数据不造假岛）
    expect(renderToString(createElement(BriefIsland))).toBe('')
  })

  it('feed 503 旧缓存兜底：/feed.xml 与 /videos/feed.xml 均接入 last-good 并带缓存标记', () => {
    // main #1706 F1 把 videos 侧单例改名 videoFeedLastGood（与顶层 feedLastGood
    // 分开防串 feed）；守卫按新行为改写：两路各自单例写/读快照，语义不变。
    const cases = [
      ['src/app/feed.xml/route.ts', 'feedLastGood'],
      ['src/app/videos/feed.xml/route.ts', 'videoFeedLastGood'],
    ] as const
    for (const [route, store] of cases) {
      const src = overlayFile(route)
      expect(src, `${route} 应使用 ${store}`).toContain(store)
      expect(src, `${route} 应写快照`).toContain(`${store}.set(`)
      expect(src, `${route} 失败应读快照`).toContain(`${store}.get(`)
      expect(src, `${route} 旧缓存应标 stale-if-error`).toContain('stale-if-error')
      expect(src, `${route} 旧缓存应透传缓存时间`).toContain('x-feed-cached-at')
      expect(src, `${route} 无快照才 503`).toContain('status: 503')
    }
  })
})

describe('A5 返修守卫：1) 个性化关剥离本地数据与关后清缓存', () => {
  const sampleCacheWithLocal = (): BriefIslandCache => ({
    hotlist: {
      cachedAt: FIXED_NOW - 10 * 60_000,
      sourceTimestamp: FIXED_NOW - 15 * 60_000,
      data: {
        sourceTimestamp: FIXED_NOW - 15 * 60_000,
        isStale: false,
        sources: [
          {
            id: 'zhihu',
            name: '知乎',
            homeUrl: 'https://www.zhihu.com/hot',
            status: 'ok',
            fetchedAt: FIXED_NOW - 15 * 60_000,
            items: [{ title: '热榜', url: 'https://www.zhihu.com/question/1', hotValue: null, hotText: null, hotLabel: null }],
          },
        ],
      },
    },
    drama: {
      cachedAt: FIXED_NOW - 10 * 60_000,
      sourceTimestamp: FIXED_NOW - 15 * 60_000,
      data: {
        sourceTimestamp: FIXED_NOW - 15 * 60_000,
        snapshotDate: '2026-12-26',
        items: [
          {
            id: 'dr_1',
            title: '公开榜单剧',
            url: 'https://example.com/drama/1',
            releaseDate: '2026-12-26',
            scheduleStatus: 'upcoming',
            rankLabel: '热播 #1',
            metricText: null,
            isPeakMetric: false,
            platform: '红果',
          },
        ],
        localDue: [
          {
            key: 'plat::私密本地追剧',
            title: '私密本地追剧',
            platformTitle: '某平台',
            playUrl: 'https://example.com/watch/1',
            episode: 2,
            reserved: false,
            premiereDate: null,
          },
        ],
      },
    },
    'favorites-health': {
      cachedAt: FIXED_NOW - 10 * 60_000,
      sourceTimestamp: FIXED_NOW - 15 * 60_000,
      data: {
        sourceTimestamp: FIXED_NOW - 15 * 60_000,
        probedCount: 1,
        items: [
          {
            siteId: 'nav-fav-1',
            title: '私密收藏站',
            kind: 'degraded',
            checkedAt: FIXED_NOW - 15 * 60_000,
            previousCheckedAt: FIXED_NOW - 60 * 60_000,
          },
        ],
      },
    },
    scenes: {
      cachedAt: FIXED_NOW - 10 * 60_000,
      sourceTimestamp: FIXED_NOW - 15 * 60_000,
      data: {
        sourceTimestamp: FIXED_NOW - 15 * 60_000,
        dateKey: '2026-12-26',
        isDegraded: false,
        items: [
          { id: 's1', title: '场景一', description: '说明', siteCount: 3, resolvedStepCount: 2, stepCount: 2, updatedAt: FIXED_NOW - 15 * 60_000 },
        ],
      },
    },
  })

  it('buildCachedSnapshot 在个性化关时剥离 drama.localDue 并门控 favorites-health；仅含 localDue 时整域置空', () => {
    const fn = (briefIslandLib as Record<string, unknown>).buildCachedSnapshot as
      | ((prefs: BriefIslandPrefs, cache: BriefIslandCache, now: number) => BriefIslandSnapshot)
      | undefined
    expect(typeof fn, '应从 lib/brief-island 导出 buildCachedSnapshot 以便单测直验').toBe('function')
    const allOnPrefs: BriefIslandPrefs = {
      enabled: true,
      expanded: true,
      localPersonalization: true,
      enabledDomains: { hotlist: true, drama: true, 'favorites-health': true, scenes: true },
    }
    const prefs: BriefIslandPrefs = { ...allOnPrefs, localPersonalization: false }
    const snap = fn!(prefs, sampleCacheWithLocal(), FIXED_NOW)
    expect(snap.domains['favorites-health'].status).toBe('disabled')
    expect(snap.domains['favorites-health'].data).toBeNull()
    expect(snap.domains.drama.data?.localDue).toEqual([])
    expect(JSON.stringify(snap)).not.toContain('私密本地追剧')
    expect(JSON.stringify(snap)).not.toContain('私密收藏站')

    const localOnlyCache = sampleCacheWithLocal()
    localOnlyCache.drama!.data.items = []
    const snapLocalOnly = fn!(prefs, localOnlyCache, FIXED_NOW)
    expect(snapLocalOnly.domains.drama.status).toBe('empty')
    expect(snapLocalOnly.domains.drama.data).toBeNull()
  })

  it('503 回落路径在个性化关时剥离 drama.localDue、门控 favorites-health，且 nextCache 清除本地与已关域缓存', async () => {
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
    const res = await loadBriefIslandSnapshot({
      prefs,
      cache: sampleCacheWithLocal(),
      fetchImpl: () => Promise.resolve(makeResponse({ error: 'down' }, 503)),
      readStorage: () => {
        throw new Error('个性化关时不应读取本地存储')
      },
      now: FIXED_NOW,
    })
    expect(res.domains.drama.status).toBe('stale')
    expect(res.domains.drama.data?.localDue).toEqual([])
    expect(res.domains['favorites-health'].status).toBe('disabled')
    expect(res.domains['favorites-health'].data).toBeNull()
    expect(res.nextCache.hotlist).toBeUndefined()
    expect(res.nextCache['favorites-health']).toBeUndefined()
    expect(res.nextCache.drama?.data.localDue).toEqual([])
    expect(JSON.stringify(res)).not.toContain('私密本地追剧')
    expect(JSON.stringify(res)).not.toContain('私密收藏站')
  })

  it('sanitizeBriefIslandCacheForPrefs 在总开关关时清空全部缓存，关单域/关个性化时清除对应缓存', () => {
    const fn = (briefIslandLib as Record<string, unknown>).sanitizeBriefIslandCacheForPrefs as
      | ((cache: BriefIslandCache, prefs: BriefIslandPrefs) => BriefIslandCache)
      | undefined
    expect(typeof fn, '应导出 sanitizeBriefIslandCacheForPrefs').toBe('function')
    const allOnPrefs: BriefIslandPrefs = {
      enabled: true,
      expanded: true,
      localPersonalization: true,
      enabledDomains: { hotlist: true, drama: true, 'favorites-health': true, scenes: true },
    }
    expect(fn!(sampleCacheWithLocal(), { ...allOnPrefs, enabled: false })).toEqual({})

    const domainOff = fn!(sampleCacheWithLocal(), {
      ...allOnPrefs,
      enabledDomains: { ...allOnPrefs.enabledDomains, hotlist: false, scenes: false },
    })
    expect(domainOff.hotlist).toBeUndefined()
    expect(domainOff.scenes).toBeUndefined()
    expect(domainOff.drama).toBeDefined()

    const localOnly = sampleCacheWithLocal()
    localOnly.drama!.data.items = []
    const localOff = fn!(localOnly, { ...allOnPrefs, localPersonalization: false })
    expect(localOff['favorites-health']).toBeUndefined()
    expect(localOff.drama).toBeUndefined()
    expect(JSON.stringify(localOff)).not.toContain('私密本地追剧')
    expect(JSON.stringify(localOff)).not.toContain('私密收藏站')

    const ui = overlayFile('src/components/brief-island.tsx')
    expect(ui).toContain('sanitizeBriefIslandCacheForPrefs')
  })
})

describe('A5 返修守卫：2) 四域皆空保留最小关闭入口且关后零请求', () => {
  it('BriefIslandView 在四域皆空时渲染最小入口（含关闭与选域按钮），不返 null 也不造假卡片', async () => {
    const View = (briefIslandUi as Record<string, unknown>).BriefIslandView as
      | React.ComponentType<Record<string, unknown>>
      | undefined
    expect(typeof View, '应导出 BriefIslandView 以便断言空态最小入口 DOM').toBe('function')

    const expandedPrefs: BriefIslandPrefs = { ...BRIEF_ISLAND_DEFAULT_PREFS, expanded: true }
    const emptySnap = await loadBriefIslandSnapshot({
      prefs: expandedPrefs,
      cache: {},
      fetchImpl: () => Promise.resolve(makeResponse({ ok: true, sources: [], scenes: [], status: 'empty', items: [], checks: [] })),
      readStorage: () => null,
      now: FIXED_NOW,
    })
    expect(buildBriefIslandVisibleDomains(expandedPrefs, emptySnap)).toEqual([])

    const html = renderToString(
      createElement(View!, {
        prefs: expandedPrefs,
        snapshot: emptySnap,
        showDomainPicker: false,
        nowMs: FIXED_NOW,
        onUpdatePrefs: () => {},
        onToggleDomainPicker: () => {},
        onToggleDomain: () => {},
      }),
    )
    expect(html).toContain('data-testid="brief-island-empty"')
    expect(html).toContain('data-testid="brief-island-close"')
    expect(html).toContain('data-testid="brief-island-domain-toggle"')
    expect(html).not.toContain('data-testid="brief-island-domain-hotlist"')
  })
})

describe('A5 返修守卫：3) 新鲜度门控与场景轮换口径', () => {
  it('hotlist 源 fetchedAt 为 null 或 ≥48h（含 status=ok）一律不显示，缓存同理', () => {
    const freshAt = FIXED_NOW - 30 * 60_000
    const expiredAt = FIXED_NOW - HOTLIST_CACHE_EXPIRED_MS - 1000
    const extracted = extractHotlistSection(
      {
        ok: true,
        sources: [
          {
            id: 'null-ts',
            name: '无时间源',
            homeUrl: 'https://a.example',
            status: 'ok',
            fetchedAt: null,
            items: [{ title: '无时间条目', url: 'https://a.example/1', hotValue: null }],
          },
          {
            id: 'ok-expired',
            name: '超期ok源',
            homeUrl: 'https://b.example',
            status: 'ok',
            fetchedAt: expiredAt,
            items: [{ title: '超期ok条目', url: 'https://b.example/1', hotValue: null }],
          },
          {
            id: 'stale-null',
            name: '无时间stale源',
            homeUrl: 'https://c.example',
            status: 'stale',
            fetchedAt: null,
            items: [{ title: '无时间stale条目', url: 'https://c.example/1', hotValue: null }],
          },
          {
            id: 'fresh-ok',
            name: '新鲜源',
            homeUrl: 'https://d.example',
            status: 'ok',
            fetchedAt: freshAt,
            items: [{ title: '新鲜条目', url: 'https://d.example/1', hotValue: null }],
          },
        ],
      },
      FIXED_NOW,
    )
    expect(extracted?.sources.map((s) => s.id)).toEqual(['fresh-ok'])

    const onlyNull = extractHotlistSection(
      {
        ok: true,
        sources: [
          {
            id: 'null-ts',
            name: '无时间源',
            homeUrl: 'https://a.example',
            status: 'ok',
            fetchedAt: null,
            items: [{ title: '无时间条目', url: 'https://a.example/1', hotValue: null }],
          },
        ],
      },
      FIXED_NOW,
    )
    expect(onlyNull).toBeNull()

    const cachedNullTs = parseBriefIslandCache(
      JSON.stringify({
        hotlist: {
          cachedAt: FIXED_NOW - 1000,
          sourceTimestamp: null,
          data: {
            sourceTimestamp: null,
            isStale: false,
            sources: [
              {
                id: 'bad',
                name: '无时间缓存源',
                homeUrl: 'https://a.example',
                status: 'ok',
                fetchedAt: null,
                items: [{ title: '条目', url: 'https://a.example/1', hotValue: null, hotText: null, hotLabel: null }],
              },
            ],
          },
        },
      }),
    )
    expect(cachedNullTs.hotlist).toBeUndefined()
  })

  it('drama 超 7 天源年龄上限剥离公开榜单条目；1~6 天前非今日快照标 isNonToday=true', () => {
    const tenDaysAgo = FIXED_NOW - 10 * 24 * 60 * 60_000
    const ancient = extractDramaSection(
      {
        status: 'ok',
        snapshotDate: '2026-12-16',
        rankingsFetchedAt: tenDaysAgo,
        items: [{ id: 'dr_old', title: '十天前老剧', platforms: ['红果'], chart: { rank: 1, metricType: 'heat', metricValue: 1000 } }],
      },
      [],
      { localPersonalization: false },
      FIXED_NOW,
    )
    expect(ancient).toBeNull()

    const baselineOld = extractDramaSection(
      {
        status: 'ok',
        snapshotDate: '2026-11-30',
        items: [{ id: 'dr_base', title: '基线老剧', platforms: ['红果'], chart: { rank: 1, metricType: 'heat', metricValue: 1000 } }],
      },
      [],
      { localPersonalization: false },
      FIXED_NOW,
    )
    expect(baselineOld).toBeNull()

    const twoDaysAgo = FIXED_NOW - 2 * 24 * 60 * 60_000
    const nonToday = extractDramaSection(
      {
        status: 'ok',
        snapshotDate: '2026-12-24',
        rankingsFetchedAt: twoDaysAgo,
        items: [{ id: 'dr_2d', title: '前天剧', platforms: ['红果'], chart: { rank: 1, metricType: 'heat', metricValue: 1000 } }],
      },
      [],
      { localPersonalization: false },
      FIXED_NOW,
    )
    expect(nonToday).not.toBeNull()
    expect((nonToday as { isNonToday?: boolean }).isNonToday).toBe(true)
  })

  it('favorites-health 超 7 天状态跳变不显示；scenes 徽标即使有 updatedAt 也显轮换口径与非今日标注', () => {
    const fav = { siteId: 'nav-old', title: '旧收藏', href: 'https://old.example', createdAt: 1 }
    const expiredChange = detectHealthChange(
      fav,
      [
        { ok: true, checkedAt: FIXED_NOW - 10 * 24 * 60 * 60_000 },
        { ok: false, checkedAt: FIXED_NOW - 8 * 24 * 60 * 60_000 },
      ],
      FIXED_NOW,
    )
    expect(expiredChange).toBeNull()

    const View = (briefIslandUi as Record<string, unknown>).BriefIslandView as
      | React.ComponentType<Record<string, unknown>>
      | undefined
    expect(typeof View).toBe('function')
    const oldSceneTs = FIXED_NOW - 5 * 24 * 60 * 60_000
    const html = renderToString(
      createElement(View!, {
        prefs: { ...BRIEF_ISLAND_DEFAULT_PREFS, expanded: true },
        snapshot: {
          updatedAt: FIXED_NOW,
          domains: {
            hotlist: { status: 'empty', data: null, cachedAt: null, fromCache: false, degradedReason: null },
            drama: { status: 'empty', data: null, cachedAt: null, fromCache: false, degradedReason: null },
            'favorites-health': { status: 'empty', data: null, cachedAt: null, fromCache: false, degradedReason: null },
            scenes: {
              status: 'ok',
              cachedAt: FIXED_NOW,
              fromCache: false,
              degradedReason: null,
              data: {
                sourceTimestamp: oldSceneTs,
                dateKey: '2026-12-26',
                isDegraded: false,
                items: [{ id: 's1', title: '场景一', description: '说明', siteCount: 3, resolvedStepCount: 2, stepCount: 2, updatedAt: oldSceneTs }],
              },
            },
          },
        },
        showDomainPicker: false,
        nowMs: FIXED_NOW,
        onUpdatePrefs: () => {},
        onToggleDomainPicker: () => {},
        onToggleDomain: () => {},
      }),
    )
    expect(html).toContain('按 2026-12-26 轮换')
    expect(html).toContain('非今日')
  })
})

describe('A5 返修守卫：4) 部分失败标降级、probedCount 实数、缓存深校验、rank 正数校验', () => {
  it('收藏巡检部分失败时标降级（不覆写好缓存），probedCount 仅计成功返回数且含 failedCount', async () => {
    const favs = [
      { siteId: 'nav-ok-change', title: '变化站', href: 'https://a.example', createdAt: 10 },
      { siteId: 'nav-fail-1', title: '失败站1', href: 'https://b.example', createdAt: 9 },
      { siteId: 'nav-fail-2', title: '失败站2', href: 'https://c.example', createdAt: 8 },
    ]
    const prevFavCache = {
      cachedAt: FIXED_NOW - 30 * 60_000,
      sourceTimestamp: FIXED_NOW - 30 * 60_000,
      data: {
        sourceTimestamp: FIXED_NOW - 30 * 60_000,
        probedCount: 3,
        failedCount: 0,
        items: [
          {
            siteId: 'nav-prev',
            title: '旧健康缓存站',
            kind: 'recovered' as const,
            checkedAt: FIXED_NOW - 30 * 60_000,
            previousCheckedAt: FIXED_NOW - 60 * 60_000,
          },
        ],
      },
    }
    const res = await loadBriefIslandSnapshot({
      prefs: {
        ...BRIEF_ISLAND_DEFAULT_PREFS,
        expanded: true,
        localPersonalization: true,
        enabledDomains: { hotlist: false, drama: false, 'favorites-health': true, scenes: false },
      },
      cache: { 'favorites-health': prevFavCache },
      readStorage: (key) => (key === 'navhub.favorites.v1' ? JSON.stringify(favs) : null),
      fetchImpl: (url) => {
        if (url.includes('nav-ok-change')) {
          return Promise.resolve(
            makeResponse({
              checks: [
                { ok: true, checkedAt: FIXED_NOW - 3600_000 },
                { ok: false, checkedAt: FIXED_NOW - 60_000 },
              ],
            }),
          )
        }
        return Promise.resolve(makeResponse({ error: 'down' }, 503))
      },
      now: FIXED_NOW,
    })
    const favRes = res.domains['favorites-health']
    expect(favRes.status).toBe('stale')
    expect(favRes.fromCache).toBe(false)
    expect(favRes.degradedReason).toBeTruthy()
    expect(favRes.data?.probedCount).toBe(1)
    expect((favRes.data as { failedCount?: number } | null)?.failedCount).toBe(2)
    // 部分失败不得覆写此前完整缓存
    expect(res.nextCache['favorites-health']).toEqual(prevFavCache)
  })

  it('scenes degraded=error 时结果标 stale + degradedReason 且不覆写此前健康缓存', async () => {
    const prevScenesCache = {
      cachedAt: FIXED_NOW - 20 * 60_000,
      sourceTimestamp: FIXED_NOW - 20 * 60_000,
      data: {
        sourceTimestamp: FIXED_NOW - 20 * 60_000,
        dateKey: '2026-12-26',
        isDegraded: false,
        items: [{ id: 'healthy', title: '健康场景', description: '', siteCount: 2, resolvedStepCount: 1, stepCount: 1, updatedAt: FIXED_NOW - 20 * 60_000 }],
      },
    }
    const res = await loadBriefIslandSnapshot({
      prefs: {
        ...BRIEF_ISLAND_DEFAULT_PREFS,
        expanded: true,
        enabledDomains: { hotlist: false, drama: false, 'favorites-health': false, scenes: true },
      },
      cache: { scenes: prevScenesCache },
      fetchImpl: () =>
        Promise.resolve(
          makeResponse({
            ok: true,
            degraded: 'error',
            scenes: [{ id: 'partial', title: '部分场景', description: '', siteCount: 1, stepCount: 2, resolvedStepCount: 1, updatedAt: FIXED_NOW }],
          }),
        ),
      now: FIXED_NOW,
    })
    expect(res.domains.scenes.status).toBe('stale')
    expect(res.domains.scenes.fromCache).toBe(false)
    expect(res.domains.scenes.degradedReason).toBeTruthy()
    expect(res.nextCache.scenes).toEqual(prevScenesCache)
  })

  it('parseBriefIslandCache 严格深校验各域结构，拒绝脏形状、负数计数、javascript: URL 与伪造时间戳', () => {
    const dirty = JSON.stringify({
      hotlist: { cachedAt: FIXED_NOW, sourceTimestamp: FIXED_NOW, data: { sources: 'not-an-array' } },
      drama: { cachedAt: FIXED_NOW, sourceTimestamp: FIXED_NOW, data: { items: [{ id: 'x', title: 'x', rankLabel: '热播 #0' }], localDue: 'bad' } },
      'favorites-health': { cachedAt: FIXED_NOW, sourceTimestamp: FIXED_NOW, data: { probedCount: -1, items: [{ siteId: 's', title: 't', kind: 'degraded', checkedAt: FIXED_NOW, previousCheckedAt: FIXED_NOW - 1000 }] } },
      scenes: { cachedAt: FIXED_NOW, sourceTimestamp: FIXED_NOW, data: { dateKey: 'bad-date', isDegraded: false, items: [{ id: 's', title: 't', siteCount: 0, resolvedStepCount: 0, stepCount: 0, updatedAt: null }] } },
    })
    expect(parseBriefIslandCache(dirty)).toEqual({})

    const xssCache = JSON.stringify({
      hotlist: {
        cachedAt: FIXED_NOW,
        sourceTimestamp: FIXED_NOW,
        data: {
          sourceTimestamp: FIXED_NOW,
          isStale: false,
          sources: [
            {
              id: 's1',
              name: '测试源',
              homeUrl: 'https://ok.example',
              status: 'ok',
              fetchedAt: FIXED_NOW - 1000,
              items: [{ title: '危险', url: 'javascript:alert(1)', hotValue: null, hotText: null, hotLabel: null }],
            },
          ],
        },
      },
    })
    expect(parseBriefIslandCache(xssCache)).toEqual({})
  })

  it('drama rank 正数校验：0 / -1 / NaN / 字符串不排到 #1 前，也不生成热播 #0 等脏标签', () => {
    const section = extractDramaSection(
      {
        status: 'ok',
        snapshotDate: '2026-12-26',
        rankingsFetchedAt: FIXED_NOW - 60_000,
        items: [
          { id: 'zero', title: '零排名剧', platforms: ['红果'], chart: { rank: 0, metricType: 'heat', metricValue: 100 } },
          { id: 'neg', title: '负排名剧', platforms: ['红果'], chart: { rank: -2, metricType: 'search_index', metricValue: 200 } },
          { id: 'nan', title: 'NaN排名剧', platforms: ['红果'], chart: { rank: Number.NaN, metricType: 'heat', metricValue: 300 } },
          { id: 'one', title: '真实第一名', platforms: ['红果'], chart: { rank: 1, metricType: 'heat', metricValue: 400 } },
        ],
      },
      [],
      { localPersonalization: false },
      FIXED_NOW,
    )
    expect(section).not.toBeNull()
    expect(section!.items[0]!.id).toBe('one')
    expect(section!.items[0]!.rankLabel).toBe('热播 #1')
    for (const id of ['zero', 'neg', 'nan']) {
      expect(section!.items.find((x) => x.id === id)?.rankLabel).toBeNull()
    }
  })

  it('伪造外层 sourceTimestamp 与 health-history 脏 JSON 均被严格拦下', async () => {
    const expiredAt = FIXED_NOW - HOTLIST_CACHE_EXPIRED_MS - 60_000
    const parsed = parseBriefIslandCache(
      JSON.stringify({
        hotlist: {
          cachedAt: FIXED_NOW,
          sourceTimestamp: FIXED_NOW,
          data: {
            sourceTimestamp: FIXED_NOW,
            isStale: false,
            sources: [
              {
                id: 'forged',
                name: '伪造时间源',
                homeUrl: 'https://ok.example',
                status: 'ok',
                fetchedAt: expiredAt,
                items: [{ title: '旧闻', url: 'https://ok.example/1', hotValue: null, hotText: null, hotLabel: null }],
              },
            ],
          },
        },
      }),
    )
    expect(parsed.hotlist?.sourceTimestamp).toBe(expiredAt)
    const snap = briefIslandLib.buildCachedSnapshot(
      {
        ...BRIEF_ISLAND_DEFAULT_PREFS,
        expanded: true,
        enabledDomains: { ...BRIEF_ISLAND_DEFAULT_PREFS.enabledDomains, hotlist: true },
      },
      parsed,
      FIXED_NOW,
    )
    expect(snap.domains.hotlist.data).toBeNull()

    const favs = [
      { siteId: 'nav-ok', title: '变化站', href: 'https://a.example', createdAt: 10 },
      { siteId: 'nav-bad-json', title: '脏响应站', href: 'https://b.example', createdAt: 9 },
    ]
    const res = await loadBriefIslandSnapshot({
      prefs: {
        ...BRIEF_ISLAND_DEFAULT_PREFS,
        expanded: true,
        localPersonalization: true,
        enabledDomains: { hotlist: false, drama: false, 'favorites-health': true, scenes: false },
      },
      cache: {},
      readStorage: (key) => (key === 'navhub.favorites.v1' ? JSON.stringify(favs) : null),
      fetchImpl: (url) => {
        if (url.includes('nav-ok')) {
          return Promise.resolve(
            makeResponse({
              checks: [
                { ok: true, checkedAt: FIXED_NOW - 3600_000 },
                { ok: false, checkedAt: FIXED_NOW - 60_000 },
              ],
            }),
          )
        }
        return Promise.resolve(makeResponse({ notChecks: true }, 200))
      },
      now: FIXED_NOW,
    })
    expect(res.domains['favorites-health'].status).toBe('stale')
    expect(res.domains['favorites-health'].data?.probedCount).toBe(1)
    expect(res.domains['favorites-health'].data?.failedCount).toBe(1)
  })
})

describe('A5 返修守卫：5) 保守默认（默认收起、非四域全开、收起零请求与 lint 清洁）', () => {
  it('默认偏好为保守档：收起、关闭本地个性化、非四域全开（hotlist/drama/favorites-health 默认关，仅 scenes 默认开）', () => {
    expect(BRIEF_ISLAND_DEFAULT_PREFS).toEqual({
      enabled: true,
      expanded: false,
      localPersonalization: false,
      enabledDomains: {
        hotlist: false,
        drama: false,
        'favorites-health': false,
        scenes: true,
      },
    })
    const enabledCount = Object.values(BRIEF_ISLAND_DEFAULT_PREFS.enabledDomains).filter(Boolean).length
    expect(enabledCount).toBeLessThan(4)
    expect(BRIEF_ISLAND_DEFAULT_PREFS.enabledDomains.hotlist).toBe(false)
    expect(BRIEF_ISLAND_DEFAULT_PREFS.expanded).toBe(false)
  })

  it('parseBriefIslandPrefs 面对空对象/残缺字段/非法类型一律回落保守默认，不静默打开热榜或本地个性化', () => {
    const expectedConservative: BriefIslandPrefs = {
      enabled: true,
      expanded: false,
      localPersonalization: false,
      enabledDomains: {
        hotlist: false,
        drama: false,
        'favorites-health': false,
        scenes: true,
      },
    }
    for (const raw of ['{}', '{"enabledDomains":{}}', '{"expanded":"yes","enabledDomains":{"hotlist":"bad","drama":123}}']) {
      expect(parseBriefIslandPrefs(raw), raw).toEqual(expectedConservative)
    }
  })

  it('expanded=false 时 loadBriefIslandSnapshot 零网络请求、零本地存储读取，并保留已净化缓存', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(makeResponse({})))
    const readStorage = vi.fn(() => JSON.stringify([{ siteId: 'nav-1', title: 'A', href: 'https://a.example', createdAt: 1 }]))
    const existingCache: BriefIslandCache = {
      scenes: {
        cachedAt: FIXED_NOW - 5 * 60_000,
        sourceTimestamp: FIXED_NOW - 10 * 60_000,
        data: {
          sourceTimestamp: FIXED_NOW - 10 * 60_000,
          dateKey: '2026-12-26',
          isDegraded: false,
          items: [{ id: 's1', title: '场景一', description: '说明', siteCount: 3, resolvedStepCount: 2, stepCount: 2, updatedAt: FIXED_NOW - 10 * 60_000 }],
        },
      },
    }
    const res = await loadBriefIslandSnapshot({
      prefs: BRIEF_ISLAND_DEFAULT_PREFS,
      cache: existingCache,
      fetchImpl,
      readStorage,
      now: FIXED_NOW,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(0)
    expect(readStorage).toHaveBeenCalledTimes(0)
    expect(res.domains.hotlist.status).toBe('disabled')
    expect(res.domains.drama.status).toBe('disabled')
    expect(res.domains['favorites-health'].status).toBe('disabled')
    expect(res.domains.scenes.status).toBe('disabled')
    expect(res.nextCache.scenes).toEqual(existingCache.scenes)
  })

  it('BriefIslandView 在默认收起态渲染紧凑控制条（展开/选域/关闭），不展开域卡片且含零请求结构守卫', () => {
    const View = (briefIslandUi as Record<string, unknown>).BriefIslandView as
      | React.ComponentType<Record<string, unknown>>
      | undefined
    expect(typeof View).toBe('function')

    const html = renderToString(
      createElement(View!, {
        prefs: BRIEF_ISLAND_DEFAULT_PREFS,
        snapshot: null,
        showDomainPicker: false,
        nowMs: FIXED_NOW,
        onUpdatePrefs: () => {},
        onToggleDomainPicker: () => {},
        onToggleDomain: () => {},
      }),
    )
    expect(html).toContain('data-testid="brief-island-collapsed"')
    expect(html).toContain('data-testid="brief-island-expand-toggle"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('data-testid="brief-island-domain-toggle"')
    expect(html).toContain('data-testid="brief-island-close"')
    expect(html).not.toContain('data-testid="brief-island-domain-hotlist"')
    expect(html).not.toContain('data-testid="brief-island-domain-drama"')
    expect(html).not.toContain('data-testid="brief-island-domain-favorites-health"')
    expect(html).not.toContain('data-testid="brief-island-domain-scenes"')

    const ui = overlayFile('src/components/brief-island.tsx')
    expect(ui).toMatch(/if\s*\(\s*!activePrefs\.enabled\s*\|\|\s*!activePrefs\.expanded\s*\)/)
    expect(ui).not.toMatch(/\blet\s+updated\s*=/)
  })
})
