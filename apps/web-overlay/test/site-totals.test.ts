/**
 * 站点总数口径（P0-③）：/api/stats 是唯一事实源，active = sites - broken - pending。
 */
import { describe, expect, it } from 'vitest'
import { lastPageCount, siteTotalsFromStats } from '../src/lib/site-totals'

describe('siteTotalsFromStats', () => {
  it('实测口径：全库 4851（在架 4833 · 待修复 18 · 待审核 0）', () => {
    expect(siteTotalsFromStats({ sites: 4851, broken: 18, pending: 0 })).toEqual({
      total: 4851,
      active: 4833,
      broken: 18,
      pending: 0,
    })
  })

  it('broken/pending 缺失时按 0 计', () => {
    expect(siteTotalsFromStats({ sites: 128 })).toEqual({ total: 128, active: 128, broken: 0, pending: 0 })
  })

  it('在架数钳制在 0，不出负数', () => {
    expect(siteTotalsFromStats({ sites: 5, broken: 4, pending: 3 })?.active).toBe(0)
  })

  it('sites 缺失/脏值/负数时返回 null，调用方降级、不编数', () => {
    for (const bad of [null, undefined, {}, { sites: '4851' }, { sites: Number.NaN }, { sites: -1 }]) {
      expect(siteTotalsFromStats(bad as never)).toBeNull()
    }
  })
})

describe('lastPageCount', () => {
  it('4833 站、每页 60：最后一页 33 条（81 页）', () => {
    expect(lastPageCount(4833, 60)).toBe(33)
  })

  it('整除时最后一页为整页', () => {
    expect(lastPageCount(4860, 60)).toBe(60)
  })

  it('0 站返回 0', () => {
    expect(lastPageCount(0, 60)).toBe(0)
  })
})
