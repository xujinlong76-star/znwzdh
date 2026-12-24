/**
 * 今日简报 B 单守卫（199 派单包 B = 126 D）：stale 折叠 / 分源状态徽标 / 六段顺序。
 *
 * 承 204 线 G2 五条 it.todo 转真实断言（落本单文件，不改 204 文件；
 * 合并线改写 204 todo 时以本文件期望为准）：
 *  - stale 1h：副行暂时失败、无徽标、不折叠；
 *  - stale 3h：副行升级 + 状态徽标、不折叠；
 *  - stale 7h：≥6h 默认折叠可展开 + 徽标（改前必红）；
 *  - stale 49h：≥48h 隐藏条目 + 精选整源排除（api 48h 门）；
 *  - 全源 stale 且最旧 >2h：页级横幅（既有实现，源码锁定）。
 * 顺序裁决（199 顺序偏差）：个性化三岛移至分源（全网热榜）之后、
 * 历史时间线之前，与 139 六段定版一致；DailyFocus + 问问收藏卡为
 * 六段外页头附属，登记为有意偏差并在此锁定位置，不默默漂移。
 * 知乎 summary 口径不破：简报页与载荷类型不展 summary（126 A 单待点选）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  formatHotlistSubline,
  hotlistSourceBadge,
  hotlistStaleTier,
  isHotlistCacheExpired,
  shouldFoldHotlistSource,
  STALE_FOLD_MS,
} from '../src/lib/relative-time'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')
const readRepo = (rel: string) => readFileSync(join(here, '..', '..', '..', rel), 'utf8')

const NOW = Date.UTC(2026, 11, 24, 12, 0, 0)
const H = 60 * 60_000
const ago = (hours: number) => NOW - hours * H

describe('G2 stale 四档（204 todo 转真实断言）', () => {
  it('折叠阈值定版 6h', () => {
    expect(STALE_FOLD_MS).toBe(6 * H)
  })

  it('stale 1h：副行暂时失败、无徽标、不折叠', () => {
    expect(hotlistStaleTier('stale', ago(1), NOW)).toBe('stale-recent')
    expect(formatHotlistSubline('stale', ago(1), NOW)).toContain('暂时失败')
    expect(hotlistSourceBadge('stale', ago(1), NOW)).toBeNull()
    expect(shouldFoldHotlistSource('stale', ago(1), NOW)).toBe(false)
  })

  it('stale 3h：副行升级 + 状态徽标、不折叠', () => {
    expect(hotlistStaleTier('stale', ago(3), NOW)).toBe('stale-escalated')
    expect(formatHotlistSubline('stale', ago(3), NOW)).toContain('已失败 3 小时')
    expect(hotlistSourceBadge('stale', ago(3), NOW)?.label).toBe('数据已过期')
    expect(shouldFoldHotlistSource('stale', ago(3), NOW)).toBe(false)
  })

  it('stale 7h：≥6h 默认折叠可展开 + 折叠徽标（改前必红）', () => {
    expect(hotlistStaleTier('stale', ago(7), NOW)).toBe('stale-folded')
    expect(shouldFoldHotlistSource('stale', ago(7), NOW)).toBe(true)
    expect(hotlistSourceBadge('stale', ago(7), NOW)?.label).toBe('旧缓存已折叠')
    // 边界：6h 整按折叠算（>=），5h59m 不折叠
    expect(shouldFoldHotlistSource('stale', ago(6), NOW)).toBe(true)
    expect(shouldFoldHotlistSource('stale', NOW - (6 * H - 60_000), NOW)).toBe(false)
  })

  it('stale 49h：≥48h 隐藏条目（不折叠、走过期分支）+ 精选整源排除', () => {
    expect(hotlistStaleTier('stale', ago(49), NOW)).toBe('expired')
    expect(isHotlistCacheExpired('stale', ago(49), NOW)).toBe(true)
    expect(shouldFoldHotlistSource('stale', ago(49), NOW)).toBe(false)
    expect(hotlistSourceBadge('stale', ago(49), NOW)?.label).toBe('旧缓存已过期')
    // 精选排除在 api 组装层 48h 门（与分源过期同一口径）
    const apiBrief = readRepo('apps/api/src/brief/brief.ts')
    expect(apiBrief).toContain('BRIEF_SOURCE_FRESH_MS = 48 * 60 * 60 * 1000')
  })

  it('ok / empty / 无时间：不折叠，徽标口径如实', () => {
    expect(hotlistStaleTier('ok', ago(7), NOW)).toBe('fresh')
    expect(shouldFoldHotlistSource('ok', ago(7), NOW)).toBe(false)
    expect(hotlistSourceBadge('ok', ago(7), NOW)).toBeNull()
    expect(hotlistStaleTier('empty', null, NOW)).toBe('empty')
    expect(hotlistSourceBadge('empty', null, NOW)?.label).toBe('暂无数据')
    expect(shouldFoldHotlistSource('empty', ago(7), NOW)).toBe(false)
    // stale 但时间未知：年龄不可证，不折叠不冒充档位
    expect(hotlistStaleTier('stale', null, NOW)).toBe('stale-unknown')
    expect(shouldFoldHotlistSource('stale', null, NOW)).toBe(false)
  })

  it('全源 stale 且最旧 >2h：页级横幅源码锁定（既有实现不回归）', () => {
    const page = read('src/app/brief/page.tsx')
    expect(page).toContain('showHotlistStaleBanner')
    expect(page).toContain("hotlist.sources.every((s) => s.status === 'stale')")
    expect(page).toContain('STALE_ESCALATION_MS')
    expect(page).toContain('hotlistAllStaleBannerCopy')
  })
})

describe('B 单分源呈现源码守卫（折叠/徽标）', () => {
  const page = read('src/app/brief/page.tsx')

  it('分源列挂状态徽标（与源名同行）', () => {
    expect(page).toContain('hotlistSourceBadge(source.status, source.fetchedAt)')
    expect(page).toContain('data-hotlist-badge')
  })

  it('≥6h 旧榜单默认折叠：details 无 open、summary 可展开报条数', () => {
    expect(page).toContain('shouldFoldHotlistSource(source.status, source.fetchedAt)')
    expect(page).toContain('<details')
    expect(page).not.toMatch(/<details[^>]*\bopen\b/)
    expect(page).toContain('展开旧榜单')
  })

  it('知乎 summary 不展口径不破：简报页与载荷类型无 summary 字段', () => {
    // 字段形态（.summary / summary:），不误伤折叠用的 <summary> 元素
    expect(page).not.toMatch(/\.summary\b|summary\s*:/)
    expect(read('src/lib/server/brief.ts')).not.toMatch(/\.summary\b|summary\s*:/)
  })
})

describe('六段顺序裁决守卫（139 定版）', () => {
  const page = read('src/app/brief/page.tsx')

  it('个性化三岛在分源之后（简报在场与不在场两分支皆然）', () => {
    const islands = [...page.matchAll(/<BriefIslands \/>/g)].map((m) => m.index)
    expect(islands).toHaveLength(2)
    // 无简报分支：热榜段在前、三岛在后
    expect(islands[0]).toBeGreaterThan(page.indexOf('<HotlistSection hotlist={hotlist} />'))
    // 有简报分支：精选 → 新收录 → 分源 → 三岛
    const picks = page.indexOf('aria-label="今日热榜精选"')
    const newSites = page.indexOf("brief.newSitesScope === 'today' ? '今日新收录'")
    const hotlist = page.indexOf('<HotlistSection />')
    expect(picks).toBeGreaterThan(-1)
    expect(newSites).toBeGreaterThan(picks)
    expect(hotlist).toBeGreaterThan(newSites)
    expect(islands[1]).toBeGreaterThan(hotlist)
  })

  it('六段外页头附属登记有意偏差：DailyFocus/问问卡在简报主体前且注释明示', () => {
    expect(page).toContain('六段外')
    expect(page).toContain('有意偏差')
    expect(page.indexOf('<DailyFocus />')).toBeLessThan(page.indexOf('<BriefBody />'))
    expect(page.indexOf('aria-label="问问我的收藏"')).toBeLessThan(page.indexOf('<BriefBody />'))
    // 历史时间线在主体之后（六段之六）
    expect(page.indexOf('<BriefTimelineSection />')).toBeGreaterThan(page.indexOf('<BriefBody />'))
  })
})
