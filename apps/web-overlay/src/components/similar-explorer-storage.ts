import { readRaw, writeRaw } from '@/lib/browser-storage'

/**
 * similar-sites-explorer 本地存储读写辅助（行数棘轮拆分）。
 */
export const FEEDBACK_STORAGE_KEY = 'navhub.similar.feedback.v1'
export const CUSTOM_QUICKPINS_KEY = 'navhub.custom.quickpins.v1'

export function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export function readFeedbackMap(): Record<string, 'up' | 'down'> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = readRaw(FEEDBACK_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, 'up' | 'down'>) : {}
  } catch {
    return {}
  }
}

export function writeFeedbackMap(map: Record<string, 'up' | 'down'>) {
  if (typeof window === 'undefined') return
  try {
    writeRaw(FEEDBACK_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // 隐私模式静默忽略
  }
}

export function readPinnedMap(): Record<string, boolean> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = readRaw(CUSTOM_QUICKPINS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return {}
    const out: Record<string, boolean> = {}
    for (const item of parsed) {
      if (item && typeof item.id === 'string') setOwnRecordValue(out, item.id, true)
    }
    return out
  } catch {
    return {}
  }
}
