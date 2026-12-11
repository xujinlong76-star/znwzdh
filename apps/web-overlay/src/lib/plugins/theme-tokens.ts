/**
 * 主题 token 分类（fullscan-1211）：主题变量不全是颜色——`--radius: 0.5rem`
 * 这类长度值此前被无条件拼成 `hsl(0.5rem)` 当色值展示（无效色值、色块透明）。
 *
 * 分类口径：值形如 HSL 三元组（`222.2 47.4% 11.2%`，可带 alpha 斜杠）才算
 * 颜色；其余（长度、字体栈、阴影等）按原始值展示，不伪装成颜色。
 */

/** HSL 三元组：三个数（后两个带 %），可选 `/ alpha`。 */
const HSL_TRIPLET = /^\s*\d+(?:\.\d+)?\s+\d+(?:\.\d+)?%\s+\d+(?:\.\d+)?%(?:\s*\/\s*(?:\d+(?:\.\d+)?%?|0?\.\d+))?\s*$/

/** 该 token 值是否是 HSL 三元组颜色。 */
export function isHslTripletToken(value: unknown): value is string {
  return typeof value === 'string' && HSL_TRIPLET.test(value)
}

export interface ThemeTokenEntry {
  key: string
  value: string
  /** 颜色 token 的 CSS 色值（hsl(...)）；非颜色为 null */
  colorCss: string | null
}

/** 把主题 tokens 归一为展示条目：颜色给色值，非颜色只给原始值。 */
export function themeTokenEntries(tokens: Record<string, unknown>): ThemeTokenEntry[] {
  return Object.entries(tokens).map(([key, raw]) => {
    const value = String(raw)
    return { key, value, colorCss: isHslTripletToken(value) ? `hsl(${value})` : null }
  })
}
