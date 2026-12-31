/**
 * 找相似查询历史（`navhub.similar.history.v1`）单一读写事实源。
 *
 * 阶段 2 收口前该键与读写逻辑在 `search-palette-similar-tab.tsx`、
 * `ai-finder-dialog.tsx`、`similar-hub-client.tsx` 三处重复实现；
 * 统一收归此处，隐私模式静默忽略。
 */
import { readRaw, writeRaw } from '@/lib/browser-storage'

export const RECENT_SIMILAR_HISTORY_KEY = 'navhub.similar.history.v1'
export const MAX_SIMILAR_HISTORY_ITEMS = 8

export function readSimilarHistory(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = readRaw(RECENT_SIMILAR_HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, MAX_SIMILAR_HISTORY_ITEMS)
      : []
  } catch {
    return []
  }
}

export function writeSimilarHistory(items: string[]): void {
  if (typeof window === 'undefined') return
  try {
    writeRaw(RECENT_SIMILAR_HISTORY_KEY, JSON.stringify(items.slice(0, MAX_SIMILAR_HISTORY_ITEMS)))
  } catch {
    // 隐私模式静默忽略
  }
}
