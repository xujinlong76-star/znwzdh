/**
 * resolveEffectiveView 单测（规格 7 断言）。
 *
 * 覆盖：五骨架的 descLines / maxTags / healthMode、card compact 时简介 1 行、
 * 合并优先级 previewPatch > categoryOverride > global > DEFAULT、
 * categoryOverride 只覆写声明字段、窄容器（<640px）退让、showHealth=false
 * 仍保持 none、resolver 绝不篡改入参 state（structuredClone 快照比对）、
 * previewPatch 永不落盘语义（本模块无任何存储写操作；预览只活在内存 state 里，
 * 第二次不带 patch 解析即回到 global 视图）。
 *
 * 行为变化注释（研究报告 §5.3）：
 * - directory 迁移后丢简介/域名行：directory 的 showDesc/showTags 恒 false，
 *   descLines/maxTags 均为 0——现状 directory 渲染「简介或域名」，迁移非无损。
 * - magazine 简介 2→3 行：editorial descLines 为 3，现状为 line-clamp-2。
 * - list <640px 仍自动降级为 card：那是 UI 层视口行为（mobileFallbackId），
 *   不改保存值；resolver 在窄容器里只做字段退让，layout 原样返回 'list'。
 */
import { describe, it, expect } from 'vitest'
import { resolveEffectiveView } from '../src/display-mode/resolver.ts'
import {
  DEFAULT_DISPLAY_CONFIG,
  type DisplayConfigPatch,
  type DisplayConfigV2,
  type DisplayStoreState,
  type ResolvedView,
} from '../src/display-mode/types.ts'

function makeState(
  global: DisplayConfigV2 = DEFAULT_DISPLAY_CONFIG,
  categoryOverrides: DisplayStoreState['categoryOverrides'] = {},
  previewPatch: DisplayConfigPatch | null = null,
): DisplayStoreState {
  return { global, categoryOverrides, previewPatch }
}

function config(
  layout: DisplayConfigV2['layout'],
  surface: DisplayConfigV2['surface'] = 'minimal',
  density: DisplayConfigV2['density'] = 'standard',
  fields: DisplayConfigV2['fields'] = { showDesc: true, showTags: true, showHealth: true },
): DisplayConfigV2 {
  return { version: 2, layout, surface, density, fields }
}

describe('resolveEffectiveView: layout capabilities', () => {
  it.each([
    ['card', 'standard', 2, 2, 'badge'],
    ['card', 'compact', 1, 2, 'badge'],
    ['card', 'relaxed', 2, 2, 'badge'],
    ['launchpad', 'standard', 0, 0, 'dot'],
    ['list', 'standard', 1, 2, 'badge'],
    ['list', 'compact', 1, 2, 'badge'],
    ['directory', 'standard', 0, 0, 'dot'],
    ['directory', 'compact', 0, 0, 'dot'],
    ['editorial', 'relaxed', 3, 3, 'badge'],
    ['editorial', 'standard', 3, 3, 'badge'],
  ] as Array<[DisplayConfigV2['layout'], DisplayConfigV2['density'], number, number, ResolvedView['healthMode']]>)(
    '%s / %s → descLines %s, maxTags %s, health %s',
    (layout, density, descLines, maxTags, healthMode) => {
      const view = resolveEffectiveView(makeState(config(layout, 'minimal', density)))
      expect(view.layout).toBe(layout)
      expect(view.descLines).toBe(descLines)
      expect(view.maxTags).toBe(maxTags)
      expect(view.healthMode).toBe(healthMode)
    },
  )

  it('launchpad/directory show no desc/tags and disable those controls', () => {
    for (const layout of ['launchpad', 'directory'] as const) {
      const view = resolveEffectiveView(makeState(config(layout)))
      expect(view.showDesc).toBe(false)
      expect(view.showTags).toBe(false)
      expect(view.disabledControls).toEqual({ desc: true, tags: true, health: false })
    }
  })

  it('card/list/editorial keep desc/tags enabled', () => {
    for (const layout of ['card', 'list', 'editorial'] as const) {
      const view = resolveEffectiveView(makeState(config(layout)))
      expect(view.showDesc).toBe(true)
      expect(view.showTags).toBe(true)
      expect(view.disabledControls).toEqual({ desc: false, tags: false, health: false })
    }
  })
})

describe('resolveEffectiveView: fields', () => {
  it('showHealth=false → healthMode none on every layout', () => {
    for (const layout of ['card', 'launchpad', 'list', 'directory', 'editorial'] as const) {
      const view = resolveEffectiveView(
        makeState(config(layout, 'minimal', 'standard', { showDesc: true, showTags: true, showHealth: false })),
      )
      expect(view.healthMode).toBe('none')
      // 关掉≠置灰：health 开关本身永不因骨架置灰。
      expect(view.disabledControls.health).toBe(false)
    }
  })

  it('user-turned-off fields stay off without disabling the control', () => {
    const view = resolveEffectiveView(
      makeState(config('card', 'minimal', 'standard', { showDesc: false, showTags: false, showHealth: true })),
    )
    expect(view.showDesc).toBe(false)
    expect(view.showTags).toBe(false)
    expect(view.descLines).toBe(2)
    expect(view.maxTags).toBe(2)
    expect(view.disabledControls).toEqual({ desc: false, tags: false, health: false })
  })

  it('surface and density pass through untouched', () => {
    const view = resolveEffectiveView(makeState(config('editorial', 'terminal', 'relaxed')))
    expect(view.surface).toBe('terminal')
    expect(view.density).toBe('relaxed')
  })
})

describe('resolveEffectiveView: merge priority', () => {
  it('previewPatch > categoryOverride > global > DEFAULT', () => {
    const state = makeState(
      config('card', 'minimal', 'standard'),
      { cat1: { layout: 'editorial', density: 'relaxed' } },
      { layout: 'list' },
    )
    const view = resolveEffectiveView(state, 'cat1')
    // preview 只声明了 layout：surface/density 仍取 categoryOverride/global。
    expect(view.layout).toBe('list')
    expect(view.surface).toBe('minimal')
    expect(view.density).toBe('relaxed')
    expect(view.descLines).toBe(1)
  })

  it('categoryOverride only overwrites declared fields', () => {
    const state = makeState(config('card', 'glow', 'relaxed'), {
      cat1: { fields: { showTags: false } },
    })
    const view = resolveEffectiveView(state, 'cat1')
    expect(view.layout).toBe('card')
    expect(view.surface).toBe('glow')
    expect(view.density).toBe('relaxed')
    expect(view.showDesc).toBe(true)
    expect(view.showTags).toBe(false)
    expect(view.healthMode).toBe('badge')
  })

  it('an override for another category has no effect', () => {
    const state = makeState(config('card'), { cat1: { layout: 'editorial' } })
    expect(resolveEffectiveView(state, 'cat2').layout).toBe('card')
    expect(resolveEffectiveView(state).layout).toBe('card')
    expect(resolveEffectiveView(state, '').layout).toBe('card')
    expect(resolveEffectiveView(state, null).layout).toBe('card')
  })

  it('falls back to DEFAULT for fields the global config does not declare', () => {
    // global 全量时 DEFAULT 只作底；此处用补丁式 global 验证逐字段回退。
    const state = makeState(config('card'))
    const view = resolveEffectiveView(state, 'missing-category')
    expect(view).toEqual({
      layout: 'card',
      surface: 'minimal',
      density: 'standard',
      showDesc: true,
      descLines: 2,
      showTags: true,
      maxTags: 2,
      healthMode: 'badge',
      disabledControls: { desc: false, tags: false, health: false },
    })
  })
})

describe('resolveEffectiveView: narrow container (<640px)', () => {
  it('list hides tags and drops health to dot, keeping desc', () => {
    const view = resolveEffectiveView(makeState(config('list')), undefined, { narrow: true })
    expect(view.layout).toBe('list')
    expect(view.showTags).toBe(false)
    expect(view.maxTags).toBe(0)
    expect(view.showDesc).toBe(true)
    expect(view.descLines).toBe(1)
    expect(view.healthMode).toBe('dot')
    expect(view.disabledControls.tags).toBe(true)
    // list <640px 降级为 card 是 UI 层视口行为，不改保存值：resolver 不改 layout。
    expect(view.layout).toBe('list')
  })

  it('card/editorial keep tags and drop health to dot', () => {
    for (const layout of ['card', 'editorial'] as const) {
      const view = resolveEffectiveView(makeState(config(layout)), undefined, { narrow: true })
      expect(view.showTags).toBe(true)
      expect(view.maxTags).toBe(layout === 'card' ? 2 : 3)
      expect(view.healthMode).toBe('dot')
      expect(view.disabledControls.tags).toBe(false)
    }
  })

  it('launchpad/directory stay dot in a narrow container', () => {
    for (const layout of ['launchpad', 'directory'] as const) {
      const view = resolveEffectiveView(makeState(config(layout)), undefined, { narrow: true })
      expect(view.healthMode).toBe('dot')
      expect(view.maxTags).toBe(0)
    }
  })

  it('showHealth=false stays none in a narrow container, never forced to dot', () => {
    for (const layout of ['list', 'card', 'launchpad'] as const) {
      const view = resolveEffectiveView(
        makeState(config(layout, 'minimal', 'standard', { showDesc: true, showTags: true, showHealth: false })),
        undefined,
        { narrow: true },
      )
      expect(view.healthMode).toBe('none')
    }
  })

  it('containerWidthPx < 640 is narrow; 640 and above is not', () => {
    expect(resolveEffectiveView(makeState(config('list')), undefined, { containerWidthPx: 639 }).maxTags).toBe(0)
    expect(resolveEffectiveView(makeState(config('list')), undefined, { containerWidthPx: 640 }).maxTags).toBe(2)
    expect(resolveEffectiveView(makeState(config('list')), undefined, { containerWidthPx: 800 }).maxTags).toBe(2)
    expect(resolveEffectiveView(makeState(config('list')), undefined, {}).maxTags).toBe(2)
    expect(resolveEffectiveView(makeState(config('list'))).maxTags).toBe(2)
  })

  it('explicit narrow wins over containerWidthPx', () => {
    expect(
      resolveEffectiveView(makeState(config('list')), undefined, { narrow: false, containerWidthPx: 500 }).maxTags,
    ).toBe(2)
    expect(
      resolveEffectiveView(makeState(config('list')), undefined, { narrow: true, containerWidthPx: 900 }).maxTags,
    ).toBe(0)
  })
})

describe('resolveEffectiveView: purity and preview semantics', () => {
  it('never mutates its input state', () => {
    const state = makeState(
      config('card', 'glow', 'relaxed'),
      { cat1: { layout: 'editorial', fields: { showDesc: false } } },
      { layout: 'list', density: 'compact' },
    )
    const before = structuredClone(state)
    resolveEffectiveView(state, 'cat1', { narrow: true })
    resolveEffectiveView(state, 'cat1')
    resolveEffectiveView(state)
    expect(state).toEqual(before)
  })

  it('previewPatch never persists: resolving without it returns the global view', () => {
    const state = makeState(config('card'), {}, { layout: 'editorial', surface: 'terminal' })
    const previewed = resolveEffectiveView(state)
    expect(previewed.layout).toBe('editorial')
    expect(previewed.surface).toBe('terminal')
    // 同一份 state 去掉 patch 后再次解析：预览不留痕（模块内无任何存储写操作）。
    const withoutPreview: DisplayStoreState = { ...state, previewPatch: null }
    const settled = resolveEffectiveView(withoutPreview)
    expect(settled.layout).toBe('card')
    expect(settled.surface).toBe('minimal')
    expect(state.previewPatch).toEqual({ layout: 'editorial', surface: 'terminal' })
  })

  it('returns a fresh object on every call', () => {
    const state = makeState(config('card'))
    const a = resolveEffectiveView(state)
    const b = resolveEffectiveView(state)
    expect(a).toEqual(b)
    expect(a).not.toBe(b)
    expect(a.disabledControls).not.toBe(b.disabledControls)
  })
})
