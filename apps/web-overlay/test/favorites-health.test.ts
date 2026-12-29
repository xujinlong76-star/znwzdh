/**
 * 收藏体检（2026-12-30 同行研究落地）：纯函数分级 + 接线守卫。
 *
 * 锁四件事：
 *   1. 分级诚实——只有巡检持续不可达（ok=false 且 trend=down）才叫「失效」；
 *      单次异常/时好时坏只算「巡检异常」提示，不冒充失效；
 *      自定义/导入网址与无巡检数据一律「未核查」，绝不编结论。
 *   2. 重复按规范化 URL 本机判定（尾斜杠/大小写 host/www/默认端口/
 *      追踪参数/协议差异同指纹），保留建议指向最早收藏的那条。
 *   3. 只提示不自动删——报告是纯数据，组件不调用 remove/toggle 等写操作。
 *   4. 失效项平替链接走已有 /similar/<domain>，未核查给手动打开原址。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildFavoritesHealthReport,
  isCatalogFavoriteId,
  similarPathForHref,
  type FavoriteHealthSignal,
} from '../src/lib/favorites-health'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, rel), 'utf8')

const fav = (siteId: string, href: string, createdAt = 1000, title = siteId) => ({
  siteId,
  title,
  href,
  createdAt,
})

const sig = (health: Partial<FavoriteHealthSignal>): FavoriteHealthSignal => ({
  ok: true,
  lastCheckedAt: 1_700_000_000_000,
  trend: 'stable',
  checks: 5,
  ...health,
})

describe('收藏体检分级', () => {
  it('持续不可达才算失效，带巡检日期与平替链接', () => {
    const report = buildFavoritesHealthReport(
      [fav('nav-dead', 'https://www.dead-tool.com/app')],
      new Map([['nav-dead', sig({ ok: false, trend: 'down' })]]),
    )
    expect(report.broken).toHaveLength(1)
    expect(report.broken[0]?.siteId).toBe('nav-dead')
    expect(report.broken[0]?.lastCheckedAt).toBe(1_700_000_000_000)
    expect(report.broken[0]?.similarPath).toBe('/similar/dead-tool.com')
    expect(report.suspect).toHaveLength(0)
    expect(report.unchecked).toHaveLength(0)
  })

  it('单次异常与时好时坏只算巡检异常，不冒充失效', () => {
    const report = buildFavoritesHealthReport(
      [fav('nav-a', 'https://a.example.com'), fav('nav-b', 'https://b.example.com')],
      new Map([
        ['nav-a', sig({ ok: false, trend: 'stable' })],
        ['nav-b', sig({ ok: false, trend: 'flaky' })],
      ]),
    )
    expect(report.broken).toHaveLength(0)
    expect(report.suspect.map((i) => i.siteId).sort()).toEqual(['nav-a', 'nav-b'])
  })

  it('可达的不进任何问题清单，只计入已核查数', () => {
    const report = buildFavoritesHealthReport(
      [fav('nav-ok', 'https://ok.example.com')],
      new Map([['nav-ok', sig({ ok: true })]]),
    )
    expect(report.broken).toHaveLength(0)
    expect(report.suspect).toHaveLength(0)
    expect(report.unchecked).toHaveLength(0)
    expect(report.checkedCount).toBe(1)
    expect(report.total).toBe(1)
  })

  it('自定义/导入网址标未核查且不算目录站（不发服务端探测）', () => {
    const report = buildFavoritesHealthReport(
      [
        fav('custom_site_123_ab', 'https://my-private.example.com/x'),
        fav('bm-abc', 'https://imported.example.com/y'),
      ],
      new Map(),
    )
    expect(report.unchecked.map((i) => i.siteId).sort()).toEqual(['bm-abc', 'custom_site_123_ab'])
    expect(report.unchecked.every((i) => i.reason === 'custom')).toBe(true)
    expect(isCatalogFavoriteId('custom_site_123_ab')).toBe(false)
    expect(isCatalogFavoriteId('bm-abc')).toBe(false)
    expect(isCatalogFavoriteId('nav-abc')).toBe(true)
  })

  it('目录站无信号或未巡检标未核查，不编失效结论', () => {
    const report = buildFavoritesHealthReport(
      [fav('nav-none', 'https://none.example.com'), fav('nav-new', 'https://new.example.com')],
      new Map([['nav-new', sig({ ok: null, lastCheckedAt: null, trend: null, checks: 0 })]]),
    )
    expect(report.broken).toHaveLength(0)
    expect(report.unchecked.map((i) => i.siteId).sort()).toEqual(['nav-new', 'nav-none'])
    expect(report.unchecked.every((i) => i.reason === 'no-data')).toBe(true)
  })
})

describe('重复判定（规范化 URL）', () => {
  it('尾斜杠/www/默认端口/追踪参数/协议/host 大小写同指纹算重复，保留最早一条', () => {
    const report = buildFavoritesHealthReport(
      [
        fav('nav-1', 'https://www.Example.com/tool/', 1000),
        fav('nav-2', 'http://example.com:80/tool?utm_source=x', 2000),
        fav('nav-3', 'https://example.com:443/tool', 3000),
        fav('nav-4', 'https://example.com/other', 4000),
      ],
      new Map(),
    )
    expect(report.duplicates).toHaveLength(1)
    expect(report.duplicates[0]?.keepSiteId).toBe('nav-1')
    expect(report.duplicates[0]?.items.map((i) => i.siteId)).toEqual(['nav-1', 'nav-2', 'nav-3'])
  })

  it('路径大小写不同不算重复（路径大小写敏感）', () => {
    const report = buildFavoritesHealthReport(
      [fav('nav-1', 'https://example.com/Tool'), fav('nav-2', 'https://example.com/tool')],
      new Map(),
    )
    expect(report.duplicates).toHaveLength(0)
  })

  it('非法 URL 不进重复组', () => {
    const report = buildFavoritesHealthReport(
      [fav('nav-1', 'not a url'), fav('nav-2', 'not a url')],
      new Map(),
    )
    expect(report.duplicates).toHaveLength(0)
  })
})

describe('平替链接', () => {
  it('取规范化域名拼 /similar/<domain>，非法 URL 返回 null', () => {
    expect(similarPathForHref('https://www.Dead-Tool.com:443/app?x=1')).toBe('/similar/dead-tool.com')
    expect(similarPathForHref('not a url')).toBeNull()
    expect(similarPathForHref('javascript:alert(1)')).toBeNull()
  })
})

describe('接线守卫（只提示不自动删）', () => {
  it('体检组件不调用删除/替换写操作，收藏页只挂区块不新增路由入口', () => {
    const section = read('../src/components/favorites/favorites-health-section.tsx')
    expect(section).not.toMatch(/\.remove\(|removeFavorite|toggle\(|importJson/)
    expect(section).toContain('不会自动删除')
    const page = read('../src/app/favorites/page.tsx')
    expect(page).toContain('FavoritesHealthSection')
    // 久未访问同屏已有横幅 + /favorites/stale，体检区块不重复这一类
    expect(section).not.toContain('/favorites/stale')
  })
})
