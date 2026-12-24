'use client'

import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { getBrowserStorage, readRaw, removeRaw, writeRaw } from '../browser-storage'


interface ModuleWindowSize {
  /** 12 栅格列宽跨度：4 (1/3 宽) ~ 12 (全宽)，默认 12 */
  colSpan?: number
  /** 模块窗口内容区高度上限（像素）：200 ~ 1200，undefined 表示自适应全展开 */
  heightPx?: number
}

type ModuleWindowSizeMap = Record<string, ModuleWindowSize>


/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 容器 id 为原型名时顺序/覆盖会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export const MODULE_SIZES_STORAGE_KEY = 'navhub_module_window_sizes_v1'

const EMPTY_SIZES: ModuleWindowSizeMap = {}

let sharedSizes: ModuleWindowSizeMap = EMPTY_SIZES
let hydrated = false
const listeners = new Set<() => void>()
let diskPersistTimer: ReturnType<typeof setTimeout> | null = null

// 通知全部模块尺寸监听方（尺寸已变）
function emitChange() {
  for (const listener of listeners) {
    listener()
  }
}

/**
 * 订阅模块尺寸变化：返回取消订阅函数。
 * @param listener 变化回调
 * @returns 取消订阅函数
 */
export function subscribeModuleSizes(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// 取全部模块尺寸快照（共享内存态）
export function getModuleSizesSnapshot(): ModuleWindowSizeMap {
  return sharedSizes
}

// 取服务端渲染用的模块尺寸快照：永远返回空尺寸表
export function getServerModuleSizesSnapshot(): ModuleWindowSizeMap {
  return EMPTY_SIZES
}

interface ModuleWindowSizeSnapshot {
  colSpan: number
  heightPx?: number
  isCustomSized: boolean
}

const moduleSnapshotCache = new Map<string, ModuleWindowSizeSnapshot>()
const serverSnapshotCache = new Map<string, ModuleWindowSizeSnapshot>()

// 取服务端渲染用的单个模块尺寸快照：按默认值生成并缓存复用
function getServerModuleSnapshot(
  defaultCol: number,
  defaultHeight?: number
): ModuleWindowSizeSnapshot {
  const key = `${defaultCol}:${defaultHeight ?? ''}`
  let cached = serverSnapshotCache.get(key)
  if (!cached) {
    cached = { colSpan: defaultCol, heightPx: defaultHeight, isCustomSized: false }
    serverSnapshotCache.set(key, cached)
  }
  return cached
}

/**
 * 取单个模块的尺寸快照：无自定义尺寸时用默认值，isCustomSized 标记是否偏离默认；同值返回缓存对象。
 * @param moduleId 模块 id
 * @param defaultCol 默认列宽
 * @param defaultHeight 默认高度
 * @returns 模块尺寸快照
 */
export function getModuleSizeSnapshot(
  moduleId: string,
  defaultCol: number,
  defaultHeight?: number
): ModuleWindowSizeSnapshot {
  const entry = sharedSizes[moduleId]
  const colSpan = entry?.colSpan ?? defaultCol
  const heightPx = entry?.heightPx ?? defaultHeight
  const isCustomSized = Boolean(
    (entry?.colSpan !== undefined && entry.colSpan !== defaultCol) ||
      (entry?.heightPx !== undefined && entry.heightPx !== defaultHeight)
  )

  const cached = moduleSnapshotCache.get(moduleId)
  if (
    cached &&
    cached.colSpan === colSpan &&
    cached.heightPx === heightPx &&
    cached.isCustomSized === isCustomSized
  ) {
    return cached
  }

  const nextSnap: ModuleWindowSizeSnapshot = { colSpan, heightPx, isCustomSized }
  moduleSnapshotCache.set(moduleId, nextSnap)
  return nextSnap
}

// 列宽夹取：非法返回 undefined，合法夹到 3–12 列
function clampColSpan(col?: number): number | undefined {
  if (typeof col !== 'number' || !Number.isFinite(col)) return undefined
  return Math.max(3, Math.min(12, Math.round(col)))
}

// 高度夹取：非法或 ≤0 返回 undefined，合法夹到 160–1400px
function clampHeightPx(h?: number): number | undefined {
  if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) return undefined
  return Math.max(160, Math.min(1400, Math.round(h)))
}

// 清洗模块尺寸表：非法条目丢弃，列宽/高度分别夹取，全空返回空表
function sanitizeSizeMap(raw: unknown): ModuleWindowSizeMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return EMPTY_SIZES
  const next: ModuleWindowSizeMap = {}
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !val || typeof val !== 'object') continue
    const v = val as { colSpan?: unknown; heightPx?: unknown }
    const colSpan = clampColSpan(typeof v.colSpan === 'number' ? v.colSpan : undefined)
    const heightPx = clampHeightPx(typeof v.heightPx === 'number' ? v.heightPx : undefined)
    if (colSpan !== undefined || heightPx !== undefined) {
      setOwnRecordValue(next, key, {
        ...(colSpan !== undefined ? { colSpan } : {}),
        ...(heightPx !== undefined ? { heightPx } : {}),
      })
    }
  }
  return Object.keys(next).length > 0 ? next : EMPTY_SIZES
}

// 安排一次防抖落盘：80ms 后写 localStorage，空表时删键，写失败只保留内存态
function scheduleDiskPersist(sizes: ModuleWindowSizeMap) {
  if (typeof window === 'undefined' || !getBrowserStorage()) return
  if (diskPersistTimer) {
    clearTimeout(diskPersistTimer)
    diskPersistTimer = null
  }
  diskPersistTimer = setTimeout(() => {
    diskPersistTimer = null
    try {
      if (Object.keys(sizes).length === 0) {
        removeRaw(MODULE_SIZES_STORAGE_KEY)
      } else {
        writeRaw(MODULE_SIZES_STORAGE_KEY, JSON.stringify(sizes))
      }
    } catch {
      // 隐私模式或存储配额满时仅保留内存态生效
    }
  }, 80)
}

// 更新模块尺寸内存态并通知监听方，默认安排防抖落盘
function persistSizes(next: ModuleWindowSizeMap, writeToDisk = true) {
  sharedSizes = next
  if (writeToDisk) {
    scheduleDiskPersist(next)
  }
  emitChange()
}

// 从 localStorage 恢复模块尺寸：只执行一次，解析失败保持默认尺寸
export function hydrateModuleSizes(): void {
  if (hydrated || typeof window === 'undefined') return
  hydrated = true
  try {
    const raw = readRaw(MODULE_SIZES_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    const cleaned = sanitizeSizeMap(parsed)
    if (Object.keys(cleaned).length > 0) {
      sharedSizes = cleaned
      emitChange()
    }
  } catch {
    // 解析失败时保持默认尺寸
  }
}

/**
 * 设置单个模块的窗口尺寸：列宽/高度分别夹取，与默认值相同则不存（改回默认即删条目），无变化不通知。
 * @param moduleId 模块 id
 * @param patch 尺寸补丁（列宽/高度二选一或都给）
 * @param defaults 默认尺寸，默认列宽 12
 * @param persistToDisk 是否落盘，默认 true
 */
export function setModuleWindowSize(
  moduleId: string,
  patch: Partial<ModuleWindowSize>,
  defaults: { colSpan?: number; heightPx?: number } = { colSpan: 12 },
  persistToDisk = true
): void {
  if (!moduleId) return
  const current = sharedSizes[moduleId] || {}
  const mergedCol =
    'colSpan' in patch ? clampColSpan(patch.colSpan) : current.colSpan
  const mergedHeight =
    'heightPx' in patch ? clampHeightPx(patch.heightPx) : current.heightPx

  const effectiveCol = mergedCol === (defaults.colSpan ?? 12) ? undefined : mergedCol
  const effectiveHeight = mergedHeight === defaults.heightPx ? undefined : mergedHeight

  if (effectiveCol === undefined && effectiveHeight === undefined) {
    if (!Object.hasOwn(sharedSizes, moduleId)) return
    const next = { ...sharedSizes }
    delete next[moduleId]
    persistSizes(Object.keys(next).length > 0 ? next : EMPTY_SIZES, persistToDisk)
    return
  }

  const nextEntry: ModuleWindowSize = {
    ...(effectiveCol !== undefined ? { colSpan: effectiveCol } : {}),
    ...(effectiveHeight !== undefined ? { heightPx: effectiveHeight } : {}),
  }

  if (
    current.colSpan === nextEntry.colSpan &&
    current.heightPx === nextEntry.heightPx
  ) {
    return
  }

  persistSizes(
    {
      ...sharedSizes,
      [moduleId]: nextEntry,
    },
    persistToDisk
  )
}

// 重置单个模块的窗口尺寸：删条目并清快照缓存，无该模块时无操作
export function resetModuleWindowSize(moduleId: string): void {
  if (!moduleId || !Object.hasOwn(sharedSizes, moduleId)) return
  const next = { ...sharedSizes }
  delete next[moduleId]
  moduleSnapshotCache.delete(moduleId)
  persistSizes(Object.keys(next).length > 0 ? next : EMPTY_SIZES, true)
}

// 重置全部模块的窗口尺寸：清快照缓存并写回空表
export function resetAllModuleWindowSizes(): void {
  if (Object.keys(sharedSizes).length === 0) return
  moduleSnapshotCache.clear()
  persistSizes(EMPTY_SIZES, true)
}

/**
 * 单个模块的窗口尺寸 Hook：订阅共享尺寸存储，返回当前列宽/高度、是否自定义尺寸与设置/重置方法。
 * @param moduleId 模块 id
 * @param defaults 默认尺寸，默认列宽 12
 * @returns 列宽、高度、是否自定义、setSize 与 resetSize
 */
export function useModuleWindowSize(
  moduleId: string,
  defaults: { colSpan?: number; heightPx?: number } = { colSpan: 12 }
) {
  const defaultCol = defaults.colSpan ?? 12
  const defaultHeight = defaults.heightPx

  const getSnapshot = useCallback(
    () => getModuleSizeSnapshot(moduleId, defaultCol, defaultHeight),
    [moduleId, defaultCol, defaultHeight]
  )

  const getServerSnapshot = useCallback(
    () => getServerModuleSnapshot(defaultCol, defaultHeight),
    [defaultCol, defaultHeight]
  )

  const { colSpan, heightPx, isCustomSized } = useSyncExternalStore(
    subscribeModuleSizes,
    getSnapshot,
    getServerSnapshot
  )

  useEffect(() => {
    hydrateModuleSizes()
  }, [])

  const setSize = useCallback(
    (patch: Partial<ModuleWindowSize>, persistToDisk = true) => {
      setModuleWindowSize(
        moduleId,
        patch,
        {
          colSpan: defaultCol,
          heightPx: defaults.heightPx,
        },
        persistToDisk
      )
    },
    [moduleId, defaultCol, defaults.heightPx]
  )

  const resetSize = useCallback(() => {
    resetModuleWindowSize(moduleId)
  }, [moduleId])

  return {
    colSpan,
    heightPx,
    isCustomSized,
    setSize,
    resetSize,
  }
}

/**
 * 全部模块的窗口尺寸 Hook：订阅共享尺寸存储，挂载时恢复一次本地尺寸，返回尺寸表、自定义数量与设置/重置方法。
 * @returns 尺寸表、自定义数量、setModuleWindowSize 与重置方法
 */
export function useAllModuleWindowSizes() {
  const sizes = useSyncExternalStore(
    subscribeModuleSizes,
    getModuleSizesSnapshot,
    getServerModuleSizesSnapshot
  )

  useEffect(() => {
    hydrateModuleSizes()
  }, [])

  return {
    sizes,
    customSizedCount: Object.keys(sizes).length,
    setModuleWindowSize,
    resetModuleWindowSize,
    resetAllModuleWindowSizes,
  }
}
