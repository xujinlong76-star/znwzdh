/**
 * migrateDisplayConfig 单测（规格 7 断言）。
 *
 * 覆盖：legacyMatrix 中英文双键 + '  ${EN.toUpperCase()}  ' 带空格大写键、
 * 异常输入 it.each 14 项、isInherentCompact 边界、V2 透传幂等、
 * 非法枚举只回退异常项、compact_bar 特殊保护。
 *
 * 行为变化注释（研究报告 §5.3）：directory 迁移后丢简介/域名行——
 * 迁移本身保留 fields 全 true，丢失发生在 resolver 层（directory 的
 * descLines/maxTags 均为 0），见 display-mode.resolver.test.ts；
 * minimal 从药丸流变 directory×glow/compact（见 legacyMatrix）；
 * magazine 简介 2→3 行是 resolver 的 editorial descLines=3，此处只定骨架。
 */
import { describe, it, expect } from 'vitest'
import { migrateDisplayConfig, isInherentCompact } from '../src/display-mode/migrate.ts'
import {
  DEFAULT_DISPLAY_CONFIG,
  type DisplayConfigV2,
} from '../src/display-mode/types.ts'

/** [输入键, layout, surface, density]：三套键（kebab / 蛇形 / 中文）+ 别名。 */
const LEGACY_MATRIX: Array<[string, DisplayConfigV2['layout'], DisplayConfigV2['surface'], DisplayConfigV2['density']]> = [
  // 真实 kebab id
  ['standard', 'card', 'minimal', 'standard'],
  ['bento', 'card', 'glow', 'standard'],
  ['glass-dock', 'launchpad', 'frosted', 'standard'],
  ['icon-wall', 'launchpad', 'minimal', 'standard'],
  ['list', 'list', 'minimal', 'standard'],
  ['compact', 'list', 'minimal', 'compact'],
  ['terminal', 'list', 'terminal', 'compact'],
  ['directory', 'directory', 'minimal', 'standard'],
  ['minimal', 'directory', 'glow', 'compact'],
  ['magazine', 'editorial', 'terminal', 'relaxed'],
  ['rich', 'editorial', 'glow', 'relaxed'],
  // 规格蛇形英文键
  ['standard_card', 'card', 'minimal', 'standard'],
  ['dynamic_tile', 'card', 'glow', 'standard'],
  ['frosted_grid', 'launchpad', 'frosted', 'standard'],
  ['icon_launchpad', 'launchpad', 'minimal', 'standard'],
  ['geek_list', 'list', 'minimal', 'standard'],
  ['compact_bar', 'list', 'minimal', 'compact'],
  ['terminal_index', 'list', 'terminal', 'compact'],
  ['bookmark_dir', 'directory', 'minimal', 'standard'],
  ['speed_capsule', 'directory', 'glow', 'compact'],
  ['gallery', 'editorial', 'glow', 'relaxed'],
  // 中文名
  ['标准卡片', 'card', 'minimal', 'standard'],
  ['灵动磁贴', 'card', 'glow', 'standard'],
  ['磨砂晶格', 'launchpad', 'frosted', 'standard'],
  ['图标启动台', 'launchpad', 'minimal', 'standard'],
  ['极客清单', 'list', 'minimal', 'standard'],
  ['紧凑条形', 'list', 'minimal', 'compact'],
  ['终端索引', 'list', 'terminal', 'compact'],
  ['书签目录', 'directory', 'minimal', 'standard'],
  ['极速胶囊', 'directory', 'glow', 'compact'],
  ['杂志社论', 'editorial', 'terminal', 'relaxed'],
  ['视觉画廊', 'editorial', 'glow', 'relaxed'],
  // 带空格的大写键：先 trim 再 lower，缺一不可
  ['  STANDARD_CARD  ', 'card', 'minimal', 'standard'],
  ['  COMPACT_BAR  ', 'list', 'minimal', 'compact'],
  ['  GALLERY  ', 'editorial', 'glow', 'relaxed'],
  ['  DYNAMIC_TILE  ', 'card', 'glow', 'standard'],
  ['  STANDARD  ', 'card', 'minimal', 'standard'],
  // 历史别名 mini-chip → minimal
  ['mini-chip', 'directory', 'glow', 'compact'],
]

describe('migrateDisplayConfig: legacy string keys', () => {
  it.each(LEGACY_MATRIX)('migrates %s → %s × %s / %s', (key, layout, surface, density) => {
    expect(migrateDisplayConfig(key)).toEqual({
      version: 2,
      layout,
      surface,
      density,
      fields: { showDesc: true, showTags: true, showHealth: true },
    })
  })
})

describe('migrateDisplayConfig: legacy object', () => {
  it('accepts {style, density, fields} with three key sets', () => {
    expect(
      migrateDisplayConfig({ style: 'compact_bar', density: 'standard', showDesc: false, showTags: false, showHealth: false }),
    ).toEqual({
      version: 2,
      layout: 'list',
      surface: 'minimal',
      density: 'compact',
      fields: { showDesc: false, showTags: false, showHealth: false },
    })
    expect(migrateDisplayConfig({ style: '极客清单' })).toEqual({
      version: 2,
      layout: 'list',
      surface: 'minimal',
      density: 'standard',
      fields: { showDesc: true, showTags: true, showHealth: true },
    })
    expect(migrateDisplayConfig({ style: 'standard_card', density: 'relaxed' })).toEqual({
      version: 2,
      layout: 'card',
      surface: 'minimal',
      density: 'relaxed',
      fields: { showDesc: true, showTags: true, showHealth: true },
    })
  })

  it('preserves legal density/fields when the style itself is unknown', () => {
    expect(migrateDisplayConfig({ style: 'nope', density: 'relaxed', showDesc: false })).toEqual({
      version: 2,
      layout: 'card',
      surface: 'minimal',
      density: 'relaxed',
      fields: { showDesc: false, showTags: true, showHealth: true },
    })
  })

  it('falls back per-item for non-boolean field values', () => {
    expect(
      migrateDisplayConfig({ style: 'standard', showDesc: 'yes', showTags: 1, showHealth: null }),
    ).toEqual({
      version: 2,
      layout: 'card',
      surface: 'minimal',
      density: 'standard',
      fields: { showDesc: true, showTags: true, showHealth: true },
    })
  })
})

describe('migrateDisplayConfig: density aliases', () => {
  it.each([
    ['compact', 'compact'],
    ['紧凑', 'compact'],
    ['dense', 'compact'],
    ['standard', 'standard'],
    ['normal', 'standard'],
    ['标准', 'standard'],
    ['comfortable', 'standard'],
    ['relaxed', 'relaxed'],
    ['loose', 'relaxed'],
    ['LOOSE', 'relaxed'],
    ['宽松', 'relaxed'],
    ['spacious', 'relaxed'],
    // 'minimal' 作密度值时 → relaxed（存储层 cardDensity 'minimal' 映射到
    // UI spacious）；作风格键时才是极速胶囊——两个命名空间分开查表。
    ['minimal', 'relaxed'],
  ] as Array<[string, DisplayConfigV2['density']]>)(
    'density alias %s → %s',
    (density, expected) => {
      expect(migrateDisplayConfig({ style: 'standard', density })).toEqual({
        version: 2,
        layout: 'card',
        surface: 'minimal',
        density: expected,
        fields: { showDesc: true, showTags: true, showHealth: true },
      })
    },
  )

  it('unknown or non-string density falls back to the style default', () => {
    expect(migrateDisplayConfig({ style: 'standard', density: 'bogus' }).density).toBe('standard')
    expect(migrateDisplayConfig({ style: 'standard', density: 123 }).density).toBe('standard')
    expect(migrateDisplayConfig({ style: 'magazine', density: 'bogus' }).density).toBe('relaxed')
  })
})

describe('isInherentCompact boundaries', () => {
  it.each([
    ['COMPACT_BAR', true],
    ['  Compact_Bar  ', true],
    ['紧凑条形', true],
    ['compact', true],
    ['standard', false],
    ['mini-chip', false],
    ['  STANDARD  ', false],
  ] as Array<[unknown, boolean]>)('isInherentCompact(%s) → %s', (key, expected) => {
    expect(isInherentCompact(key)).toBe(expected)
  })

  it('returns false for non-string keys', () => {
    expect(isInherentCompact(123)).toBe(false)
    expect(isInherentCompact(null)).toBe(false)
    expect(isInherentCompact(undefined)).toBe(false)
    expect(isInherentCompact('')).toBe(false)
  })

  it('compact_bar keeps compact for standard/normal/missing density', () => {
    expect(migrateDisplayConfig({ style: 'COMPACT_BAR', density: 'standard' }).density).toBe('compact')
    expect(migrateDisplayConfig({ style: '紧凑条形', density: 'normal' }).density).toBe('compact')
    expect(migrateDisplayConfig({ style: '  Compact_Bar  ' }).density).toBe('compact')
    expect(migrateDisplayConfig('compact_bar').density).toBe('compact')
  })

  it('compact_bar honors an explicit relaxed density', () => {
    expect(migrateDisplayConfig({ style: 'compact_bar', density: 'relaxed' }).density).toBe('relaxed')
    expect(migrateDisplayConfig({ style: 'compact_bar', density: '宽松' }).density).toBe('relaxed')
    expect(migrateDisplayConfig({ style: 'compact_bar', density: 'LOOSE' }).density).toBe('relaxed')
    // 显式紧凑仍出 compact（与缺省一致，但走的是显式分支）
    expect(migrateDisplayConfig({ style: 'compact_bar', density: '紧凑' }).density).toBe('compact')
  })

  it('non-compact styles honor an explicit legal density', () => {
    expect(migrateDisplayConfig({ style: 'minimal', density: 'standard' }).density).toBe('standard')
    expect(migrateDisplayConfig({ style: 'magazine', density: 'compact' }).density).toBe('compact')
  })
})

describe('migrateDisplayConfig: V2 passthrough', () => {
  const v2: DisplayConfigV2 = {
    version: 2,
    layout: 'editorial',
    surface: 'glow',
    density: 'relaxed',
    fields: { showDesc: false, showTags: true, showHealth: false },
  }

  it('passes a V2 object through unchanged', () => {
    expect(migrateDisplayConfig(v2)).toEqual(v2)
    expect(migrateDisplayConfig(v2)).not.toBe(v2)
  })

  it('is idempotent', () => {
    expect(migrateDisplayConfig(migrateDisplayConfig(v2))).toEqual(v2)
    expect(migrateDisplayConfig(migrateDisplayConfig('compact_bar'))).toEqual(
      migrateDisplayConfig('compact_bar'),
    )
  })

  it('falls back per-item for illegal enums, keeping legal items', () => {
    expect(
      migrateDisplayConfig({
        version: 2,
        layout: 'unknown_layout',
        surface: 'glow',
        density: '宽松',
        fields: { showDesc: false },
      }),
    ).toEqual({
      version: 2,
      layout: 'card',
      surface: 'glow',
      density: 'relaxed',
      fields: { showDesc: false, showTags: true, showHealth: true },
    })
  })

  it('falls back for non-string enums and non-object fields', () => {
    expect(migrateDisplayConfig({ version: 2, layout: 123, surface: 42, density: 99, fields: 'nope' })).toEqual(
      DEFAULT_DISPLAY_CONFIG,
    )
    expect(migrateDisplayConfig({ version: 2, layout: 'list', fields: null })).toEqual({
      version: 2,
      layout: 'list',
      surface: 'minimal',
      density: 'standard',
      fields: { showDesc: true, showTags: true, showHealth: true },
    })
  })

  it('does not mutate its input', () => {
    const frozen = Object.freeze({
      version: 2,
      layout: 'list',
      surface: 'terminal',
      density: 'compact',
      fields: Object.freeze({ showDesc: true, showTags: false, showHealth: true }),
    })
    expect(() => migrateDisplayConfig(frozen)).not.toThrow()
    expect(migrateDisplayConfig(frozen)).toEqual(frozen)
  })
})

describe('migrateDisplayConfig: invalid inputs', () => {
  it.each([
    null,
    undefined,
    0,
    42,
    '',
    '   ',
    'unknown_style',
    '未知风格',
    true,
    [],
    {},
    { style: 123 },
    { style: null },
    { style: 'unknown' },
  ])('invalid input %s → default config', (input) => {
    expect(migrateDisplayConfig(input)).toEqual(DEFAULT_DISPLAY_CONFIG)
    expect(migrateDisplayConfig(input)).not.toBe(DEFAULT_DISPLAY_CONFIG)
  })
})
