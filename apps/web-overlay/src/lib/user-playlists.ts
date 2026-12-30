import type { NavigationSubItem } from '@/types/navigation'
import { getBrowserStorage, readRaw, writeRaw, writeRawOrThrow } from '@/lib/browser-storage'

interface UserPlaylist {
  id: string
  title: string
  description?: string
  isSystem?: boolean
  items: NavigationSubItem[]
  createdAt: string
  updatedAt: string
}

export const WATCH_LATER_ID = 'watch-later'
export const FAVORITES_PLAYLIST_ID = 'video-favorites'
const STORAGE_KEY = 'devops_user_video_playlists_v1'
export const PLAYLIST_UPDATE_EVENT = 'devops:playlists:updated'

let _cachedPlaylists: UserPlaylist[] | null = null;

/**
 * 使播放列表内存缓存失效（下次读取重新从存储加载）。
 * @returns 无返回值
 */
export function invalidatePlaylistsCache(): void {
  _cachedPlaylists = null;
}

// 广播播放列表变更事件，通知订阅的组件刷新
function notifySubscribers(): void {
  if (typeof window !== 'undefined' && window.dispatchEvent) {
    window.dispatchEvent(new CustomEvent(PLAYLIST_UPDATE_EVENT))
  }
}

// 生成两个系统默认播放列表：稍后再看与我的收藏
function initializeDefaultPlaylists(): UserPlaylist[] {
  const now = new Date().toISOString()
  return [
    {
      id: WATCH_LATER_ID,
      title: '稍后再看',
      description: '存放待学习的技术视频队列',
      isSystem: true,
      items: [],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: FAVORITES_PLAYLIST_ID,
      title: '我的收藏',
      description: '个人星标与高质量技术精选',
      isSystem: true,
      items: [],
      createdAt: now,
      updatedAt: now,
    },
  ]
}

// 清洗存量播单：旧版本/手工改动写入的脏结构（非数组、null 条目、缺 items）
// 不得让读取崩掉，也不得把其中仍有效的播单整表丢弃。非数组返回 null，
// 调用方回落默认表且不覆盖原存量；数组内只保留形态可用的条目。
function sanitizePlaylists(parsed: unknown): UserPlaylist[] | null {
  if (!Array.isArray(parsed)) return null
  const now = new Date().toISOString()
  const lists: UserPlaylist[] = []
  const seen = new Set<string>()
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as Partial<UserPlaylist>
    if (typeof raw.id !== 'string' || !raw.id || seen.has(raw.id)) continue
    seen.add(raw.id)
    const items = Array.isArray(raw.items)
      ? raw.items.filter(
          (item): item is NavigationSubItem =>
            !!item && typeof item === 'object' && typeof item.id === 'string' && !!item.id,
        )
      : []
    lists.push({
      id: raw.id,
      title: typeof raw.title === 'string' && raw.title ? raw.title : '未命名播单',
      description: typeof raw.description === 'string' ? raw.description : undefined,
      isSystem: raw.isSystem === true,
      items,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
    })
  }
  return lists
}

/**
 * Retrieves all user playlists, ensuring default system lists exist.
 */
export function getUserPlaylists(): UserPlaylist[] {
  if (_cachedPlaylists) return _cachedPlaylists
  const storage = getBrowserStorage()
  if (!storage) return initializeDefaultPlaylists()

  try {
    const raw = readRaw(STORAGE_KEY, storage)
    if (!raw) {
      const defaults = initializeDefaultPlaylists()
      writeRawOrThrow(STORAGE_KEY, JSON.stringify(defaults), storage)
      return defaults
    }
    const lists = sanitizePlaylists(JSON.parse(raw))
    if (!lists) return initializeDefaultPlaylists()
    // Ensure system lists exist
    if (!lists.some(l => l.id === WATCH_LATER_ID)) {
      lists.unshift({
        id: WATCH_LATER_ID,
        title: '稍后再看',
        description: '存放待学习的技术视频队列',
        isSystem: true,
        items: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
    }
    _cachedPlaylists = lists
    return lists
  } catch {
    return initializeDefaultPlaylists()
  }
}

// 保存播放列表：只有真正落盘才更新缓存并广播变更。写入失败（配额满/
// 存储不可用）如实返回 false 并失效缓存——调用方原地改过列表，失效后
// 下次读取从存储重载回滚，绝不让当页假显已保存、刷新后静默丢失。
function savePlaylists(lists: UserPlaylist[]): boolean {
  const storage = getBrowserStorage()
  let ok = false
  if (storage) {
    try {
      ok = writeRaw(STORAGE_KEY, JSON.stringify(lists), storage)
    } catch {
      ok = false
    }
  }
  if (!ok) {
    _cachedPlaylists = null
    return false
  }
  _cachedPlaylists = lists
  notifySubscribers()
  return true
}

/**
 * Gets a playlist by ID.
 */
export function getPlaylistById(id: string): UserPlaylist | null {
  const lists = getUserPlaylists()
  return lists.find(l => l.id === id) || null
}

/**
 * Creates a new custom user playlist.
 */
export function createPlaylist(title: string, description?: string): UserPlaylist | null {
  const lists = getUserPlaylists()
  const now = new Date().toISOString()
  const newPlaylist: UserPlaylist = {
    id: `playlist-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: title.trim() || '新建播单',
    description: description?.trim(),
    isSystem: false,
    items: [],
    createdAt: now,
    updatedAt: now,
  }
  lists.push(newPlaylist)
  return savePlaylists(lists) ? newPlaylist : null
}

/**
 * Deletes a custom playlist (system playlists cannot be deleted).
 */
export function deletePlaylist(id: string): boolean {
  if (id === WATCH_LATER_ID || id === FAVORITES_PLAYLIST_ID) {
    return false
  }
  const lists = getUserPlaylists()
  const filtered = lists.filter(l => l.id !== id)
  if (filtered.length !== lists.length) {
    return savePlaylists(filtered)
  }
  return false
}

/**
 * Renames or updates description of a custom playlist.
 */
export function updatePlaylistMeta(id: string, title: string, description?: string): boolean {
  const lists = getUserPlaylists()
  const target = lists.find(l => l.id === id)
  if (!target) return false

  target.title = title.trim() || target.title
  if (description !== undefined) {
    target.description = description.trim()
  }
  target.updatedAt = new Date().toISOString()
  return savePlaylists(lists)
}

/**
 * Adds a video item to a playlist.
 */
export function addToPlaylist(playlistId: string, item: NavigationSubItem): boolean {
  const lists = getUserPlaylists()
  const playlist = lists.find(l => l.id === playlistId)
  if (!playlist) return false

  // Avoid duplicates in the same list（已在表中视为成功，幂等）
  if (playlist.items.some(existing => existing.id === item.id)) return true
  playlist.items.push(item)
  playlist.updatedAt = new Date().toISOString()
  return savePlaylists(lists)
}

/**
 * Removes a video item from a playlist.
 */
export function removeFromPlaylist(playlistId: string, itemId: string): boolean {
  const lists = getUserPlaylists()
  const playlist = lists.find(l => l.id === playlistId)
  if (!playlist) return false

  const initialLen = playlist.items.length
  playlist.items = playlist.items.filter(item => item.id !== itemId)
  if (playlist.items.length === initialLen) return false
  playlist.updatedAt = new Date().toISOString()
  return savePlaylists(lists)
}

/**
 * Checks if an item is already inside a specific playlist.
 */
export function isItemInPlaylist(playlistId: string, itemId: string): boolean {
  const playlist = getPlaylistById(playlistId)
  if (!playlist) return false
  return playlist.items.some(i => i.id === itemId)
}

/**
 * Toggles an item in the Watch Later queue.
 * Returns true if added, false if removed.
 */
export function toggleWatchLater(item: NavigationSubItem): boolean {
  // 返回切换后的实际成员态：写入失败时状态未变，不得报已加入/已移除
  if (isItemInPlaylist(WATCH_LATER_ID, item.id)) {
    return !removeFromPlaylist(WATCH_LATER_ID, item.id)
  }
  return addToPlaylist(WATCH_LATER_ID, item)
}

/**
 * Checks if an item is in Watch Later.
 */
export function isInWatchLater(itemId: string): boolean {
  return isItemInPlaylist(WATCH_LATER_ID, itemId)
}

/**
 * Gets all items in Watch Later.
 */
export function getWatchLaterList(): NavigationSubItem[] {
  const p = getPlaylistById(WATCH_LATER_ID)
  return p ? p.items : []
}

/**
 * Reorders items in a playlist.
 */
export function reorderPlaylist(playlistId: string, orderedItemIds: string[]): boolean {
  const lists = getUserPlaylists()
  const playlist = lists.find(l => l.id === playlistId)
  if (!playlist) return false

  const itemMap = new Map(playlist.items.map(i => [i.id, i]))
  const newItems: NavigationSubItem[] = []
  for (const id of orderedItemIds) {
    const item = itemMap.get(id)
    if (item) {
      newItems.push(item)
      itemMap.delete(id)
    }
  }
  // Append remaining items if any
  for (const remaining of itemMap.values()) {
    newItems.push(remaining)
  }
  playlist.items = newItems
  playlist.updatedAt = new Date().toISOString()
  return savePlaylists(lists)
}

/**
 * Resolves next item in the playlist for continuous sequential auto-play.
 */
export function getNextPlaylistItem(playlistId: string, currentItemId: string): NavigationSubItem | null {
  const playlist = getPlaylistById(playlistId)
  if (!playlist || playlist.items.length === 0) return null

  const currentIndex = playlist.items.findIndex(i => i.id === currentItemId)
  if (currentIndex === -1 || currentIndex >= playlist.items.length - 1) {
    return null
  }
  return playlist.items[currentIndex + 1]
}
