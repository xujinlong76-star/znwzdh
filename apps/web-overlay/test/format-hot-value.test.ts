/**
 * 热度口径统一守卫（58q8 巡检 ②）：
 *  - 同量级同写法：万/亿两档都是一位小数（整数省小数点），
 *    四舍五入跨档时必须进位（9999.5 万写 1 亿，不写「10000万」）；
 *  - 小数值与源站口径一致地取整（源站 toHotValue 截断到整数，
 *    展示层不再漏出「1234.9」这类源站根本没给过的小数）；
 *  - 空值口径一致：null/undefined/0/负数/NaN 一律 null（不渲染），
 *    与 API 侧 toHotValue 的「正数才有热度」同一口径，不编造数值。
 */
import { describe, expect, it } from 'vitest'
import { formatHotValue } from '../src/lib/format-hot-value'

describe('formatHotValue 统一口径', () => {
  it('万级：一位小数，整数省小数点', () => {
    expect(formatHotValue(10_000)).toBe('1万')
    expect(formatHotValue(12_345)).toBe('1.2万')
    expect(formatHotValue(11790321)).toBe('1179万')
    expect(formatHotValue(20_100)).toBe('2万')
  })

  it('亿级：一位小数，整数省小数点', () => {
    expect(formatHotValue(100_000_000)).toBe('1亿')
    expect(formatHotValue(144732460)).toBe('1.4亿')
  })

  it('四舍五入跨档必须进位：不出现「10000万」', () => {
    expect(formatHotValue(99_995_000)).toBe('9999.5万')
    expect(formatHotValue(99_999_500)).toBe('1亿')
    expect(formatHotValue(99_999_999)).toBe('1亿')
  })

  it('万以下原样整数：小数截断到整数（与源站 toHotValue 同口径）', () => {
    expect(formatHotValue(999)).toBe('999')
    expect(formatHotValue(1234.9)).toBe('1234')
    expect(formatHotValue(9999.9)).toBe('9999')
  })

  it('空值口径一致：无热度一律 null', () => {
    expect(formatHotValue(null)).toBeNull()
    expect(formatHotValue(undefined)).toBeNull()
    expect(formatHotValue(0)).toBeNull()
    expect(formatHotValue(-5)).toBeNull()
    expect(formatHotValue(Number.NaN)).toBeNull()
    expect(formatHotValue(Number.POSITIVE_INFINITY)).toBeNull()
  })
})
