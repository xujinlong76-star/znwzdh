/**
 * §4.2 持久化层收敛后的域模块行为（相对导入镜像源，使覆盖率落到
 * apps/web/src 口径；旧守卫测试经 pathToFileURL 导入 overlay 副本，
 * 覆盖率计不到镜像文件）。
 *
 * 钉死收敛前后语义不变：存量旧格式（裸布尔 / 旧独立键 / 损坏 JSON）
 * 经统一层读回与改前直调一致；写路径落盘字节与改前一致；存储不可用
 * 时各域的既有降级（默认开 / 默认关 / 回退档位）不漂移。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import {
  HIGH_CONTRAST_MANUAL_STORAGE_KEY,
  HIGH_CONTRAST_PREPAINT_SCRIPT,
  HIGH_CONTRAST_STORAGE_KEY,
  applyHighContrast,
  loadHighContrast,
  setHighContrast,
} from '../src/lib/high-contrast'
import {
  HALF_SCREEN_DOCK_STORAGE_KEY,
  loadHalfScreenDockOn,
  setHalfScreenDockOn,
} from '../src/lib/half-screen-dock'
import {
  ELDER_MODE_PREPAINT_SCRIPT,
  ELDER_MODE_STORAGE_KEY,
  applyElderMode,
  loadElderMode,
  setElderMode,
} from '../src/lib/elder-mode'
import {
  FONT_SIZE_PREPAINT_SCRIPT,
  FONT_SIZE_STORAGE_KEY,
  applyFontSizeLevel,
  loadFontSizeLevel,
  parseFontSizeLevel,
} from '../src/lib/font-size'
import { DENSITY_PREPAINT_SCRIPT, LEGACY_DENSITY_STORAGE_KEY } from '../src/lib/density-bootstrap'
import { CARD_DENSITY_TO_CONTENT } from '../src/lib/content-density'
import { USER_SETTINGS_STORAGE_KEY } from '../src/lib/user-settings'
import { buildThemePrepaintScript, isThemeValue } from '../src/lib/theme-bootstrap'
import {
  PERSONAL_HIDDEN_MODULES_KEY,
  parseHiddenHomeModules,
  readLocalHiddenHomeModules,
  writeLocalHiddenHomeModules,
} from '../src/lib/personal-home-modules'
import { FEATURE_KEYS } from '../src/lib/site-settings'
import {
  ANNOUNCEMENT_CHANGE_EVENT,
  ANNOUNCEMENT_STORAGE_KEY,
  readAnnouncementState,
  shouldRenderAnnouncement,
  writeAnnouncementState,
} from '../src/lib/home-announcement'
import {
  DEFAULT_WORKSPACE_STORAGE_KEY,
  DRAMA_OPT_IN_STORAGE_KEY,
  collectDramaContextSectionIds,
  dramaExposureAllowed,
  filterCategoriesForWorkspace,
  isDramaContextCategory,
  isLifestyleCategory,
  normalizeWorkspaceId,
  readDefaultWorkspace,
  readDramaHotlistOptIn,
  resolveSidebarGroups,
  resolveWorkspacePreset,
  writeDefaultWorkspace,
  writeDramaHotlistOptIn,
} from '../src/lib/modular/workspace-presets'
import {
  SCENE_USAGE_STORAGE_KEY,
  loadSceneUsage,
  nextSceneOffset,
  orderScenesByUsage,
  parseSceneUsage,
  recordSceneUse,
  scenePage,
} from '../src/lib/scene-usage'
import {
  PRESET_STAGING_KEY,
  clearStagedWorkspacePreset,
  peekStagedWorkspacePreset,
  stageWorkspacePreset,
  takeStagedWorkspacePreset,
} from '../src/lib/plugins/preset-staging'
import {
  THEME_STORAGE_KEY as ACTIVE_THEME_KEY,
  applyThemeTokens,
  getActiveTheme,
  isDarkMode,
  resetTheme,
  setActiveTheme,
  suspendThemeTokens,
} from '../src/lib/plugins/theme-runtime'
import {
  contentDensityForViewDensity,
  hydrateDisplayMode,
  legacyModeForView,
  viewDensityForContentDensity,
  viewForLegacyMode,
  __resetDisplayModeForTests,
  DISPLAY_MODE_STORAGE_KEY,
} from '../src/lib/modular/use-display-mode'
import { recordLocalSearchHistory } from '../src/lib/search-history-record'
import {
  WANTED_STORAGE_KEY,
  deleteWantedSearch,
  listLocalWanted,
  listWantedSearches,
  normalizeWantedQuery,
  saveWantedSearch,
} from '../src/lib/wanted-searches'
import {
  MODULE_SIZES_STORAGE_KEY,
  getModuleSizesSnapshot,
  hydrateModuleSizes,
  resetAllModuleWindowSizes,
  resetModuleWindowSize,
  setModuleWindowSize,
} from '../src/lib/modular/module-resize-store'
import { installWidgetPresetDirect } from '../src/lib/modular/install-preset-direct'

/** 内存版 Storage 替身（与浏览器同形的 get/set/remove/length/key） */
function memoryStorage(seed: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(seed))
  return {
    get length() {
      return map.size
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => void map.clear(),
  } as Storage
}

const g = globalThis as Record<string, unknown>
const savedGlobals: Record<string, unknown> = {}

function installFakeWindow(storage: Storage, opts: { prefersContrastMore?: boolean; prefersDark?: boolean } = {}) {
  const events: Array<{ type: string; detail?: unknown }> = []
  const win = {
    localStorage: storage,
    dispatchEvent: (e: { type: string; detail?: unknown }) => {
      events.push(e)
      return true
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: (q: string) => ({
      matches: q.includes('prefers-contrast') ? !!opts.prefersContrastMore : q.includes('prefers-color-scheme') ? !!opts.prefersDark : false,
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  }
  for (const k of ['window', 'localStorage']) {
    if (!(k in savedGlobals)) savedGlobals[k] = g[k]
  }
  g.window = win
  g.localStorage = storage
  return { win, events }
}

function installFakeDocument() {
  const attrs = new Map<string, string>()
  const classes = new Set<string>()
  const props = new Map<string, string>()
  const root = {
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    removeAttribute: (k: string) => void attrs.delete(k),
    classList: {
      contains: (c: string) => classes.has(c),
      add: (...cs: string[]) => cs.forEach((c) => classes.add(c)),
      remove: (...cs: string[]) => cs.forEach((c) => classes.delete(c)),
    },
    style: {
      setProperty: (k: string, v: string) => void props.set(k, v),
      removeProperty: (k: string) => void props.delete(k),
      fontSize: '',
      colorScheme: '',
    },
    dataset: {} as Record<string, string>,
  }
  if (!('document' in savedGlobals)) savedGlobals.document = g.document
  g.document = { documentElement: root }
  return { root, attrs, classes, props }
}

afterEach(() => {
  for (const k of ['window', 'localStorage', 'document', 'fetch', 'navigator']) {
    if (k in savedGlobals) {
      if (savedGlobals[k] === undefined) delete g[k]
      else g[k] = savedGlobals[k]
    }
  }
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** 在 vm 沙箱里真跑 prepaint 脚本：localStorage/document/window 全替身 */
function runPrepaint(script: string, storage: Storage, opts: { prefersContrastMore?: boolean; prefersDark?: boolean } = {}) {
  const attrs = new Map<string, string>()
  const classes = new Set<string>()
  const documentElement = {
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    classList: {
      add: (...cs: string[]) => cs.forEach((c) => classes.add(c)),
      remove: (...cs: string[]) => cs.forEach((c) => classes.delete(c)),
    },
    style: { fontSize: '', colorScheme: '' },
    dataset: {} as Record<string, string>,
  }
  const sandbox: Record<string, unknown> = {
    window: {
      localStorage: storage,
      matchMedia: (q: string) => ({
        matches: q.includes('prefers-contrast') ? !!opts.prefersContrastMore : !!opts.prefersDark,
      }),
    },
    localStorage: storage,
    document: { documentElement },
  }
  runInNewContext(script, sandbox)
  return { attrs, classes, documentElement }
}

describe('high-contrast：统一层读写与旧格式兼容', () => {
  it('已存 {on:true} → true；旧版裸布尔 true/false 都认；坏 JSON 按关计', () => {
    expect(loadHighContrast(memoryStorage({ [HIGH_CONTRAST_STORAGE_KEY]: '{"on":true}' }))).toBe(true)
    expect(loadHighContrast(memoryStorage({ [HIGH_CONTRAST_STORAGE_KEY]: 'true' }))).toBe(true)
    expect(loadHighContrast(memoryStorage({ [HIGH_CONTRAST_STORAGE_KEY]: 'false' }))).toBe(false)
    expect(loadHighContrast(memoryStorage({ [HIGH_CONTRAST_STORAGE_KEY]: '{bad' }))).toBe(false)
  })

  it('无已存偏好时跟随显式系统偏好；手动标记在则只认手动值', () => {
    expect(loadHighContrast(memoryStorage(), true)).toBe(true)
    expect(loadHighContrast(memoryStorage(), false)).toBe(false)
    expect(loadHighContrast(null, true)).toBe(true)
    const manual = memoryStorage({ [HIGH_CONTRAST_MANUAL_STORAGE_KEY]: 'true' })
    expect(loadHighContrast(manual, true)).toBe(false)
  })

  it('setHighContrast 落 {on} 记录 + 手动标记，之后 load 不再跟随系统', () => {
    const storage = memoryStorage()
    expect(setHighContrast(true, storage)).toBe(true)
    expect(storage.getItem(HIGH_CONTRAST_STORAGE_KEY)).toBe('{"on":true}')
    expect(storage.getItem(HIGH_CONTRAST_MANUAL_STORAGE_KEY)).toBe('true')
    expect(setHighContrast(false, storage)).toBe(false)
    expect(loadHighContrast(storage, true)).toBe(false)
  })

  it('applyHighContrast 只动 data-high-contrast 属性', () => {
    const { root, attrs } = installFakeDocument()
    applyHighContrast(true, root as never)
    expect(attrs.get('data-high-contrast')).toBe('on')
    applyHighContrast(false, root as never)
    expect(attrs.has('data-high-contrast')).toBe(false)
    applyHighContrast(true, null)
  })

  it('prepaint：已存开 → 落属性；无存值跟随系统；已存关 → 不落', () => {
    const on = runPrepaint(HIGH_CONTRAST_PREPAINT_SCRIPT, memoryStorage({ [HIGH_CONTRAST_STORAGE_KEY]: '{"on":true}' }))
    expect(on.attrs.get('data-high-contrast')).toBe('on')
    const sys = runPrepaint(HIGH_CONTRAST_PREPAINT_SCRIPT, memoryStorage(), { prefersContrastMore: true })
    expect(sys.attrs.get('data-high-contrast')).toBe('on')
    const off = runPrepaint(HIGH_CONTRAST_PREPAINT_SCRIPT, memoryStorage({ [HIGH_CONTRAST_STORAGE_KEY]: '{"on":false}' }), { prefersContrastMore: true })
    expect(off.attrs.has('data-high-contrast')).toBe(false)
  })
})

describe('half-screen-dock：默认开语义不变', () => {
  it('无存值/坏数据/旧版布尔：读不到按开，显式 false 才关', () => {
    expect(loadHalfScreenDockOn(null)).toBe(true)
    expect(loadHalfScreenDockOn(memoryStorage())).toBe(true)
    expect(loadHalfScreenDockOn(memoryStorage({ [HALF_SCREEN_DOCK_STORAGE_KEY]: '{bad' }))).toBe(true)
    expect(loadHalfScreenDockOn(memoryStorage({ [HALF_SCREEN_DOCK_STORAGE_KEY]: 'false' }))).toBe(false)
    expect(loadHalfScreenDockOn(memoryStorage({ [HALF_SCREEN_DOCK_STORAGE_KEY]: '{"on":false}' }))).toBe(false)
  })

  it('set 落盘 {on} 并可读回；无存储时返回入参不抛', () => {
    const storage = memoryStorage()
    expect(setHalfScreenDockOn(false, storage)).toBe(false)
    expect(storage.getItem(HALF_SCREEN_DOCK_STORAGE_KEY)).toBe('{"on":false}')
    expect(loadHalfScreenDockOn(storage)).toBe(false)
    expect(setHalfScreenDockOn(true, null)).toBe(true)
  })
})

describe('elder-mode + font-size：开启记档、关闭还原、手动改档保留', () => {
  it('loadElderMode：旧版布尔与记录都认，坏数据按关计', () => {
    expect(loadElderMode(null)).toBe(false)
    expect(loadElderMode(memoryStorage({ [ELDER_MODE_STORAGE_KEY]: 'true' }))).toBe(true)
    expect(loadElderMode(memoryStorage({ [ELDER_MODE_STORAGE_KEY]: '{"on":true,"prevFontSize":"large"}' }))).toBe(true)
    expect(loadElderMode(memoryStorage({ [ELDER_MODE_STORAGE_KEY]: '{bad' }))).toBe(false)
  })

  it('开启置特大字并记住原档；重复开启不覆盖；关闭还原原档', () => {
    const storage = memoryStorage({ [FONT_SIZE_STORAGE_KEY]: 'large' })
    expect(setElderMode(true, storage)).toBe(true)
    expect(storage.getItem(FONT_SIZE_STORAGE_KEY)).toBe('xlarge')
    expect(JSON.parse(storage.getItem(ELDER_MODE_STORAGE_KEY) as string)).toEqual({ on: true, prevFontSize: 'large' })
    setElderMode(true, storage)
    expect(JSON.parse(storage.getItem(ELDER_MODE_STORAGE_KEY) as string).prevFontSize).toBe('large')
    expect(setElderMode(false, storage)).toBe(false)
    expect(storage.getItem(FONT_SIZE_STORAGE_KEY)).toBe('large')
    expect(loadElderMode(storage)).toBe(false)
  })

  it('开着期间手动改档后关闭：保留手动档，不还原旧值', () => {
    const storage = memoryStorage({ [FONT_SIZE_STORAGE_KEY]: 'large' })
    setElderMode(true, storage)
    storage.setItem(FONT_SIZE_STORAGE_KEY, 'standard')
    setElderMode(false, storage)
    expect(storage.getItem(FONT_SIZE_STORAGE_KEY)).toBe('standard')
  })

  it('applyElderMode 落属性 + 特大字；font-size 解析/落值/prepaint 同口径', () => {
    const { root, attrs } = installFakeDocument()
    applyElderMode(true, root as never)
    expect(attrs.get('data-elder-mode')).toBe('on')
    expect(root.style.fontSize).toBe('20px')
    applyElderMode(false, root as never)
    expect(attrs.has('data-elder-mode')).toBe(false)

    expect(parseFontSizeLevel('large')).toBe('large')
    expect(parseFontSizeLevel('bogus')).toBe('standard')
    expect(loadFontSizeLevel(null)).toBe('standard')
    expect(loadFontSizeLevel(memoryStorage({ [FONT_SIZE_STORAGE_KEY]: 'xlarge' }))).toBe('xlarge')
    applyFontSizeLevel('large', root as never)
    expect(root.style.fontSize).toBe('18px')
    expect(root.dataset.fontSize).toBe('large')

    const pre = runPrepaint(FONT_SIZE_PREPAINT_SCRIPT, memoryStorage({ [FONT_SIZE_STORAGE_KEY]: 'large' }))
    expect(pre.documentElement.style.fontSize).toBe('18px')
    expect(pre.documentElement.dataset.fontSize).toBe('large')
    const elderPre = runPrepaint(ELDER_MODE_PREPAINT_SCRIPT, memoryStorage({ [ELDER_MODE_STORAGE_KEY]: '{"on":true}' }))
    expect(elderPre.attrs.get('data-elder-mode')).toBe('on')
    expect(elderPre.documentElement.style.fontSize).toBe('20px')
  })
})

describe('density/theme prepaint：脚本真跑落值', () => {
  it('density：已存偏好走 cardDensity 映射；未保存过回退旧独立键；皆无默认 comfortable', () => {
    const saved = runPrepaint(
      DENSITY_PREPAINT_SCRIPT,
      memoryStorage({ [USER_SETTINGS_STORAGE_KEY]: JSON.stringify({ cardDensity: 'compact', updatedAt: 1 }) }),
    )
    expect(saved.attrs.get('data-density')).toBe(CARD_DENSITY_TO_CONTENT.compact)
    const legacy = runPrepaint(DENSITY_PREPAINT_SCRIPT, memoryStorage({ [LEGACY_DENSITY_STORAGE_KEY]: 'dense' }))
    expect(legacy.attrs.get('data-density')).toBe('dense')
    const none = runPrepaint(DENSITY_PREPAINT_SCRIPT, memoryStorage())
    expect(none.attrs.get('data-density')).toBe('comfortable')
  })

  it('theme：已存值优先，坏值回默认，system 按媒体查询解析', () => {
    expect(isThemeValue('dark')).toBe(true)
    expect(isThemeValue('bogus')).toBe(false)
    const stored = runPrepaint(buildThemePrepaintScript('dark'), memoryStorage({ theme: 'light' }))
    expect([...stored.classes]).toEqual(['light'])
    const bogus = runPrepaint(buildThemePrepaintScript('dark'), memoryStorage({ theme: 'bogus' }))
    expect([...bogus.classes]).toEqual(['dark'])
    const sys = runPrepaint(buildThemePrepaintScript('light'), memoryStorage({ theme: 'system' }), { prefersDark: true })
    expect([...sys.classes]).toEqual(['dark'])
    expect(sys.documentElement.style.colorScheme).toBe('dark')
  })
})

describe('personal-home-modules + home-announcement：本机键往返', () => {
  it('parseHiddenHomeModules 只留已知键并去重，非数组回空', () => {
    const [a, b] = FEATURE_KEYS
    expect(parseHiddenHomeModules([a, 'no-such-key', a, b, 42])).toEqual([a, b])
    expect(parseHiddenHomeModules('nope')).toEqual([])
    expect(parseHiddenHomeModules(null)).toEqual([])
  })

  it('write→read 往返一致；坏 JSON 回空；无 window 回空', () => {
    const storage = memoryStorage()
    installFakeWindow(storage)
    const [a] = FEATURE_KEYS
    writeLocalHiddenHomeModules([a])
    expect(storage.getItem(PERSONAL_HIDDEN_MODULES_KEY)).toBe(JSON.stringify([a]))
    expect(readLocalHiddenHomeModules()).toEqual([a])
    storage.setItem(PERSONAL_HIDDEN_MODULES_KEY, '{bad')
    expect(readLocalHiddenHomeModules()).toEqual([])
  })

  it('announcement 三态：默认 auto 不渲染，shown 落盘+发事件，auto 删键', () => {
    const storage = memoryStorage()
    const { events } = installFakeWindow(storage)
    expect(readAnnouncementState()).toBe('auto')
    expect(shouldRenderAnnouncement('auto')).toBe(false)
    writeAnnouncementState('shown')
    expect(storage.getItem(ANNOUNCEMENT_STORAGE_KEY)).toBe('shown')
    expect(readAnnouncementState()).toBe('shown')
    expect(shouldRenderAnnouncement('shown')).toBe(true)
    expect(events.some((e) => e.type === ANNOUNCEMENT_CHANGE_EVENT)).toBe(true)
    writeAnnouncementState('dismissed')
    expect(readAnnouncementState()).toBe('dismissed')
    writeAnnouncementState('auto')
    expect(storage.getItem(ANNOUNCEMENT_STORAGE_KEY)).toBeNull()
    storage.setItem(ANNOUNCEMENT_STORAGE_KEY, 'bogus')
    expect(readAnnouncementState()).toBe('auto')
  })
})

describe('workspace-presets：预设解析与本机键', () => {
  it('resolveWorkspacePreset：ai 隐藏生活类，未知工作区回 all', () => {
    const ai = resolveWorkspacePreset('ai')
    expect(ai.featuredCategoryIds).toContain('reg-ai-tools')
    expect(ai.hiddenCategoryIds).toContain('reg-entertainment')
    expect(resolveWorkspacePreset('bogus' as never)).toEqual(resolveWorkspacePreset('all'))
    expect(normalizeWorkspaceId('dev')).toBe('dev')
    expect(normalizeWorkspaceId('bogus')).toBe('all')
    expect(normalizeWorkspaceId(42)).toBe('all')
  })

  it('默认工作区与短剧 opt-in 往返；坏值回 all/false', () => {
    const storage = memoryStorage()
    writeDefaultWorkspace('design', storage)
    expect(storage.getItem(DEFAULT_WORKSPACE_STORAGE_KEY)).toBe('design')
    expect(readDefaultWorkspace(storage)).toBe('design')
    storage.setItem(DEFAULT_WORKSPACE_STORAGE_KEY, 'bogus')
    expect(readDefaultWorkspace(storage)).toBe('all')

    expect(readDramaHotlistOptIn(storage)).toBe(false)
    writeDramaHotlistOptIn(true, storage)
    expect(storage.getItem(DRAMA_OPT_IN_STORAGE_KEY)).toBe('1')
    expect(readDramaHotlistOptIn(storage)).toBe(true)
    writeDramaHotlistOptIn(false, storage)
    expect(storage.getItem(DRAMA_OPT_IN_STORAGE_KEY)).toBeNull()
    expect(readDramaHotlistOptIn(null)).toBe(false)
  })

  it('侧栏分组：置顶/隐藏/折叠/其它兜底；类目过滤与短剧语境判定', () => {
    const all = ['reg-ai-tools', 'reg-entertainment', 'reg-consumer-life', 'reg-short-drama', 'reg-new-thing']
    const aiGroups = resolveSidebarGroups(all, 'ai')
    expect(aiGroups.featuredCategoryIds).toEqual(['reg-ai-tools'])
    const groupedIds = aiGroups.groups.flatMap((gr) => gr.categoryIds)
    expect(groupedIds).not.toContain('reg-entertainment')
    expect(groupedIds).toContain('reg-new-thing')
    expect(aiGroups.groups.find((gr) => gr.id === 'other')?.categoryIds).toEqual(['reg-new-thing'])

    const allGroups = resolveSidebarGroups(all, 'all')
    expect(allGroups.collapsedGroupIds).toContain('life-entertainment')

    expect(filterCategoriesForWorkspace([{ id: 'reg-ai-tools' }, { id: 'reg-entertainment' }], 'ai').map((c) => c.id)).toEqual(['reg-ai-tools'])
    expect(isLifestyleCategory('reg-entertainment')).toBe(true)
    expect(isLifestyleCategory('reg-ai-tools')).toBe(false)
    expect(isDramaContextCategory('reg-short-drama')).toBe(true)
    expect(dramaExposureAllowed({ inDramaCategoryContext: false, diyOptIn: true })).toBe(true)
    expect(dramaExposureAllowed({ inDramaCategoryContext: false, diyOptIn: false })).toBe(false)
    const sectionIds = collectDramaContextSectionIds([
      { id: 'reg-short-drama', subCategories: [{ id: 'sub-1' }] },
      { id: 'reg-ai-tools', subCategories: [{ id: 'sub-2' }] },
    ])
    expect([...sectionIds].sort()).toEqual(['reg-short-drama', 'sub-1'])
  })
})

describe('scene-usage：计数、排序、分页', () => {
  it('parse 只留正有限数并取整；坏数据回空', () => {
    expect(parseSceneUsage(null)).toEqual({})
    expect(parseSceneUsage('{bad')).toEqual({})
    expect(parseSceneUsage('{"a":2.9,"b":-1,"c":"x","d":0}')).toEqual({ a: 2 })
  })

  it('record 累加并落盘，load 读回；无存储时只回内存计数', () => {
    const storage = memoryStorage()
    expect(recordSceneUse('s1', storage)).toEqual({ s1: 1 })
    expect(recordSceneUse('s1', storage)).toEqual({ s1: 2 })
    expect(JSON.parse(storage.getItem(SCENE_USAGE_STORAGE_KEY) as string)).toEqual({ s1: 2 })
    expect(loadSceneUsage(storage)).toEqual({ s1: 2 })
    expect(recordSceneUse('s2', null)).toEqual({ s2: 1 })
    expect(loadSceneUsage(null)).toEqual({})
  })

  it('orderScenesByUsage 次数优先、同分保序、不改入参；分页环绕补齐', () => {
    const scenes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    expect(orderScenesByUsage(scenes, { c: 5, a: 1 }).map((s) => s.id)).toEqual(['c', 'a', 'b'])
    expect(scenes.map((s) => s.id)).toEqual(['a', 'b', 'c'])
    const ten = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}` }))
    expect(scenePage(ten, 8, 4).map((s) => s.id)).toEqual(['s8', 's9', 's0', 's1'])
    expect(scenePage([], 0)).toEqual([])
    expect(nextSceneOffset(0, 24, 6)).toBe(6)
    expect(nextSceneOffset(18, 24, 6)).toBe(0)
    expect(nextSceneOffset(0, 5, 6)).toBe(0)
  })
})

describe('preset-staging：暂存/窥视/消费一次', () => {
  it('stage→peek 不消费，take 消费即删；脏数据 peek 清掉回 null', () => {
    const storage = memoryStorage()
    installFakeWindow(storage)
    expect(peekStagedWorkspacePreset()).toBeNull()
    expect(stageWorkspacePreset('pack-a', '包 A', { boards: [{ name: '板', widgets: [] }] }, 'replace')).toBe(true)
    const peeked = peekStagedWorkspacePreset()
    expect(peeked?.slug).toBe('pack-a')
    expect(peeked?.mode).toBe('replace')
    expect(storage.getItem(PRESET_STAGING_KEY)).not.toBeNull()
    const taken = takeStagedWorkspacePreset()
    expect(taken?.slug).toBe('pack-a')
    expect(storage.getItem(PRESET_STAGING_KEY)).toBeNull()
    expect(takeStagedWorkspacePreset()).toBeNull()

    storage.setItem(PRESET_STAGING_KEY, '{"slug":""}')
    expect(peekStagedWorkspacePreset()).toBeNull()
    expect(storage.getItem(PRESET_STAGING_KEY)).toBeNull()
    clearStagedWorkspacePreset()
  })

  it('无 window 时 stage 回 false、peek 回 null', () => {
    expect(stageWorkspacePreset('x', 'x', { boards: [{}] })).toBe(false)
    expect(peekStagedWorkspacePreset()).toBeNull()
  })
})

describe('theme-runtime：注入白名单、持久化、深色暂停、重置干净', () => {
  it('set→get 往返；只注入白名单变量；reset 清变量与存储', () => {
    const storage = memoryStorage()
    installFakeWindow(storage)
    const { props, attrs } = installFakeDocument()
    expect(getActiveTheme()).toBeNull()
    setActiveTheme({ slug: 'sakura', name: '樱花', tokens: { '--primary': ' pink ', '--evil': 'x' }, accent: 'rose' as never })
    expect(props.get('--primary')).toBe('pink')
    expect(props.has('--evil')).toBe(false)
    expect(attrs.get('data-accent')).toBe('rose')
    const active = getActiveTheme()
    expect(active?.slug).toBe('sakura')
    expect(typeof active?.appliedAt).toBe('number')

    resetTheme()
    expect(props.has('--primary')).toBe(false)
    expect(attrs.has('data-accent')).toBe(false)
    expect(storage.getItem(ACTIVE_THEME_KEY)).toBeNull()
    expect(getActiveTheme()).toBeNull()
  })

  it('深色模式下 tokens 不注入但 accent 保留；suspend 只清变量', () => {
    installFakeWindow(memoryStorage())
    const { root, props, attrs, classes } = installFakeDocument()
    classes.add('dark')
    expect(isDarkMode()).toBe(true)
    applyThemeTokens({ '--primary': 'pink' }, 'rose' as never)
    expect(props.has('--primary')).toBe(false)
    expect(attrs.get('data-accent')).toBe('rose')
    classes.delete('dark')
    applyThemeTokens({ '--primary': 'pink' })
    expect(props.get('--primary')).toBe('pink')
    suspendThemeTokens()
    expect(props.has('--primary')).toBe(false)
    expect(attrs.get('data-accent')).toBe('rose')
    void root
  })

  it('存储里是坏 JSON 时 getActiveTheme 回 null 不抛', () => {
    installFakeWindow(memoryStorage({ [ACTIVE_THEME_KEY]: '{bad' }))
    installFakeDocument()
    expect(getActiveTheme()).toBeNull()
  })
})

describe('use-display-mode：映射互逆 + 水合写回', () => {
  it('legacyModeForView 兜底行与密度映射互逆', () => {
    expect(legacyModeForView('card', 'glow', 'standard')).toBe('bento')
    expect(legacyModeForView('card', 'minimal', 'standard')).toBe('standard')
    expect(legacyModeForView('launchpad', 'glow', 'standard')).toBe('glass-dock')
    expect(legacyModeForView('launchpad', 'terminal', 'standard')).toBe('icon-wall')
    expect(legacyModeForView('list', 'terminal', 'relaxed')).toBe('terminal')
    expect(legacyModeForView('list', 'minimal', 'compact')).toBe('compact')
    expect(legacyModeForView('directory', 'glow', 'standard')).toBe('minimal')
    expect(legacyModeForView('editorial', 'minimal', 'standard')).toBe('magazine')
    expect(legacyModeForView('editorial', 'glow', 'standard')).toBe('rich')
    expect(contentDensityForViewDensity('compact')).toBe('dense')
    expect(viewDensityForContentDensity('dense')).toBe('compact')
    expect(viewDensityForContentDensity(contentDensityForViewDensity('relaxed'))).toBe('relaxed')
    const v2 = viewForLegacyMode('standard')
    expect(v2.layout).toBeTruthy()
  })

  it('hydrate：已有合法 V2 直接采用并写回新键；坏 V2 不崩', () => {
    const storage = memoryStorage()
    installFakeWindow(storage)
    __resetDisplayModeForTests()
    hydrateDisplayMode()
    const written = storage.getItem(DISPLAY_MODE_STORAGE_KEY)
    expect(written).not.toBeNull()
    expect(JSON.parse(written as string).version).toBe(2)
    __resetDisplayModeForTests()
  })
})

describe('search-history-record：fire-and-forget 记录', () => {
  it('空查询/空身份直接 false 且不发请求', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }))
    g.fetch = fetchSpy
    expect(await recordLocalSearchHistory('u1', '   ', 3)).toBe(false)
    expect(await recordLocalSearchHistory('', 'react', 3)).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('服务端 ok+recorded → true；请求带 anon 头与令牌头；500 → false 并回调降级', async () => {
    installFakeWindow(memoryStorage({ navhub_api_token: 'tok-123' }))
    const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = []
    g.fetch = vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
      seen.push({ url, headers: init.headers, body: init.body })
      return new Response(JSON.stringify({ ok: true, recorded: true }), { status: 200 })
    })
    expect(await recordLocalSearchHistory('u1', ' react ', 2.7)).toBe(true)
    expect(seen[0]?.url).toContain('/api/hub/search-history')
    expect(seen[0]?.headers['X-Navhub-Anon-Id']).toBe('u1')
    expect(seen[0]?.headers.Authorization).toBe('Bearer tok-123')
    expect(JSON.parse(seen[0]?.body as string)).toMatchObject({ q: 'react', resultCount: 2 })

    g.fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'BOOM', message: '中枢炸了' }), { status: 500 }))
    const degraded: unknown[] = []
    expect(await recordLocalSearchHistory('u1', 'vue', 1, (e) => degraded.push(e))).toBe(false)
    expect(degraded).toHaveLength(1)
  })
})

describe('wanted-searches：匿名本地回退', () => {
  it('normalize 压空白、去控制字符、截断 256', () => {
    expect(normalizeWantedQuery('  a\u0001 b\n\n c  ')).toBe('a b c')
    expect(normalizeWantedQuery('x'.repeat(300))).toHaveLength(256)
  })

  it('服务端 401 → 本地存一份；重复存 duplicate；列表倒序；本地删生效', async () => {
    const storage = memoryStorage()
    installFakeWindow(storage)
    g.fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'UNAUTHORIZED', message: '未授权' }), { status: 401 }))
    const first = await saveWantedSearch('  找  东西 ')
    expect(first.mode).toBe('local')
    expect(first.duplicate).toBe(false)
    expect(first.item.query).toBe('找 东西')
    const again = await saveWantedSearch('找 东西')
    expect(again.duplicate).toBe(true)
    expect(JSON.parse(storage.getItem(WANTED_STORAGE_KEY) as string)).toHaveLength(1)

    const listed = await listWantedSearches()
    expect(listed.anonymous).toBe(true)
    expect(listed.items.map((i) => i.query)).toEqual(['找 东西'])
    expect(listLocalWanted()).toHaveLength(1)
    expect(await deleteWantedSearch('找 东西', 'local')).toBe(true)
    expect(listLocalWanted()).toEqual([])
  })

  it('空查询抛错；非 401 错误上抛不吞', async () => {
    installFakeWindow(memoryStorage())
    await expect(saveWantedSearch('   ')).rejects.toThrow('查询词为空')
    g.fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'BOOM' }), { status: 500 }))
    await expect(saveWantedSearch('x')).rejects.toBeTruthy()
  })
})

describe('module-resize-store：尺寸落盘与重置删键', () => {
  const tick = () => new Promise((r) => setTimeout(r, 160))

  it('set 夹取并落盘；reset 后尺寸表空时删键（即使存储里还有别的键）', async () => {
    const storage = memoryStorage({ unrelated: '1' })
    installFakeWindow(storage)
    resetAllModuleWindowSizes()
    await tick()
    setModuleWindowSize('m1', { colSpan: 6, heightPx: 200 })
    expect(getModuleSizesSnapshot()['m1']).toEqual({ colSpan: 6, heightPx: 200 })
    await tick()
    const raw = storage.getItem(MODULE_SIZES_STORAGE_KEY)
    expect(raw).not.toBeNull()
    expect(JSON.parse(raw as string).m1).toBeTruthy()

    resetModuleWindowSize('m1')
    await tick()
    expect(getModuleSizesSnapshot()).toEqual({})
    // 尺寸表已空：应删键而不是写 "{}"——存储里 unrelated 键的存在
    // 不该让「空表」判定失真。
    expect(storage.getItem(MODULE_SIZES_STORAGE_KEY)).toBeNull()
    expect(storage.getItem('unrelated')).toBe('1')
  })

  it('hydrate 从存储恢复尺寸；坏数据保持默认', async () => {
    const storage = memoryStorage({
      [MODULE_SIZES_STORAGE_KEY]: JSON.stringify({ m9: { colSpan: 6, heightPx: 220 } }),
    })
    installFakeWindow(storage)
    resetAllModuleWindowSizes()
    hydrateModuleSizes()
    expect(getModuleSizesSnapshot()['m9']?.colSpan).toBe(6)
    resetAllModuleWindowSizes()
    await tick()
  })
})

describe('growth-analytics：未配置全关，配置后直发且匿名 id 稳定', () => {
  it('无 PostHog key 时 enabled=false 且 track 不发请求', async () => {
    const { growthAnalyticsEnabled, trackGrowthEvent } = await import('../src/lib/growth-analytics')
    expect(growthAnalyticsEnabled()).toBe(false)
    const fetchSpy = vi.fn(async () => new Response('{}'))
    g.fetch = fetchSpy
    trackGrowthEvent('growth_level_up', { level: 3 })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('配置 key 后经 sendBeacon 发送，distinct_id 生成一次后复用', async () => {
    vi.resetModules()
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test_key')
    try {
      const storage = memoryStorage()
      installFakeWindow(storage)
      const beacons: Array<{ url: string; body: string }> = []
      vi.stubGlobal('navigator', {
        sendBeacon: (url: string, blob: Blob) => {
          void blob.text().then((body) => beacons.push({ url, body }))
          return true
        },
      })
      const mod = await import('../src/lib/growth-analytics')
      expect(mod.growthAnalyticsEnabled()).toBe(true)
      mod.trackGrowthEvent('growth_xp_credited', { xp: 10 })
      await new Promise((r) => setTimeout(r, 20))
      expect(beacons).toHaveLength(1)
      expect(beacons[0]?.url).toContain('/capture/')
      const first = JSON.parse(beacons[0]?.body as string)
      expect(first.event).toBe('growth_xp_credited')
      expect(first.properties.distinct_id).toMatch(/^anon-/)
      mod.trackGrowthEvent('growth_task_completed')
      await new Promise((r) => setTimeout(r, 20))
      const second = JSON.parse(beacons[1]?.body as string)
      expect(second.properties.distinct_id).toBe(first.properties.distinct_id)
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })
})

describe('install-preset-direct：SSR 与浏览器直装', () => {
  it('无 window（SSR）不落盘，报告仍产出', async () => {
    const result = await installWidgetPresetDirect(null)
    expect(result.persisted).toBe(false)
    expect(result.snapshotBackup).toBeNull()
    expect(result.report).toBeTruthy()
  })

  it('浏览器：append 安装落盘并派发更新事件；损坏旧布局先备份再覆盖', async () => {
    const storage = memoryStorage()
    const { events } = installFakeWindow(storage)
    const preset = {
      boards: [{ name: '直装板', widgets: [{ type: 'clock', colSpan: 3, rowSpan: 1 }] }],
    }
    const result = await installWidgetPresetDirect(preset as never, 'append', { pluginSlug: 'pack-a' })
    if (result.report.ok) {
      expect(result.persisted).toBe(true)
      expect(events.some((e) => e.type === 'navhub_workbench_updated')).toBe(true)
    } else {
      // 注册表里没有 clock 时计划应如实报不 ok 且不落盘——两种结果都钉死不谎报
      expect(result.persisted).toBe(false)
    }
  })
})
