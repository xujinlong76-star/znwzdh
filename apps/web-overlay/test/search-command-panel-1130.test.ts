/**
 * 搜索面板重构（search-command-panel-1130）：`>` 命令模式 + 即输即算。
 *
 * 只测纯函数：命令列表构建（全量 31 条：DIY 4 操作 + 4 预设 + 快捷操作 4 项
 * + 极速工具 19 个）、单字回退过滤、预设英文后缀剥离、8 类意图回归矩阵
 * 与边界。键盘流（Tab / `>` / Backspace / Esc 分级）与面板高度走真机验证，
 * 不在这里模拟。
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { parseSpeculativeIntent } from '@/lib/speculative'
import { parseTechComparisonQuery } from '@/lib/comparison'
import { ZERO_RTT_TOOLS, buildPaletteActions, matchPaletteActions } from '@/lib/palette-actions'
import { BUILTIN_DIY_PRESETS } from '@/lib/modular/diy-presets'
import { matchDiyPaletteActions } from '@/lib/modular/diy-palette-actions'
import { ensurePinyinLoaded } from '@/lib/palette-pinyin'
import { stripPresetEnglishSuffix } from '@/components/search/searchPanel.types'
import {
  buildAllDiyCommandItems,
  filterCommandItems,
  mapCommandItems,
} from '@/components/search/SearchCommandPanel'
import type { CommandPaletteItem } from '@/components/search/searchPanel.types'

const OPTS = { isDark: false, elderOn: false, densityLabel: '舒适' }

/** `>` 空过滤词时的全量命令列表（与面板 commandItems 的 fullCommandItems 同构）。 */
function fullCommandItems(): CommandPaletteItem[] {
  return [
    ...buildAllDiyCommandItems(BUILTIN_DIY_PRESETS, {}),
    ...mapCommandItems({
      actions: buildPaletteActions(OPTS),
      diyItems: [],
      tools: ZERO_RTT_TOOLS,
    }),
  ]
}

describe('stripPresetEnglishSuffix', () => {
  it('去掉预设名末尾括号里的英文后缀，中文名与 emoji 不动', () => {
    expect(stripPresetEnglishSuffix('⚡ 极客高密终端 (Geek High-Density)')).toBe('⚡ 极客高密终端')
    expect(stripPresetEnglishSuffix('🧭 均衡标准工作台 (Balanced Hub)')).toBe('🧭 均衡标准工作台')
    expect(stripPresetEnglishSuffix('🎨 沉浸视觉画廊 (Visual Gallery)')).toBe('🎨 沉浸视觉画廊')
    expect(stripPresetEnglishSuffix('🧘 极简专注流 (Zen Focus)')).toBe('🧘 极简专注流')
  })

  it('无括号后缀的名字原样返回', () => {
    expect(stripPresetEnglishSuffix('极简专注流')).toBe('极简专注流')
    expect(stripPresetEnglishSuffix('')).toBe('')
  })
})

describe('buildAllDiyCommandItems', () => {
  it('空过滤词的 DIY 全量：4 操作 + 4 预设，预设标题无英文后缀', () => {
    const items = buildAllDiyCommandItems(BUILTIN_DIY_PRESETS, {})
    expect(items).toHaveLength(8)
    expect(items.filter((i) => i.group === 'preset').map((i) => i.title)).toEqual([
      '⚡ 极客高密终端',
      '🧭 均衡标准工作台',
      '🎨 沉浸视觉画廊',
      '🧘 极简专注流',
    ])
    expect(items.filter((i) => i.group === 'diy').map((i) => i.id)).toEqual([
      'command-diy-edit',
      'command-diy-share',
      'command-diy-import',
      'command-diy-reset',
    ])
  })
})

describe('mapCommandItems', () => {
  it('空过滤词全量：DIY 0（走 buildAllDiyCommandItems）+ 系统 4 + 工具 19，分组顺序 preset → diy → system → tool', () => {
    const items = mapCommandItems({
      actions: buildPaletteActions(OPTS),
      diyItems: [],
      tools: ZERO_RTT_TOOLS,
    })
    expect(items).toHaveLength(23)
    expect(items.filter((i) => i.group === 'system')).toHaveLength(4)
    expect(items.filter((i) => i.group === 'tool')).toHaveLength(19)
    const firstSystem = items.findIndex((i) => i.group === 'system')
    const firstTool = items.findIndex((i) => i.group === 'tool')
    expect(firstSystem).toBeLessThan(firstTool)
  })

  it('匹配到的预设行去掉「应用预设：」前缀与英文后缀', () => {
    const matched = matchDiyPaletteActions('极简', BUILTIN_DIY_PRESETS, {})
    expect(matched).toHaveLength(1)
    const items = mapCommandItems({ actions: [], diyItems: matched, tools: [] })
    const preset = items.find((i) => i.group === 'preset')
    expect(preset?.title).toBe('🧘 极简专注流')
    expect(preset?.title).not.toContain('Zen Focus')
    expect(preset?.title).not.toContain('应用预设')
  })

  it('「预设」一词仍列出全部 4 个预设（旧行为保留）', () => {
    const matched = matchDiyPaletteActions('预设', BUILTIN_DIY_PRESETS, {})
    expect(matched).toHaveLength(4)
    expect(matched.every((m) => m.actionId === 'preset')).toBe(true)
  })

  it('拉丁名「zen」只命中 Zen Focus 预设', () => {
    const matched = matchDiyPaletteActions('zen', BUILTIN_DIY_PRESETS, {})
    expect(matched).toHaveLength(1)
    expect(matched[0]!.presetId).toBe('zen-focus')
  })
})

describe('filterCommandItems（单字回退过滤）与 ≥2 字真实路径', () => {
  // 拼音通道要 pinyin-pro 动态加载后才打开（面板 effect 同款加载）；
  // 未加载时拼音断言会静默落空，所以这里先显式加载一次。
  beforeAll(async () => {
    await ensurePinyinLoaded()
  })

  it('全量 31 条：DIY 8 + 系统 4 + 工具 19', () => {
    expect(fullCommandItems()).toHaveLength(31)
  })

  it('「深色」命中主题切换（子串匹配标题）', () => {
    const items = filterCommandItems(fullCommandItems(), '深色')
    expect(items.some((i) => i.id === 'command-action-theme')).toBe(true)
  })

  it('「极简」命中极简预设', () => {
    const items = filterCommandItems(fullCommandItems(), '极简')
    expect(items.some((i) => i.group === 'preset' && i.title.includes('极简'))).toBe(true)
  })

  it('≥2 字走面板真实路径：>极简 与 >zen 命中、>jijian 与 >as 不命中', () => {
    // 改写原因（2026-11-30 复核 ISSUES-4，R7）：旧断言用 filterCommandItems 测
    // 'jijian'，但面板只在过滤词为 1 字时调用 filterCommandItems；≥2 字走
    // matchDiyPaletteActions / matchPaletteActions（search-palette.tsx
    // commandItems）。预设名在 ≥2 字路径只按字面子串匹配、无拼音通道，这是
    // 已知非阻塞局限，不要为让 >jijian 通过而改匹配逻辑。`>as` 不命中是因
    // 命令标签是「深色」不是「暗色」，as 既非子串也非其拼音。
    expect(matchDiyPaletteActions('极简', BUILTIN_DIY_PRESETS, {}).some((m) => m.presetId === 'zen-focus')).toBe(true)
    expect(matchDiyPaletteActions('zen', BUILTIN_DIY_PRESETS, {}).some((m) => m.presetId === 'zen-focus')).toBe(true)
    expect(matchDiyPaletteActions('jijian', BUILTIN_DIY_PRESETS, {})).toEqual([])
    expect(matchPaletteActions('as', OPTS).some((a) => a.id === 'theme')).toBe(false)
  })

  it('无匹配的过滤词返回空列表（面板显示「没有匹配的命令」）', () => {
    expect(filterCommandItems(fullCommandItems(), 'zzz')).toEqual([])
  })
})

describe('即输即算 8 类意图回归矩阵', () => {
  const typeOf = (input: string) => parseSpeculativeIntent(input)?.type

  it('正则：/^[a-z0-9_-]+$/i 走 regex', () => {
    expect(typeOf('/^[a-z0-9_-]+$/i')).toBe('regex')
  })

  it('色值：#3b82f6 走 color', () => {
    expect(typeOf('#3b82f6')).toBe('color')
  })

  it('编解码：@b64 Hello 走 base64_encode（此前是死 chip）', () => {
    const res = parseSpeculativeIntent('@b64 Hello')
    expect(res?.type).toBe('base64_encode')
    expect(res?.previewValue).toBe('SGVsbG8=')
  })

  it('编解码：b64e: NavHub 冒号后空格须剥离（回归：曾编出带前导空格的结果）', () => {
    const res = parseSpeculativeIntent('b64e: NavHub')
    expect(res?.type).toBe('base64_encode')
    expect(res?.previewValue).toBe('TmF2SHVi')
  })

  it('编解码：b64: TmF2SHVi 走 base64_decode', () => {
    const res = parseSpeculativeIntent('b64: TmF2SHVi')
    expect(res?.type).toBe('base64_decode')
    expect(res?.previewValue).toBe('NavHub')
  })

  it('对比：react vs vue 走 parseTechComparisonQuery', () => {
    const matrix = parseTechComparisonQuery('react vs vue')
    expect(matrix).not.toBeNull()
    expect(matrix!.itemA.name.toLowerCase()).toContain('react')
    expect(matrix!.itemB.name.toLowerCase()).toContain('vue')
  })

  it('时间戳：now 走 timestamp（此前是死 chip）', () => {
    expect(typeOf('now')).toBe('timestamp')
  })

  it('状态码：418 走 http_status', () => {
    expect(typeOf('418')).toBe('http_status')
  })

  it('版本：semver: ^1.2.0 vs 1.4.0 走 semver', () => {
    expect(typeOf('semver: ^1.2.0 vs 1.4.0')).toBe('semver')
  })

  it('计算器：2^10 * 8 走 math，^ 右结合、无 eval', () => {
    const res = parseSpeculativeIntent('2^10 * 8')
    expect(res?.type).toBe('math')
    expect(res?.previewValue).toBe('8192')
    expect(parseSpeculativeIntent('2^10*8')?.previewValue).toBe('8192')
  })
})

describe('即输即算边界', () => {
  it('#3b82f6 走色值，#前端 不走色值', () => {
    expect(parseSpeculativeIntent('#3b82f6')?.type).toBe('color')
    expect(parseSpeculativeIntent('#前端')?.type).not.toBe('color')
  })

  it('404 走状态码，1700000000 走时间戳', () => {
    expect(parseSpeculativeIntent('404')?.type).toBe('http_status')
    expect(parseSpeculativeIntent('1700000000')?.type).toBe('timestamp')
  })

  it('纯数字不触发计算器', () => {
    expect(parseSpeculativeIntent('12345')?.type).not.toBe('math')
    expect(parseSpeculativeIntent('418')?.type).not.toBe('math')
  })
})
