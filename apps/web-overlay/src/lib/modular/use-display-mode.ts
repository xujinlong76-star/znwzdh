'use client'

/**
 * 展示视图分层 · useDisplayMode（Phase 2，新建）。
 *
 * 贴着 use-home-diy.ts：展示分层状态的唯一 React 入口。Phase A 的
 * packages/core/src/display-mode/* 是纯函数（types/resolver/migrate），
 * 本文件是唯一读写浏览器存储的层——resolver/migrate 永远不碰
 * window/localStorage/document。
 *
 * 存储形态（研究报告 §2.2/§5.1：三处分存，无单一风格键）：
 * - 新键 `navhub:display-mode:v2`：`{ version: 2, global, categoryOverrides }`。
 * - 旧键一律保留不动（回滚用）：`navhub_home_diy_config_v3`（+ legacy
 *   v2/v1）、`navhub_user_settings.cardDensity`（+ legacy
 *   `navhub_content_density`，经 readUserPreferences 的 withLegacyDensity
 *   合并）、`navhub_feature_mask_v1`、`nav_view_mode` Cookie。
 *
 * 水合（启动时一次，首个挂载的 useDisplayMode 实例触发）：
 * 1. 已有 V2 → 直接采用（migrateDisplayConfig 透传 + 修脏枚举），
 *    不再读旧键；
 * 2. 无 V2 → 汇聚四路旧存储调 migrateDisplayConfig 迁移，写回新键，
 *    同步写 `nav_view_mode` Cookie（Cookie 是 SSR 权威，冲突时以它为准，
 *    见 view-mode-cookie.ts 头注释）。
 *
 * 旧风格 → V2 的正向映射走 Phase A 的 migrateDisplayConfig；V2 → 旧风格
 * 的反向映射（legacyModeForView）只为两件事存在：① 旧渲染分发仍按
 * cardDisplayMode 选卡片形态（NavigationCard 的 switch），面板提交/预览
 * 必须同步它，页面才真的变样；② Cookie 仍以旧风格 id 为值。
 * 11 个规范三元组精确命中，其余组合按（骨架，质感）取最接近的旧风格
 * （见下表注释）——data-* 属性与 CSS 永远以 V2 为准，旧风格只是渲染近似。
 *
 * 密度预览通道裁决（写死，二选一已定：保持属性通道）：
 * 密度提交走 useDensity → updateUserPreferences → DensityProvider 写
 * `<html data-density>`；密度预览（如未来要做）也必须走该属性通道。
 * previewPatch 永远不带 density（setPreview 会剥掉它），DiyPreviewPatch
 * 同样不含 density——两套密度真相源不许并存。
 *
 * 字段开关双写：面板的字段 toggle 同时写 V2 fields 与 feature-mask
 * store（toggleCardElementMask）。卡片渲染目前只读 feature mask
 * （effectiveCardElements），只写 V2 的话卡片看不到变化；只写 mask 的话
 * V2 与渲染会漂移。双写是过渡期的唯一真相源，水合时 V2 由 mask 迁移
 * 而来故天然一致；V2 已存在时水合不反写 mask（避免覆盖用户在回收站/
 * 功能矩阵等其它入口对 mask 的改动，面板提交时双写保持同步）。
 */

import { useCallback, useEffect, useSyncExternalStore } from 'react'
import {
  DEFAULT_DISPLAY_CONFIG,
  type DensityId,
  type DisplayConfigPatch,
  type DisplayConfigV2,
  type DisplayFields,
  type DisplayStoreState,
  type LayoutId,
  type ResolvedView,
  type SurfaceId,
} from '@/lib/display-mode/types'
import { migrateDisplayConfig } from '@/lib/display-mode/migrate'
import { resolveEffectiveView } from '@/lib/display-mode/resolver'
import { contentDensityOf } from '@/lib/content-density'
import { readUserPreferences } from '@/lib/user-preferences'
import { setHomeDiyPreview, STORAGE_KEY as DIY_STORAGE_KEY } from './home-diy-storage'
import { FEATURE_MASK_STORAGE_KEY, toggleCardElementMask } from './feature-mask-store'
import { readClientViewModeCookie, writeViewModeCookie } from './view-mode-cookie'
import {
  normalizeCardDisplayMode,
  type CanonicalCardDisplayMode,
} from './card-display-modes'
import { useHomeDIY } from './use-home-diy'
import { useDensity, type ContentDensity } from '@/components/density-provider'
import { readRaw, writeRaw } from '@/lib/browser-storage'


/** 新键：展示视图 V2（研究报告 §2.2：该键此前不存在，Phase 2 新建）。 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 容器 id 为原型名时顺序/覆盖会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export const DISPLAY_MODE_STORAGE_KEY = 'navhub:display-mode:v2'

const LEGACY_DIY_STORAGE_KEY_V2 = 'navhub_home_diy_config_v2'
const LEGACY_DIY_STORAGE_KEY_V1 = 'navhub_home_diy_config_v1'

/** V2 落盘形态：global + 每分类差异补丁（只存与 global 不同的字段）。 */
export interface DisplayModePersisted {
  version: 2
  global: DisplayConfigV2
  categoryOverrides: Record<string, DisplayConfigPatch>
}

/**
 * V2 三元组 → 旧风格 id（反向映射，供旧渲染分发 + Cookie 同步）。
 *
 * 精确行 = 11 个规范三元组（migrate.ts LEGACY_STYLE_TARGET 的逆）；
 * 兜底行 = 未覆盖的组合按（骨架，质感）取最接近的旧风格：
 * - card：minimal/frosted/terminal 一律回 standard（只有 glow 有 bento 对应）；
 * - launchpad：glow 回 glass-dock（带铬边的大图标 tile 最接近），terminal 回 icon-wall；
 * - list：terminal 一律 terminal；minimal/glow/frosted 按 density 分流
 *   （compact → compact，standard/relaxed → list）；
 * - directory：glow 回 minimal（药丸流是 glow directory 的旧形态），其余回 directory；
 * - editorial：terminal 回 magazine，glow/frosted 回 rich，minimal 回 magazine。
 */
export function legacyModeForView(
  layout: LayoutId,
  surface: SurfaceId,
  density: DensityId,
): CanonicalCardDisplayMode {
  if (layout === 'card') {
    if (surface === 'glow') return 'bento'
    return 'standard'
  }
  if (layout === 'launchpad') {
    if (surface === 'frosted' || surface === 'glow') return 'glass-dock'
    return 'icon-wall'
  }
  if (layout === 'list') {
    if (surface === 'terminal') return 'terminal'
    return density === 'compact' ? 'compact' : 'list'
  }
  if (layout === 'directory') {
    if (surface === 'glow') return 'minimal'
    return 'directory'
  }
  // editorial
  if (surface === 'terminal' || surface === 'minimal') return 'magazine'
  return 'rich'
}

/** 旧风格 id → V2（正向映射，直接复用 Phase A，不另写映射表）。 */
export function viewForLegacyMode(mode: CanonicalCardDisplayMode): DisplayConfigV2 {
  return migrateDisplayConfig(mode)
}

/** V2 密度 → UI 密度档（dense/comfortable/spacious），与 contentDensityOf 同口径。 */
export function contentDensityForViewDensity(density: DensityId): ContentDensity {
  if (density === 'compact') return 'dense'
  if (density === 'relaxed') return 'spacious'
  return 'comfortable'
}

/** UI 密度档 → V2 密度（contentDensityOf 的逆：dense→compact 等）。 */
export function viewDensityForContentDensity(density: ContentDensity): DensityId {
  if (density === 'dense') return 'compact'
  if (density === 'spacious') return 'relaxed'
  return 'standard'
}

type MaskFieldKey = 'showDesc' | 'showTags' | 'showHealth'
const FIELD_TO_MASK_KEY: Record<MaskFieldKey, 'showDescription' | 'showTags' | 'showHealth'> = {
  showDesc: 'showDescription',
  showTags: 'showTags',
  showHealth: 'showHealth',
}

function readJsonObject(key: string): Record<string, unknown> | null {
  try {
    if (typeof window === 'undefined') return null
    const raw = readRaw(key)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

function asBool(value: unknown): boolean {
  return typeof value === 'boolean' ? value : true
}

function sanitizePatch(value: unknown): DisplayConfigPatch | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const obj = value as Record<string, unknown>
  const patch: DisplayConfigPatch = {}
  if (obj.layout === 'card' || obj.layout === 'launchpad' || obj.layout === 'list' || obj.layout === 'directory' || obj.layout === 'editorial') {
    patch.layout = obj.layout
  }
  if (obj.surface === 'minimal' || obj.surface === 'glow' || obj.surface === 'frosted' || obj.surface === 'terminal') {
    patch.surface = obj.surface
  }
  if (typeof obj.density === 'string') {
    const normalized = migrateDisplayConfig({ style: 'standard', density: obj.density }).density
    patch.density = normalized
  }
  if (obj.fields !== null && typeof obj.fields === 'object' && !Array.isArray(obj.fields)) {
    const f = obj.fields as Record<string, unknown>
    const fields: Partial<DisplayFields> = {}
    if (typeof f.showDesc === 'boolean') fields.showDesc = f.showDesc
    if (typeof f.showTags === 'boolean') fields.showTags = f.showTags
    if (typeof f.showHealth === 'boolean') fields.showHealth = f.showHealth
    if (Object.keys(fields).length > 0) patch.fields = fields
  }
  return Object.keys(patch).length > 0 ? patch : null
}

/** 与 global 的差异补丁（只存不同字段；全同返回 null，不占存储）。 */
function diffPatch(config: DisplayConfigV2, base: DisplayConfigV2): DisplayConfigPatch | null {
  const patch: DisplayConfigPatch = {}
  if (config.layout !== base.layout) patch.layout = config.layout
  if (config.surface !== base.surface) patch.surface = config.surface
  if (config.density !== base.density) patch.density = config.density
  const fields: Partial<DisplayFields> = {}
  if (config.fields.showDesc !== base.fields.showDesc) fields.showDesc = config.fields.showDesc
  if (config.fields.showTags !== base.fields.showTags) fields.showTags = config.fields.showTags
  if (config.fields.showHealth !== base.fields.showHealth) fields.showHealth = config.fields.showHealth
  if (Object.keys(fields).length > 0) patch.fields = fields
  return Object.keys(patch).length > 0 ? patch : null
}

function persistDisplayMode(state: DisplayModeStoreState): void {
  if (typeof window === 'undefined') return
  try {
    const payload: DisplayModePersisted = {
      version: 2,
      global: state.global,
      categoryOverrides: state.categoryOverrides,
    }
    writeRaw(DISPLAY_MODE_STORAGE_KEY, JSON.stringify(payload))
    // V2 写回即同步 Cookie（Cookie 是 SSR 权威；值是反向映射出的旧风格 id，
    // 与 setCardDisplayMode 提交时 writeHomeDiyState 写的值同源）。
    writeViewModeCookie(legacyModeForView(state.global.layout, state.global.surface, state.global.density))
  } catch {
    // 隐私模式 / 配额满：内存状态照常用，刷新即回退旧存储（不阻断主流程）。
  }
}

interface DisplayModeStoreState extends DisplayStoreState {
  hydrated: boolean
}

const INITIAL_STORE_STATE: DisplayModeStoreState = {
  global: { ...DEFAULT_DISPLAY_CONFIG, fields: { ...DEFAULT_DISPLAY_CONFIG.fields } },
  categoryOverrides: {},
  previewPatch: null,
  hydrated: false,
}

let storeState: DisplayModeStoreState = INITIAL_STORE_STATE
let didHydrate = false
const listeners = new Set<() => void>()

function emitDisplayModeChange(): void {
  for (const listener of listeners) listener()
}

function setStoreState(next: DisplayModeStoreState, persist: boolean): void {
  storeState = next
  if (persist) persistDisplayMode(next)
  emitDisplayModeChange()
}

function subscribeDisplayMode(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getDisplayModeSnapshot(): DisplayModeStoreState {
  return storeState
}

function getServerDisplayModeSnapshot(): DisplayModeStoreState {
  return INITIAL_STORE_STATE
}

/**
 * 启动水合：汇聚四路旧存储 + Cookie，迁移后写回新键。只跑一次；
 * 已有合法 V2 时直接采用，不再读旧键。旧键一律保留不动（回滚用）。
 */
export function hydrateDisplayMode(): void {
  if (typeof window === 'undefined' || didHydrate) return
  didHydrate = true

  // 路径 A：已有 V2——透传 + 修脏枚举，不碰旧键。
  const existing = readJsonObject(DISPLAY_MODE_STORAGE_KEY)
  if (existing && existing.version === 2 && existing.global !== null && typeof existing.global === 'object') {
    const global = migrateDisplayConfig(existing.global)
    const overrides: Record<string, DisplayConfigPatch> = {}
    if (existing.categoryOverrides !== null && typeof existing.categoryOverrides === 'object' && !Array.isArray(existing.categoryOverrides)) {
      for (const [categoryId, patch] of Object.entries(existing.categoryOverrides as Record<string, unknown>)) {
        const clean = sanitizePatch(patch)
        if (clean) setOwnRecordValue(overrides, categoryId, clean)
      }
    }
    setStoreState({ global, categoryOverrides: overrides, previewPatch: null, hydrated: true }, false)
    return
  }

  // 路径 B：无 V2——四路旧存储汇聚迁移。
  // 1) 风格：Cookie 优先（SSR 权威），其次 DIY v3，legacy v2/v1 兜底。
  const cookieMode = readClientViewModeCookie()
  const diyV3 = readJsonObject(DIY_STORAGE_KEY)
  const diyV2 = diyV3 ? null : readJsonObject(LEGACY_DIY_STORAGE_KEY_V2)
  const diyV1 = diyV3 || diyV2 ? null : readJsonObject(LEGACY_DIY_STORAGE_KEY_V1)
  const diy = diyV3 ?? diyV2 ?? diyV1
  const rawStyle = cookieMode ?? (typeof diy?.cardDisplayMode === 'string' ? diy.cardDisplayMode : undefined)
  const style = rawStyle !== undefined ? normalizeCardDisplayMode(rawStyle) : undefined

  // 2) 密度：用户偏好 cardDensity（readUserPreferences 已合并 legacy
  //    navhub_content_density，updatedAt===0 时旧键当初值）。命名空间注意：
  //    存储层 'compact' 映射 UI dense、'minimal' 映射 spacious，绝不与
  //    风格字符串混在一个归一函数里（研究报告 §2.2 密度命名碰撞警告）。
  const cardDensity = readUserPreferences().cardDensity
  const density = viewDensityForContentDensity(contentDensityOf(cardDensity))

  // 3) 字段：feature mask（旧版无 showHealth，缺省 true）。
  const mask = readJsonObject(FEATURE_MASK_STORAGE_KEY)
  const maskElements =
    mask?.cardElements !== null && typeof mask?.cardElements === 'object' && !Array.isArray(mask?.cardElements)
      ? (mask.cardElements as Record<string, unknown>)
      : {}
  const fields: DisplayFields = {
    showDesc: asBool(maskElements.showDescription),
    showTags: asBool(maskElements.showTags),
    showHealth: asBool(maskElements.showHealth),
  }

  const global = migrateDisplayConfig({
    style: style ?? 'standard',
    density,
    showDesc: fields.showDesc,
    showTags: fields.showTags,
    showHealth: fields.showHealth,
  })

  // 4) 分类覆盖：DIY 的 categoryDensityOverrides 逐分类走同一映射表，
  //    只存与 global 不同的字段。
  const categoryOverrides: Record<string, DisplayConfigPatch> = {}
  const rawOverrides =
    diy?.categoryDensityOverrides !== null &&
    typeof diy?.categoryDensityOverrides === 'object' &&
    !Array.isArray(diy?.categoryDensityOverrides)
      ? (diy.categoryDensityOverrides as Record<string, unknown>)
      : {}
  for (const [categoryId, rawMode] of Object.entries(rawOverrides)) {
    if (typeof rawMode !== 'string') continue
    const patch = diffPatch(migrateDisplayConfig(rawMode), global)
    if (patch) setOwnRecordValue(categoryOverrides, categoryId, patch)
  }

  setStoreState({ global, categoryOverrides, previewPatch: null, hydrated: true }, true)
}

/** 测试专用：复位内存状态（生产代码不要调用）。 */
export function __resetDisplayModeForTests(): void {
  storeState = INITIAL_STORE_STATE
  didHydrate = false
}

export interface UseDisplayModeResult {
  /** 全局 V2 配置（未叠加分类覆盖与预览）。 */
  config: DisplayConfigV2
  /** 有效视图：global + 分类覆盖 + 预览补丁合并后经 resolver 算出。 */
  resolved: ResolvedView
  /** 当前预览补丁（null = 无预览）。 */
  previewPatch: DisplayConfigPatch | null
  hydrated: boolean
  setLayout: (layout: LayoutId) => void
  setSurface: (surface: SurfaceId) => void
  setDensity: (density: DensityId) => void
  setField: (key: MaskFieldKey, value: boolean) => void
  /** 悬停预览：density 会被剥掉（密度预览只走 data-density 属性通道）。 */
  setPreview: (patch: DisplayConfigPatch | null) => void
  clearPreview: () => void
  /** 一键恢复默认：一次提交（一个 V2 写回 + 一次 legacy 同步），不拆成多次提交。 */
  resetToDefault: () => void
}

/**
 * 展示分层状态 hook。categoryId 为空时不取分类覆盖。
 * 提交动作同时同步三处旧机制，保证「面板改了，页面立刻变样」：
 * layout/surface → setCardDisplayMode（反向映射的旧风格 id，Cookie 由
 * writeHomeDiyState 与 persistDisplayMode 双路同步为同一值）；
 * density → setDensity（用户偏好 → <html data-density> 属性通道）；
 * fields → feature mask 双写（卡片渲染只读 mask）。
 */
export function useDisplayMode(categoryId?: string | null): UseDisplayModeResult {
  const state = useSyncExternalStore(
    subscribeDisplayMode,
    getDisplayModeSnapshot,
    getServerDisplayModeSnapshot,
  )
  const { setCardDisplayMode } = useHomeDIY()
  const { setDensity: setContentDensity } = useDensity()

  useEffect(() => {
    hydrateDisplayMode()
  }, [])

  const resolved = resolveEffectiveView(state, categoryId ?? null)

  const applyGlobal = useCallback(
    (patch: DisplayConfigPatch) => {
      const next: DisplayConfigV2 = {
        version: 2,
        layout: patch.layout ?? storeState.global.layout,
        surface: patch.surface ?? storeState.global.surface,
        density: patch.density ?? storeState.global.density,
        fields: {
          showDesc: patch.fields?.showDesc ?? storeState.global.fields.showDesc,
          showTags: patch.fields?.showTags ?? storeState.global.fields.showTags,
          showHealth: patch.fields?.showHealth ?? storeState.global.fields.showHealth,
        },
      }
      setStoreState({ ...storeState, global: next, previewPatch: null }, true)
      return next
    },
    [],
  )

  const setLayout = useCallback(
    (layout: LayoutId) => {
      const next = applyGlobal({ layout })
      setCardDisplayMode(legacyModeForView(next.layout, next.surface, next.density))
    },
    [applyGlobal, setCardDisplayMode],
  )

  const setSurface = useCallback(
    (surface: SurfaceId) => {
      const next = applyGlobal({ surface })
      setCardDisplayMode(legacyModeForView(next.layout, next.surface, next.density))
    },
    [applyGlobal, setCardDisplayMode],
  )

  const setDensity = useCallback(
    (density: DensityId) => {
      const next = applyGlobal({ density })
      // 密度提交只走属性通道：偏好 → DensityProvider → <html data-density>。
      // 不进 DiyPreviewPatch，也不直接写 document 属性（Provider 是唯一写方）。
      setContentDensity(contentDensityForViewDensity(next.density))
    },
    [applyGlobal, setContentDensity],
  )

  const setField = useCallback(
    (key: MaskFieldKey, value: boolean) => {
      const fields: Partial<DisplayFields> = {}
      fields[key] = value
      applyGlobal({ fields })
      // 双写 feature mask：卡片渲染只读 mask，只写 V2 卡片看不到变化。
      toggleCardElementMask(FIELD_TO_MASK_KEY[key], value)
    },
    [applyGlobal],
  )

  const setPreview = useCallback((patch: DisplayConfigPatch | null) => {
    if (!patch) {
      setStoreState({ ...storeState, previewPatch: null }, false)
      setHomeDiyPreview(null)
      return
    }
    // 密度预览通道唯一：previewPatch 永远不带 density（剥掉，注释见文件头）。
    const { density: _previewDensityIgnored, ...rest } = patch
    void _previewDensityIgnored
    const previewPatch: DisplayConfigPatch = rest
    const merged = {
      layout: previewPatch.layout ?? storeState.global.layout,
      surface: previewPatch.surface ?? storeState.global.surface,
      density: storeState.global.density,
    }
    setStoreState({ ...storeState, previewPatch }, false)
    // 同一次调用把分层字段与旧风格一起写进 DiyPreviewPatch：legacy 渲染
    // 靠 cardDisplayMode 预览，网格 data-* 靠 display store 预览。
    setHomeDiyPreview({
      cardDisplayMode: legacyModeForView(merged.layout, merged.surface, merged.density),
      layout: previewPatch.layout,
      surface: previewPatch.surface,
      fields: previewPatch.fields,
    })
  }, [])

  const clearPreview = useCallback(() => {
    setStoreState({ ...storeState, previewPatch: null }, false)
    setHomeDiyPreview(null)
  }, [])

  const resetToDefault = useCallback(() => {
    const next: DisplayConfigV2 = {
      ...DEFAULT_DISPLAY_CONFIG,
      fields: { ...DEFAULT_DISPLAY_CONFIG.fields },
    }
    setStoreState({ ...storeState, global: next, previewPatch: null }, true)
    setHomeDiyPreview(null)
    // 一次 legacy 同步：card×minimal/standard → standard；密度回 comfortable。
    setCardDisplayMode('standard')
    setContentDensity('comfortable')
    toggleCardElementMask('showDescription', true)
    toggleCardElementMask('showTags', true)
    toggleCardElementMask('showHealth', true)
  }, [setCardDisplayMode, setContentDensity])

  return {
    config: state.global,
    resolved,
    previewPatch: state.previewPatch,
    hydrated: state.hydrated,
    setLayout,
    setSurface,
    setDensity,
    setField,
    setPreview,
    clearPreview,
    resetToDefault,
  }
}
