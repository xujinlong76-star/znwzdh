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


describe("isValidThemeTokenValue 运行时复验（A17）", () => {
  it("--radius 只认 0..2rem，hsl() 包裹的坏值拒绝", async () => {
    const { isValidThemeTokenValue } = await import("@/lib/plugins/plugin-manifest");
    expect(isValidThemeTokenValue("--radius", "0.5rem")).toBe(true);
    expect(isValidThemeTokenValue("--radius", "hsl(0.5rem)")).toBe(false);
    expect(isValidThemeTokenValue("--radius", "3rem")).toBe(false);
    expect(isValidThemeTokenValue("--radius", "8px")).toBe(false);
  });

  it("颜色变量只认 HSL 三段式，未知变量拒绝", async () => {
    const { isValidThemeTokenValue } = await import("@/lib/plugins/plugin-manifest");
    expect(isValidThemeTokenValue("--primary", "262 83% 58%")).toBe(true);
    expect(isValidThemeTokenValue("--primary", "hsl(262 83% 58%)")).toBe(false);
    expect(isValidThemeTokenValue("--evil", "262 83% 58%")).toBe(false);
  });
});
