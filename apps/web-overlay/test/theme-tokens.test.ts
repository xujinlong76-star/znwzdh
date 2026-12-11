/**
 * 主题 token 分类守卫（fullscan-1211）：--radius 这类长度值不得被当颜色展示。
 */
import { describe, expect, it } from 'vitest'
import { isHslTripletToken, themeTokenEntries } from '@/lib/plugins/theme-tokens'

describe('isHslTripletToken', () => {
  it('HSL 三元组（含 alpha）是颜色', () => {
    expect(isHslTripletToken('222.2 47.4% 11.2%')).toBe(true)
    expect(isHslTripletToken('0 0% 100% / 0.5')).toBe(true)
  })

  it('长度/字体/阴影不是颜色', () => {
    expect(isHslTripletToken('0.5rem')).toBe(false)
    expect(isHslTripletToken('16px')).toBe(false)
    expect(isHslTripletToken('Inter, sans-serif')).toBe(false)
    expect(isHslTripletToken('0 1px 2px rgb(0 0 0 / 0.1)')).toBe(false)
    expect(isHslTripletToken(42)).toBe(false)
  })
})

describe('themeTokenEntries', () => {
  it('颜色给 hsl()，--radius 只给原始值', () => {
    const entries = themeTokenEntries({ '--primary': '222.2 47.4% 11.2%', '--radius': '0.5rem' })
    expect(entries).toEqual([
      { key: '--primary', value: '222.2 47.4% 11.2%', colorCss: 'hsl(222.2 47.4% 11.2%)' },
      { key: '--radius', value: '0.5rem', colorCss: null },
    ])
  })
})
