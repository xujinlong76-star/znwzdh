/**
 * 今日简报源列本国优先 UI 接线守卫（272 派单包，stacked 250 之上）。
 *
 * 定版（272 §2）：SSR 恒载荷原序（GLOBAL/SEO 序不漂移），每列带
 * data-region-* 登记事实，极小 client island 挂载后按国家偏好给列设
 * CSS order（本国>全球>unknown>他国，同档保原序，只排序不隐藏）。
 * 国家码只走 INT-06 偏好链子集（手选>Cookie>GLOBAL）：不 IP 定位、
 * 不用语言推断。GLOBAL/非法/region 全缺席恒零重排（不设任何 order）。
 * 223 stale 折叠/徽标与 250 metadata 动态描述零扰动。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  BRIEF_COUNTRY_COOKIE,
  BRIEF_COUNTRY_MANUAL_KEY,
  briefRegionDatasetAttrs,
  briefRegionOrders,
  briefRegionTier,
  parseBriefCountryCookie,
  parseBriefRegionDataset,
  resolveBriefCountryPreference,
  type BriefSourceRegion,
} from '../src/lib/brief-region-rank'
// 语义源：packages/core INT-06 resolvePreference（overlay 不直接 import
// @navhub/core，见 lib/health-state.ts 同构副本口径；本守卫锁子集等价）
import { resolvePreference } from '../../../packages/core/src/site-locale'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')
const page = read('src/app/brief/page.tsx')
const island = read('src/app/brief/brief-region-order.tsx')
const briefServer = read('src/lib/server/brief.ts')

const CN: BriefSourceRegion = { scope: 'local', countries: ['CN'] }
const US: BriefSourceRegion = { scope: 'local', countries: ['US'] }
const GLOBAL_SRC: BriefSourceRegion = { scope: 'global', countries: [] }
const UNKNOWN_SRC: BriefSourceRegion = { scope: 'unknown', countries: [] }

/** 按 orders 公式还原视觉序（null=不设 order，视觉序即原序） */
function visualOrder(regions: Array<BriefSourceRegion | undefined>, country: string | null) {
  const orders = briefRegionOrders(regions, country)
  if (orders === null) return regions.map((_, i) => i)
  return regions.map((_, i) => i).sort((a, b) => orders[a]! - orders[b]!)
}

describe('档位纯函数：本国>全球>unknown>他国，同档保原序', () => {
  it('打乱注册序：CN 偏好下本国列提前、global 次之、unknown 后、他国末，同档保序', () => {
    // 注册序：他国 / unknown / global / 本国A / 本国B
    const regions = [US, UNKNOWN_SRC, GLOBAL_SRC, CN, CN]
    expect(visualOrder(regions, 'CN')).toEqual([3, 4, 2, 1, 0])
    expect(briefRegionTier(CN, 'CN')).toBe(0)
    expect(briefRegionTier(GLOBAL_SRC, 'CN')).toBe(1)
    expect(briefRegionTier(UNKNOWN_SRC, 'CN')).toBe(2)
    expect(briefRegionTier(US, 'CN')).toBe(3)
    expect(briefRegionTier({ scope: 'regional', countries: ['JP', 'CN'] }, 'CN')).toBe(0)
  })

  it('US 偏好：global 源先于 CN local 列（hackernews 首列口径）', () => {
    expect(visualOrder([CN, GLOBAL_SRC, CN], 'US')).toEqual([1, 0, 2])
  })

  it('只排序不隐藏、源集不变、入参不改', () => {
    const regions = [US, CN, GLOBAL_SRC, undefined]
    const snapshot = JSON.stringify(regions)
    const order = visualOrder(regions, 'CN')
    expect([...order].sort()).toEqual([0, 1, 2, 3])
    expect(JSON.stringify(regions)).toBe(snapshot)
  })
})

describe('零重排降级：GLOBAL/非法/region 缺席恒原序', () => {
  it('GLOBAL/空/非法码 → 不设 order（null）', () => {
    const regions = [US, GLOBAL_SRC, CN]
    for (const bad of [null, '', 'GLOBAL', 'global', 'cn', 'CHN', 'C1', ' CN ']) {
      expect(briefRegionOrders(regions, bad)).toBeNull()
    }
  })

  it('region 全缺席（245 未合并/旧 api）→ 恒等序零重排', () => {
    expect(briefRegionOrders([undefined, undefined, undefined], 'CN')).toBeNull()
    expect(visualOrder([undefined, undefined], 'CN')).toEqual([0, 1])
  })

  it('部分缺席：缺席列落 unknown 档（global 后、他国前），不假填不隐藏', () => {
    expect(visualOrder([US, undefined, GLOBAL_SRC, CN], 'CN')).toEqual([3, 2, 1, 0])
    expect(briefRegionTier(undefined, 'CN')).toBe(2)
    expect(briefRegionTier({ scope: 'bogus', countries: ['CN'] } as never, 'CN')).toBe(2)
  })

  it('已是本国优先序时不设 order（零闪动）', () => {
    expect(briefRegionOrders([CN, GLOBAL_SRC, UNKNOWN_SRC, US], 'CN')).toBeNull()
  })
})

describe('国家码偏好链子集：手选>Cookie>GLOBAL，与 core INT-06 等价', () => {
  it('手选压 Cookie，GLOBAL 手选压一切，无偏好回 none 不定位', () => {
    expect(resolveBriefCountryPreference({ manual: 'JP', cookie: 'US' })).toEqual({
      country: 'JP',
      source: 'manual',
    })
    expect(resolveBriefCountryPreference({ manual: 'GLOBAL', cookie: 'CN' })).toEqual({
      country: null,
      source: 'global',
    })
    expect(resolveBriefCountryPreference({ cookie: 'CN' })).toEqual({
      country: 'CN',
      source: 'cookie',
    })
    expect(resolveBriefCountryPreference({ cookie: 'GLOBAL' })).toEqual({
      country: null,
      source: 'global',
    })
    expect(resolveBriefCountryPreference({})).toEqual({ country: null, source: 'none' })
    // 非法手选不阻断 Cookie（core 同口径）；非法 Cookie 回 none
    expect(resolveBriefCountryPreference({ manual: 'jpn', cookie: 'US' }).country).toBe('US')
    expect(resolveBriefCountryPreference({ cookie: 'xx1' }).country).toBeNull()
  })

  it('与 core resolvePreference 子集逐例等价（country+source）', () => {
    const cases = [
      { manual: 'JP', cookie: 'US' },
      { manual: 'GLOBAL', cookie: 'CN' },
      { cookie: 'US' },
      { cookie: 'GLOBAL' },
      { manual: 'jpn', cookie: 'GB' },
      { manual: null, cookie: null },
      {},
    ] as const
    for (const input of cases) {
      const core = resolvePreference({ ...input })
      const mine = resolveBriefCountryPreference({ ...input })
      expect(mine.country).toBe(core.country)
      expect(mine.source).toBe(core.source)
    }
  })

  it('Cookie 解析：只认本键，损坏/缺席回 null', () => {
    expect(parseBriefCountryCookie(`a=1; ${BRIEF_COUNTRY_COOKIE}=CN; b=2`)).toBe('CN')
    expect(parseBriefCountryCookie(`${BRIEF_COUNTRY_COOKIE}=GLOBAL`)).toBe('GLOBAL')
    expect(parseBriefCountryCookie('a=1; b=2')).toBeNull()
    expect(parseBriefCountryCookie('')).toBeNull()
    expect(BRIEF_COUNTRY_MANUAL_KEY.length).toBeGreaterThan(0)
  })
})

describe('data-region 属性往返与非法登记清洗', () => {
  it('合法登记 → 属性 → 解析回原登记', () => {
    const attrs = briefRegionDatasetAttrs({ scope: 'regional', countries: ['CN', 'HK'] })
    expect(attrs).toEqual({
      'data-region-scope': 'regional',
      'data-region-countries': 'CN,HK',
    })
    expect(
      parseBriefRegionDataset(attrs['data-region-scope'], attrs['data-region-countries']),
    ).toEqual({ scope: 'regional', countries: ['CN', 'HK'] })
  })

  it('region 缺席/非法 scope/非法国家码 → 不输出属性或清洗为空，不假填 global', () => {
    expect(briefRegionDatasetAttrs(undefined)).toEqual({})
    expect(briefRegionDatasetAttrs({ scope: 'bogus', countries: ['CN'] } as never)).toEqual({})
    expect(briefRegionDatasetAttrs({ scope: 'local', countries: ['cn', 'CHN'] })).toEqual({
      'data-region-scope': 'local',
      'data-region-countries': '',
    })
    expect(parseBriefRegionDataset(undefined, undefined)).toBeUndefined()
    expect(parseBriefRegionDataset('bogus', 'CN')).toBeUndefined()
  })
})

describe('源码接线断言：SSR 原序 + island 禁路 + 223/250 零扰动', () => {
  it('page 源列渲染 data-region 属性、容器挂 island、SSR 不做服务端 sort', () => {
    expect(page).toContain('briefRegionDatasetAttrs(source.region)')
    expect(page).toContain('data-brief-source-column')
    expect(page).toContain('<BriefRegionOrder')
    expect(page).toContain('id="brief-hotlist-sources"')
    // 源列 SSR 序 = 载荷序：map 直渲染，无 sort 重排公共/SEO 序
    expect(page).toContain('hotlist.sources.map((source)')
    expect(page).not.toMatch(/sources\.sort\(|sortHotlistSourcesByRegion/)
  })

  it('island 只读偏好设 order：禁语言推断/IP 定位/地区请求', () => {
    expect(island).toContain("'use client'")
    expect(island).toContain('briefRegionOrders')
    expect(island).toContain('style.order')
    for (const banned of [
      'navigator.language',
      'Accept-Language',
      '/api/geo',
      'ipSuggestion',
      'fetch(',
    ]) {
      expect(island).not.toContain(banned)
    }
  })

  it('223 折叠/徽标与 250 metadata 标记 intact', () => {
    expect(page).toContain('展开旧榜单（')
    expect(page).toContain('data-hotlist-badge={badge.tier}')
    expect(page).toContain('<details>')
    expect(page).not.toContain('<details open')
    expect(page).toContain('briefMetaDescription({')
    expect(page).toContain('briefHotlistMetaDescription({')
  })

  it('brief.ts 类型透传 region（运行时 hubGet 泛型直透，旧 api 缺席可选）', () => {
    expect(briefServer).toContain('region?: HubHotlistSourceRegion')
    expect(briefServer).toContain("hubGetWithRetry<HubHotlist>('/api/hotlist', 0)")
  })
})
