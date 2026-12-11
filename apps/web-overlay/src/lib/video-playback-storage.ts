/**
 * 视频播放历史与续播断点持久化存储管理器 (LocalStorage 契约)
 */

export interface PlaybackHistoryItem {
  videoId: string
  title: string
  author: string
  cover?: string
  platform: 'bilibili' | 'youtube' | 'other'
  timestampSec: number
  durationSec: number
  lastWatchedAt: number
  progressPercent: number
}

const STORAGE_KEY = 'navhub:video:playback-history:v1'
const MAX_HISTORY_ITEMS = 30

/** savePlaybackPosition 的输入；lastWatchedAt 供跨设备合入时保留云端原值（D2）。 */
export interface SavePlaybackPositionInput {
  videoId: string
  title: string
  author?: string
  cover?: string
  platform: 'bilibili' | 'youtube' | 'other'
  timestampSec: number
  durationSec: number
  /** 缺省为写入时刻；跨设备合入时传云端 updatedAt，避免合入后又被首次上传重复发回。 */
  lastWatchedAt?: number
}

const memoryFallback = new Map<string, string>()

// 取可用的播放记录存储：优先 window.localStorage，不可用时用内存 Map 兜底
function getStorage(): { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; removeItem: (k: string) => void } {
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
  if (typeof globalThis !== 'undefined' && (globalThis as unknown as { localStorage?: Storage }).localStorage) {
    return (globalThis as unknown as { localStorage: Storage }).localStorage!
  }
  return {
    // 内存兜底存储：按键取值，无值返回 null
    getItem: (k: string) => memoryFallback.get(k) ?? null,
    // 内存兜底存储：按键存值
    setItem: (k: string, v: string) => { memoryFallback.set(k, v) },
    // 内存兜底存储：按键删值
    removeItem: (k: string) => { memoryFallback.delete(k) },
  }
}

/**
 * 读播放历史：解析失败或无数据返回空数组。
 * @returns 播放历史列表
 */
export function getPlaybackHistory(): PlaybackHistoryItem[] {
  const storage = getStorage()
  if (!storage) return []
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * 保存一条播放进度：进度钳制到视频时长内，去重后排到历史最前（上限截断）。
 * @param item 播放位置（视频 id、标题、作者、封面、平台、时间戳与总时长）
 * @returns 无返回值；存储失败静默跳过
 */
export function savePlaybackPosition(item: SavePlaybackPositionInput): void {
  const storage = getStorage()
  if (!storage) return
  try {
    const history = getPlaybackHistory()
    const now = Date.now()
    // 时长未知（<=0）不编造分母：durationSec 存 0、进度记 0，
    // 时间戳照常保存供续播（续播尾部守卫已按 durationSec>0 判断）。
    const knownDuration = item.durationSec > 0 ? Math.floor(item.durationSec) : 0
    const duration = knownDuration
    const current = knownDuration > 0
      ? Math.max(0, Math.min(item.timestampSec, duration))
      : Math.max(0, item.timestampSec)
    const progressPercent = knownDuration > 0
      ? Math.min(100, Math.round((current / duration) * 100))
      : 0

    const entry: PlaybackHistoryItem = {
      videoId: item.videoId,
      title: item.title,
      author: item.author || '未知讲师',
      cover: item.cover,
      platform: item.platform,
      timestampSec: Math.floor(current),
      durationSec: Math.floor(duration),
      lastWatchedAt:
        typeof item.lastWatchedAt === 'number' && Number.isFinite(item.lastWatchedAt)
          ? item.lastWatchedAt
          : now,
      progressPercent
    }

    // 去重并排到最前
    const filtered = history.filter(h => h.videoId !== item.videoId)
    filtered.unshift(entry)

    if (filtered.length > MAX_HISTORY_ITEMS) {
      filtered.length = MAX_HISTORY_ITEMS
    }

    storage.setItem(STORAGE_KEY, JSON.stringify(filtered))
  } catch {
    // 忽略 localStorage 满或隐私模式错误
  }
}

/**
 * 取某视频的播放记录。
 * @param videoId 视频 id
 * @returns 播放记录；找不到返回 null
 */
export function getPlaybackRecord(videoId: string): PlaybackHistoryItem | null {
  const storage = getStorage()
  if (!storage || !videoId) return null
  const history = getPlaybackHistory()
  return history.find(h => h.videoId === videoId) || null
}

/**
 * 取某视频的续播位置：已看 95% 以上从头开始，否则返回上次时间戳。
 * @param videoId 视频 id
 * @returns 续播秒数；无记录返回 0
 */
export function getResumePosition(videoId: string): number {
  const storage = getStorage()
  if (!storage || !videoId) return 0
  const history = getPlaybackHistory()
  const found = history.find(h => h.videoId === videoId)
  if (!found) return 0
  // 如果已看超过 95%，则从头开始
  if (found.progressPercent >= 95) return 0
  // 绝对尾部守卫（fullscan-1211）：时长口径不一致时百分比会失真（存的是
  // 默认 600、真实 680），续播点落在结尾 10 秒内等于已看完——从头开始，
  // 别让用户一进页面就停在片尾。
  if (found.durationSec > 0 && found.timestampSec >= found.durationSec - 10) return 0
  return found.timestampSec
}

/**
 * 删除一条播放记录。
 * @param videoId 视频 id
 * @returns 无返回值；存储失败静默跳过
 */
export function removePlaybackItem(videoId: string): void {
  const storage = getStorage()
  if (!storage) return
  try {
    const history = getPlaybackHistory()
    const next = history.filter(h => h.videoId !== videoId)
    storage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // localStorage 可能因隐私模式/配额已满而失败；播放记录是尽力而为的附加信息
  }
}

/**
 * 清空全部播放历史。
 * @returns 无返回值；存储失败静默跳过
 */
export function clearPlaybackHistory(): void {
  const storage = getStorage()
  if (!storage) return
  try {
    storage.removeItem(STORAGE_KEY)
  } catch {
    // 同上：清理失败不影响播放，下次写入会覆盖
  }
}
