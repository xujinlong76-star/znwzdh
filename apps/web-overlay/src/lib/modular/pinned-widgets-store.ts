'use client'

/**
 * 桌面角落固定微件存储（A3）：
 * 用户可从「🧩 小组件盒」中把最多 2 个常用微件钉在首页角落（可折叠为 36px 迷你条），
 * 存储键持久化在本机 localStorage，并由懒加载组件按需挂载（0 首屏体积）。
 */
import { useEffect, useState } from 'react'
import { getBrowserStorage, onStorageChange, readRaw, writeRaw } from '../browser-storage'


type WidgetType = string

export const PINNED_WIDGETS_STORAGE_KEY = 'navhub.pinnedCornerWidgets.v1'
export const PINNED_WIDGETS_EVENT = 'navhub:pinned-widgets-changed'
export const MAX_PINNED_CORNER_WIDGETS = 2

interface PinnedCornerWidget {
  type: WidgetType
  collapsed: boolean
}

export interface KeyValueStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const KNOWN_WIDGET_TYPES = new Set<string>([
  'clock-pomodoro',
  'weather-clock',
  'markdown-notes',
  'speculative-terminal',
  'favorites-dock',
  'quick-search',
  'quick-tools',
  'trending-radar',
  'hyperbolic-radar',
  'system-metrics',
  'github-heatmap',
])

/**
 * 解析角落固定小组件列表：空值、解析失败或非数组返回空数组；只留已知类型、去重、上限 MAX_PINNED_CORNER_WIDGETS 个。
 * @param raw 存储的原始字符串
 * @returns 解析后的固定小组件列表
 */
export function parsePinnedWidgets(raw: string | null): PinnedCornerWidget[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    const result: PinnedCornerWidget[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const candidate = item as { type?: unknown; collapsed?: unknown }
      if (typeof candidate.type !== 'string' || !KNOWN_WIDGET_TYPES.has(candidate.type)) continue
      if (seen.has(candidate.type)) continue
      seen.add(candidate.type)
      result.push({
        type: candidate.type as WidgetType,
        collapsed: Boolean(candidate.collapsed),
      })
      if (result.length >= MAX_PINNED_CORNER_WIDGETS) break
    }
    return result
  } catch {
    // 损坏的旧快照安全回退为空数组，不阻断页面启动
    return []
  }
}

/**
 * 切换角落固定：已固定则取消固定，未固定则追加（超上限时从头部丢弃最旧的）。
 * @param current 当前固定列表
 * @param type 待切换的小组件类型
 * @param maxItems 上限，默认 MAX_PINNED_CORNER_WIDGETS
 * @returns 切换后的固定列表
 */
export function applyPinCornerWidget(
  current: PinnedCornerWidget[],
  type: WidgetType,
  maxItems = MAX_PINNED_CORNER_WIDGETS,
): PinnedCornerWidget[] {
  const existing = current.find((item) => item.type === type)
  if (existing) {
    return current.filter((item) => item.type !== type)
  }
  const next: PinnedCornerWidget[] = [...current, { type, collapsed: false }]
  return next.slice(-Math.max(1, maxItems))
}

// 切换指定角落小组件的折叠态，其余原样返回
export function applyTogglePinnedCollapse(
  current: PinnedCornerWidget[],
  type: WidgetType,
): PinnedCornerWidget[] {
  return current.map((item) =>
    item.type === type ? { ...item, collapsed: !item.collapsed } : item,
  )
}

// 从本机存储读角落固定小组件：无存储或异常返回空列表
export function loadPinnedCornerWidgets(storage?: KeyValueStorageLike): PinnedCornerWidget[] {
  const target = storage ?? (typeof window !== 'undefined' ? getBrowserStorage() : undefined)
  if (!target) return []
  try {
    return parsePinnedWidgets(readRaw(PINNED_WIDGETS_STORAGE_KEY, target))
  } catch {
    // 无痕或存储禁用时返回空列表
    return []
  }
}

/**
 * 保存角落固定小组件：截断到上限后写 localStorage 并派发同步事件，写失败只保留内存态。
 * @param items 待保存的固定列表
 * @param storage 存储对象，默认经统一持久化层探测
 * @returns 实际保存的列表
 */
export function savePinnedCornerWidgets(
  items: PinnedCornerWidget[],
  storage?: KeyValueStorageLike,
): PinnedCornerWidget[] {
  const normalized = items.slice(-MAX_PINNED_CORNER_WIDGETS)
  const target = storage ?? (typeof window !== 'undefined' ? getBrowserStorage() : undefined)
  if (target) {
    try {
      writeRaw(PINNED_WIDGETS_STORAGE_KEY, JSON.stringify(normalized), target)
    } catch {
      // 存储配额满时仅保留内存与本次会话反馈
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PINNED_WIDGETS_EVENT, { detail: normalized }))
  }
  return normalized
}

// 切换角落固定并保存：读、切换、写一条龙
export function togglePinCornerWidget(type: WidgetType): PinnedCornerWidget[] {
  const next = applyPinCornerWidget(loadPinnedCornerWidgets(), type)
  return savePinnedCornerWidgets(next)
}

// 切换角落小组件折叠态并保存：读、切换、写一条龙
export function toggleCollapseCornerWidget(type: WidgetType): PinnedCornerWidget[] {
  const next = applyTogglePinnedCollapse(loadPinnedCornerWidgets(), type)
  return savePinnedCornerWidgets(next)
}

/**
 * 角落固定小组件 Hook：挂载时读本机存储，监听同步事件与 storage 事件跨标签同步，返回固定列表与切换方法。
 * @returns mounted 是否已挂载、pinned 固定列表、togglePin/toggleCollapse/unpin
 */
export function usePinnedCornerWidgets(): {
  mounted: boolean
  pinned: PinnedCornerWidget[]
  togglePin: (type: WidgetType) => void
  toggleCollapse: (type: WidgetType) => void
  unpin: (type: WidgetType) => void
} {
  const [mounted, setMounted] = useState(false)
  const [pinned, setPinned] = useState<PinnedCornerWidget[]>([])

  useEffect(() => {
    setMounted(true)
    setPinned(loadPinnedCornerWidgets())
    // 同步事件回调：用事件携带的列表更新固定态，无列表时重读本机存储
    const handleSync = (event: Event) => {
      const detail = (event as CustomEvent<PinnedCornerWidget[]>).detail
      setPinned(Array.isArray(detail) ? detail : loadPinnedCornerWidgets())
    }
    // storage 事件回调：固定键变化时重读本机存储（跨标签同步）
    const handleStorage = (event: StorageEvent) => {
      if (event.key === PINNED_WIDGETS_STORAGE_KEY) {
        setPinned(loadPinnedCornerWidgets())
      }
    }
    window.addEventListener(PINNED_WIDGETS_EVENT, handleSync)
    const offStorageChange = onStorageChange(handleStorage)
    return () => {
      window.removeEventListener(PINNED_WIDGETS_EVENT, handleSync)
      offStorageChange()
    }
  }, [])

  return {
    mounted,
    pinned,
    // 切换指定类型的角落固定
    togglePin: (type: WidgetType) => {
      setPinned(togglePinCornerWidget(type))
    },
    // 切换指定角落小组件的折叠态
    toggleCollapse: (type: WidgetType) => {
      setPinned(toggleCollapseCornerWidget(type))
    },
    // 取消固定指定类型的小组件
    unpin: (type: WidgetType) => {
      const next = loadPinnedCornerWidgets().filter((item) => item.type !== type)
      setPinned(savePinnedCornerWidgets(next))
    },
  }
}
