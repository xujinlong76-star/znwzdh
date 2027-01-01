import type { NavigationSubItem } from '@/types/navigation'
import { getBrowserStorage, readRaw, removeRaw, writeRaw } from '@/lib/browser-storage'


export interface OfflineCacheStats {
  count: number
  lastSyncedAt: string | null
  storageType: 'indexeddb' | 'localstorage' | 'memory'
}

const DB_NAME = 'devops_nav_video_offline_v1'
const STORE_NAME = 'offline_videos'
const META_STORE = 'offline_meta'
const LS_FALLBACK_KEY = 'devops_video_offline_cache_v1'

const memoryStore = new Map<string, NavigationSubItem>()
const memoryLastSynced: string | null = null

// 取当前环境的 IndexedDB：服务端渲染或不支持时返回 null
function getIndexedDB(): IDBFactory | null {
  if (typeof window !== 'undefined' && window.indexedDB) {
    return window.indexedDB
  }
  return null
}

// 取当前环境的 localStorage：优先 window，缺失时用 globalThis 上的
function getLocalStorage(): Storage | null {
  if (typeof window !== 'undefined' && getBrowserStorage()) {
    return getBrowserStorage()
  }
  if (typeof globalThis !== 'undefined' && getBrowserStorage()) {
    return getBrowserStorage()
  }
  return null
}

// 打开离线视频 IndexedDB：建库时建视频与元数据两张表，不支持时拒绝
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const idb = getIndexedDB()
    if (!idb) {
      return reject(new Error('IndexedDB not supported in current environment'))
    }

    const request = idb.open(DB_NAME, 1)

    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'key' })
      }
    }

    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

// Fallback operations for environments without IndexedDB
function lsSave(item: NavigationSubItem): void {
  memoryStore.set(item.id, item)
  const ls = getLocalStorage()
  if (!ls) return
  try {
    const raw = readRaw(LS_FALLBACK_KEY, ls)
    const list: NavigationSubItem[] = raw ? JSON.parse(raw) : []
    const idx = list.findIndex(v => v.id === item.id)
    if (idx >= 0) {
      list[idx] = item
    } else {
      list.push(item)
    }
    writeRaw(LS_FALLBACK_KEY, JSON.stringify(list), ls)
    writeRaw(`${LS_FALLBACK_KEY}_time`, new Date().toISOString(), ls)
  } catch {
    // Quota exceeded or error
  }
}

// localStorage 兜底取一条离线视频：先查内存缓存，再查存储，失败返回 null
function lsGet(id: string): NavigationSubItem | null {
  if (memoryStore.has(id)) return memoryStore.get(id)!
  const ls = getLocalStorage()
  if (!ls) return null
  try {
    const raw = readRaw(LS_FALLBACK_KEY, ls)
    if (!raw) return null
    const list: NavigationSubItem[] = JSON.parse(raw)
    const found = list.find(v => v.id === id)
    return found || null
  } catch {
    return null
  }
}

// localStorage 兜底列出离线视频：读不到时用内存缓存兜底
function lsList(): NavigationSubItem[] {
  const ls = getLocalStorage()
  if (!ls) return Array.from(memoryStore.values())
  try {
    const raw = readRaw(LS_FALLBACK_KEY, ls)
    if (!raw) return Array.from(memoryStore.values())
    const list: NavigationSubItem[] = JSON.parse(raw)
    return list
  } catch {
    return Array.from(memoryStore.values())
  }
}

// localStorage 兜底删除一条离线视频：内存与存储同时删
function lsRemove(id: string): void {
  memoryStore.delete(id)
  const ls = getLocalStorage()
  if (!ls) return
  try {
    const raw = readRaw(LS_FALLBACK_KEY, ls)
    if (!raw) return
    const list: NavigationSubItem[] = JSON.parse(raw)
    const filtered = list.filter(v => v.id !== id)
    writeRaw(LS_FALLBACK_KEY, JSON.stringify(filtered), ls)
  } catch {
    // Ignore
  }
}

// localStorage 兜底清空离线视频：内存清空并删存储键与时间戳键
function lsClear(): void {
  memoryStore.clear()
  const ls = getLocalStorage()
  if (!ls) return
  try {
    removeRaw(LS_FALLBACK_KEY, ls)
    removeRaw(`${LS_FALLBACK_KEY}_time`, ls)
  } catch {
    // Ignore
  }
}

/**
 * Saves a video's full metadata and cached configuration into offline storage.
 */
export async function saveOfflineVideo(item: NavigationSubItem): Promise<void> {
  const idb = getIndexedDB()
  if (!idb) {
    lsSave(item)
    return
  }

  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, META_STORE], 'readwrite')
      const videoStore = tx.objectStore(STORE_NAME)
      const metaStore = tx.objectStore(META_STORE)

      videoStore.put(item)
      _offlineIdSet?.add(item.id)
      metaStore.put({ key: 'lastSyncedAt', value: new Date().toISOString() })

      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    // IDB transaction failed, fallback to local storage
    lsSave(item)
  }
}

/**
 * Retrieve a specific cached video item.
 */
export async function getOfflineVideo(id: string): Promise<NavigationSubItem | null> {
  const idb = getIndexedDB()
  if (!idb) {
    return lsGet(id)
  }

  try {
    const db = await openDB()
    return await new Promise<NavigationSubItem | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const store = tx.objectStore(STORE_NAME)
      const request = store.get(id)

      request.onsuccess = () => resolve(request.result || null)
      request.onerror = () => reject(request.error)
    })
  } catch {
    return lsGet(id)
  }
}

/**
 * Checks if a specific video is stored in offline cache.
 */
let _offlineIdSet: Set<string> | null = null

/**
 * 失效 id 集合缓存。
 *
 * 这个缓存是为了让 `isOfflineVideo` 不必每次扫全表；但它必须在**每次写路径**上失效，
 * 否则增删之后读到的还是旧集合——2026-10-30 实测 `removeOfflineVideo` 之后
 * `isOfflineVideo` 仍返回 true（缓存里还有那个 id），离线缓存的「删」等于没删。
 */
function invalidateOfflineIdSet(): void {
  _offlineIdSet = null
  _offlineFetchPromise = null
}
let _offlineFetchPromise: Promise<Set<string>> | null = null

/**
 * 取离线视频 id 集合：缓存命中直接返回，在途请求复用同一 Promise，失败时缓存空集。
 * @returns 离线视频 id 集合
 */
export async function getOfflineVideoIdSet(): Promise<Set<string>> {
  if (_offlineIdSet) return _offlineIdSet
  if (_offlineFetchPromise) return _offlineFetchPromise

  _offlineFetchPromise = listOfflineVideos()
    .then((items) => {
      _offlineIdSet = new Set(items.map((v) => v.id))
      _offlineFetchPromise = null
      return _offlineIdSet
    })
    .catch(() => {
      _offlineIdSet = new Set()
      _offlineFetchPromise = null
      return _offlineIdSet
    })

  return _offlineFetchPromise
}

/**
 * 判断视频是否已离线缓存：查 id 集合，异常返回 false。
 * @param id 视频 id
 * @returns 是否已离线
 */
export async function isOfflineVideo(id: string): Promise<boolean> {
  try {
    const set = await getOfflineVideoIdSet()
    return set.has(id)
  } catch {
    return false
  }
}

/**
 * Lists all offline cached videos.
 */
export async function listOfflineVideos(): Promise<NavigationSubItem[]> {
  const idb = getIndexedDB()
  if (!idb) {
    return lsList()
  }

  try {
    const db = await openDB()
    return await new Promise<NavigationSubItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const store = tx.objectStore(STORE_NAME)
      const request = store.getAll()

      request.onsuccess = () => resolve(request.result || [])
      request.onerror = () => reject(request.error)
    })
  } catch {
    return lsList()
  }
}

/**
 * Removes a video from offline storage.
 */
export async function removeOfflineVideo(id: string): Promise<void> {
  const idb = getIndexedDB()
  if (!idb) {
    lsRemove(id)
    // 提前 return 的分支也必须失效缓存——否则「没有 IndexedDB 的环境」下
    // 删完仍命中旧 id 集合（2026-10-30 实测的那条红就是这个分支）。
    invalidateOfflineIdSet()
    return
  }

  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      store.delete(id)

      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    // IDB 失败时下方 finally 仍会清兜底，双后端都删才算删
  } finally {
    // 双后端删除：IDB 成功时也要清 localStorage 兜底里的同 id 旧副本，
    // 否则 IDB 后续失败/不可用时 list 回退 lsList，已删条目会复活。
    lsRemove(id)
    invalidateOfflineIdSet()
  }
}

/**
 * Batch cache multiple videos for offline viewing.
 */
export async function cacheVideoBatch(items: NavigationSubItem[]): Promise<number> {
  // cleanup-noop: 空集合什么都没写，id 集合没变，不需要失效
  if (!items || items.length === 0) return 0

  const idb = getIndexedDB()
  if (!idb) {
    items.forEach(item => lsSave(item))
    invalidateOfflineIdSet()
    return items.length
  }

  try {
    const db = await openDB()
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, META_STORE], 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const meta = tx.objectStore(META_STORE)

      let count = 0
      for (const item of items) {
        store.put(item)
        count++
      }
      meta.put({ key: 'lastSyncedAt', value: new Date().toISOString() })

      tx.oncomplete = () => resolve(count)
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    items.forEach(item => lsSave(item))
    return items.length
  } finally {
    invalidateOfflineIdSet()
  }
}

/**
 * Retrieves cache statistics including total cached count and last sync timestamp.
 */
export async function getOfflineCacheStats(): Promise<OfflineCacheStats> {
  const idb = getIndexedDB()
  if (!idb) {
    const list = lsList()
    const ls = getLocalStorage()
    const lastSyncedAt = ls ? readRaw(`${LS_FALLBACK_KEY}_time`, ls) : memoryLastSynced
    return {
      count: list.length,
      lastSyncedAt,
      storageType: ls ? 'localstorage' : 'memory',
    }
  }

  try {
    const db = await openDB()
    return await new Promise<OfflineCacheStats>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, META_STORE], 'readonly')
      const store = tx.objectStore(STORE_NAME)
      const meta = tx.objectStore(META_STORE)

      const countReq = store.count()
      const metaReq = meta.get('lastSyncedAt')

      tx.oncomplete = () => {
        resolve({
          count: countReq.result || 0,
          lastSyncedAt: metaReq.result ? metaReq.result.value : null,
          storageType: 'indexeddb',
        })
      }
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    const list = lsList()
    return {
      count: list.length,
      lastSyncedAt: null,
      storageType: 'memory',
    }
  }
}

/* ------------------------------------------------------------------ *
 * 旧双存储迁移（M3，2026-12-11）：播放器对话框曾写独立库
 * navhub_video_offline_store（仅元数据包），与本库互不可见。
 * 统一后旧包迁移进本库、旧库整库删除；转换与合并是纯函数，单测覆盖。
 * ------------------------------------------------------------------ */

export interface LegacyOfflinePackage {
  videoId: string
  title?: string
  downloadedAt?: number
  author?: string
  durationSec?: number
}

/** 旧元数据包 → 统一离线条目：href 指回站内播放器，列表可直接播放 */
export function legacyPackageToOfflineItem(pkg: LegacyOfflinePackage): NavigationSubItem {
  return {
    id: pkg.videoId,
    title: pkg.title?.trim() ? pkg.title.trim() : '离线清单视频',
    href: `/videos/player?id=${encodeURIComponent(pkg.videoId)}`,
    ...(pkg.author ? { description: pkg.author } : {}),
  }
}

/** 合并迁移条目：同 id 以既有完整条目为准，不覆盖 */
export function mergeOfflineItems(
  existing: NavigationSubItem[],
  migrated: NavigationSubItem[],
): NavigationSubItem[] {
  const seen = new Set(existing.map((i) => i.id))
  return [...existing, ...migrated.filter((i) => !seen.has(i.id))]
}

const LEGACY_DB_NAME = 'navhub_video_offline_store'

/**
 * 把旧双存储的元数据包迁进统一离线库并删除旧库。幂等：旧库不存在
 * 或已迁移过时直接返回 0。任何一步失败都静默放弃（下次打开再试），
 * 绝不因迁移失败弄丢既有清单。
 */
export async function migrateLegacyOfflinePackages(): Promise<number> {
  const idb = getIndexedDB()
  if (!idb) return 0
  try {
    // null = 读旧库失败（与确认空库的 [] 区分）：失败绝不删旧库，下次打开重试
    const packages = await new Promise<LegacyOfflinePackage[] | null>((resolve) => {
      const request = idb.open(LEGACY_DB_NAME, 1)
      request.onupgradeneeded = () => {
        // 旧库不存在时 open 会新建空库：中止建库，onerror 走失败路径保留现状（无数据可丢）
        request.transaction?.abort()
      }
      request.onsuccess = () => {
        const db = request.result
        if (!db.objectStoreNames.contains('packages')) {
          db.close()
          resolve([])
          return
        }
        const tx = db.transaction('packages', 'readonly')
        const getAll = tx.objectStore('packages').getAll()
        getAll.onsuccess = () => {
          db.close()
          resolve((getAll.result ?? []) as LegacyOfflinePackage[])
        }
        getAll.onerror = () => {
          db.close()
          resolve(null)
        }
      }
      request.onerror = () => resolve(null)
      request.onblocked = () => resolve(null)
    })

    if (packages === null) return 0

    // 脏包（videoId 非非空字符串）无法迁移：迁走有效条目但保留旧库，不整库删除丢数据
    const valid = packages.filter(
      (pkg) => typeof pkg?.videoId === 'string' && pkg.videoId.trim().length > 0,
    )
    if (valid.length > 0) {
      const existing = await listOfflineVideos()
      const merged = mergeOfflineItems(existing, valid.map(legacyPackageToOfflineItem))
      const existingIds = new Set(existing.map((i) => i.id))
      const migrated = merged.filter((item) => !existingIds.has(item.id))
      for (const item of migrated) {
        await saveOfflineVideo(item)
      }
      // saveOfflineVideo 吞 IDB/配额失败：回读确认迁移条目确已落盘，缺任一保留旧库重试
      const afterIds = new Set((await listOfflineVideos()).map((i) => i.id))
      if (migrated.some((item) => !afterIds.has(item.id))) return valid.length
    }
    if (valid.length !== packages.length) return valid.length

    await new Promise<void>((resolve) => {
      const del = idb.deleteDatabase(LEGACY_DB_NAME)
      del.onsuccess = () => resolve()
      del.onerror = () => resolve()
      del.onblocked = () => resolve()
    })
    return valid.length
  } catch {
    return 0
  }
}

/**
 * Clears all cached offline videos and metadata.
 */
export async function clearOfflineCache(): Promise<void> {
  const idb = getIndexedDB()
  if (!idb) {
    lsClear()
    invalidateOfflineIdSet()
    return
  }

  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, META_STORE], 'readwrite')
      tx.objectStore(STORE_NAME).clear()
      tx.objectStore(META_STORE).clear()

      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    // IDB 失败时下方 finally 仍会清兜底，双后端都清才算清
  } finally {
    // 双后端清空：IDB 成功时也要清 localStorage 兜底，
    // 否则 IDB 后续失败/不可用时 list 回退 lsList，已清条目会整批复活。
    lsClear()
    invalidateOfflineIdSet()
  }
}
