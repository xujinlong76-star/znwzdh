/**
 * 匿名态账号页的本机数据快照（P1-⑫，纯函数，可单测）。
 *
 * 只读本机 localStorage 的真实计数，不碰云端、不编数：
 * - 收藏：`parseFavorites` 区分「没有数据」与「存储损坏读不出来」，
 *   损坏时计数为 null 并置 corrupt，不伪造成 0 条。
 * - 追剧清单：逐条过 `sanitizeWatchEntry`，无效条目不计入；原始串
 *   不是数组或解析失败时置 corrupt，不伪造成 0 部。
 * - 存储本身读不到（隐私模式 / 配额）时 `readable` 为 false。
 */
import { FAVORITES_STORAGE_KEY, parseFavorites } from './favorites-storage'
import { sanitizeWatchEntry, WATCHLIST_STORAGE_KEY } from './watchlist'

/** 只读存储的最小口：单元测试用假 store 注入，真机走 localStorage。 */
export interface LocalSnapshotStore {
  getItem(key: string): string | null
}

export interface AnonymousSnapshot {
  favoritesCount: number | null
  favoritesCorrupt: boolean
  watchlistCount: number | null
  watchlistCorrupt: boolean
  readable: boolean
}

export function readAnonymousSnapshot(store: LocalSnapshotStore): AnonymousSnapshot {
  const snapshot: AnonymousSnapshot = {
    favoritesCount: null,
    favoritesCorrupt: false,
    watchlistCount: null,
    watchlistCorrupt: false,
    readable: true,
  }
  try {
    const fav = parseFavorites(store.getItem(FAVORITES_STORAGE_KEY))
    snapshot.favoritesCorrupt = fav.corrupt
    snapshot.favoritesCount = fav.corrupt ? null : fav.items.length
  } catch {
    snapshot.readable = false
  }
  try {
    const raw = store.getItem(WATCHLIST_STORAGE_KEY)
    if (raw === null || raw === '') {
      snapshot.watchlistCount = 0
    } else {
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        parsed = undefined
      }
      if (parsed === undefined || !Array.isArray(parsed)) {
        snapshot.watchlistCorrupt = true
      } else {
        snapshot.watchlistCount = parsed.filter((entry) => sanitizeWatchEntry(entry) !== null).length
      }
    }
  } catch {
    snapshot.readable = false
  }
  return snapshot
}
