import type { OutboxMutation, SyncConflictItem } from './favorites-sync'
import { compactOutbox, OUTBOX_MAX_ITEMS, OUTBOX_STORE } from './favorites-sync'
import { getBrowserStorage, readRaw, removeRaw, writeRaw } from './browser-storage'


/**
 * 收藏同步 Outbox 的持久化层（2026-11-21）。
 *
 * ## 为什么 Outbox 要单独落在 IndexedDB
 *
 * 收藏本体在 localStorage（navhub.favorites.v1）——那是既有事实，不能动
 * （改了等于把老用户的收藏丢掉）。但 Outbox 是**高频追加、按条件清理**
 * 的队列，塞进同一个 localStorage 键会让每次收藏写入都序列化/反序列化
 * 整个列表，而且 5MB 配额很快就会撞满。
 *
 * 所以 Outbox 独立存 IndexedDB，与 offline-video-cache.ts 同一套降级策略
 * （IndexedDB → localStorage → 内存），保证任何环境下都不会因存储不可用
 * 而让收藏写入失败。
 *
 * ## Local-First 语义
 *
 * `appendMutation` 成功返回即代表"本机已存"——调用方不等待云端。
 * 即使 IndexedDB 不可用退回内存，本次会话内同步仍能继续；
 * 页面重开后内存队列丢失属可接受降级（收藏本体没丢）。
 */

const DB_NAME = 'navhub_favorites_sync_v1'
const META_STORE = 'sync_meta'
const LS_FALLBACK_KEY = 'navhub.favorites.outbox.v1'
const LS_CONFLICT_KEY = 'navhub.favorites.conflicts.v1'

/** 内存兜底：IndexedDB 与 localStorage 都不可用时的最后一层 */
let memoryOutbox: OutboxMutation[] = []
let memoryConflicts: SyncConflictItem[] = []
let memoryLastSyncedAt: number | null = null

// 取 IndexedDB 工厂：浏览器不支持时返回 null
function getIndexedDB(): IDBFactory | null {
  if (typeof window !== 'undefined' && window.indexedDB) return window.indexedDB
  return null
}

// 取 localStorage：隐私模式或禁用存储时访问会抛，捕获后返回 null
function getLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && getBrowserStorage()) return getBrowserStorage()
  } catch {
    /* 隐私模式/禁用存储时访问会抛 */
  }
  return null
}

// 读 localStorage 兜底队列：坏数据按空队列处理，绝不让半截 JSON 污染合并结果
function readLsOutbox(): OutboxMutation[] {
  const ls = getLocalStorage()
  if (!ls) return []
  try {
    const raw = readRaw(LS_FALLBACK_KEY, ls)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as OutboxMutation[]) : []
  } catch {
    return []
  }
}

// 读 localStorage 兜底冲突集：口径同 readLsOutbox
function readLsConflicts(): SyncConflictItem[] {
  const ls = getLocalStorage()
  if (!ls) return []
  try {
    const raw = readRaw(LS_CONFLICT_KEY, ls)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as SyncConflictItem[]) : []
  } catch {
    return []
  }
}

// 打开同步发件箱数据库（建库时创建发件箱与元数据两个对象仓库），不可用时抛错
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const idb = getIndexedDB()
    if (!idb) return reject(new Error('IndexedDB unavailable'))
    const request = idb.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        db.createObjectStore(OUTBOX_STORE, { keyPath: 'mutationId' })
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'key' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function withStore<T>(
  db: IDBDatabase,
  store: string,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode)
    const req = fn(transaction.objectStore(store))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/* ==========================================================================
 * 读：整队列
 * ========================================================================== */

/**
 * 读取全部待同步变更（已按 itemId 压缩，同条目多次编辑只留一条）。
 *
 * 三后端**合并读**，不只认第一个成功的后端：IndexedDB 临时不可用期间
 * 变更会落 localStorage/内存，若 IDB 恢复后只读 IDB，那批待同步变更会被
 * 永久忽略——徽标显示已同步、云端永远收不到，静默丢同步。合并时按
 * updatedAtMs 升序喂给 compactOutbox，保证最新 payload 胜出、
 * baseRevision 取最早（compactOutbox 内建语义）；同 mutationId 跨后端
 * 重复出现也会被按 itemId 压缩去重。已同步条目的清理由 removeMutations
 * 全后端执行，不靠读路径迁移。
 */
export async function readOutbox(): Promise<OutboxMutation[]> {
  let idbList: OutboxMutation[] = []
  try {
    const db = await openDB()
    const all = await withStore<OutboxMutation[]>(db, OUTBOX_STORE, 'readonly', (store) => store.getAll())
    db.close()
    idbList = all ?? []
  } catch {
    /* IDB 不可用：只合并 localStorage + 内存 */
  }
  const merged = [...readLsOutbox(), ...memoryOutbox, ...idbList].sort(
    (a, b) => a.updatedAtMs - b.updatedAtMs,
  )
  return compactOutbox(merged).slice(-OUTBOX_MAX_ITEMS)
}

/* ==========================================================================
 * 写：追加一条变更（本机写入即成功）
 * ========================================================================== */

/**
 * 追加一条 Outbox 变更。
 *
 * **返回即代表本机已存**——调用方不要 await 云端。
 * 若同一 itemId 已有更早的变更，保留最早的 baseRevision（乐观锁基线）。
 */
export async function appendMutation(mutation: OutboxMutation): Promise<void> {
  try {
    const db = await openDB()
    // 先查同 itemId 的既有记录，合并 baseRevision
    const existing = await withStore<OutboxMutation[]>(db, OUTBOX_STORE, 'readonly', (store) => store.getAll())
    const prev = (existing ?? []).find((m) => m.itemId === mutation.itemId)
    const merged: OutboxMutation = prev
      ? {
          ...mutation,
          baseRevision: Math.min(prev.baseRevision, mutation.baseRevision),
          changedFields: [...new Set([...prev.changedFields, ...mutation.changedFields])],
        }
      : mutation
    // 先删同 itemId 的旧记录，避免队列里堆多条
    if (prev) {
      await withStore(db, OUTBOX_STORE, 'readwrite', (store) => store.delete(prev.mutationId))
    }
    await withStore(db, OUTBOX_STORE, 'readwrite', (store) => store.put(merged))
    db.close()
    return
  } catch {
    /* 降级 */
  }
  const ls = getLocalStorage()
  if (ls) {
    try {
      const raw = readRaw(LS_FALLBACK_KEY, ls)
      const list = raw ? (JSON.parse(raw) as OutboxMutation[]) : []
      const prevIdx = list.findIndex((m) => m.itemId === mutation.itemId)
      if (prevIdx >= 0) {
        const prev = list[prevIdx]
        list[prevIdx] = {
          ...mutation,
          baseRevision: Math.min(prev.baseRevision, mutation.baseRevision),
          changedFields: [...new Set([...prev.changedFields, ...mutation.changedFields])],
        }
      } else {
        list.push(mutation)
      }
      writeRaw(LS_FALLBACK_KEY, JSON.stringify(list.slice(-OUTBOX_MAX_ITEMS)), ls)
      return
    } catch {
      /* 配额满等：落到内存 */
    }
  }
  memoryOutbox = compactOutbox([...memoryOutbox, mutation])
}

/**
 * 移除已成功同步的变更（按 mutationId）。
 *
 * 三后端**全清**（各自 best-effort）：只清第一个成功后端时，同一条变更
 * 若曾落进兜底后端，会在后端翻转后被合并读复活重推。
 */
export async function removeMutations(mutationIds: readonly string[]): Promise<void> {
  if (mutationIds.length === 0) return
  const ids = new Set(mutationIds)
  memoryOutbox = memoryOutbox.filter((m) => !ids.has(m.mutationId))
  const ls = getLocalStorage()
  if (ls) {
    try {
      const list = readLsOutbox()
      if (list.some((m) => ids.has(m.mutationId))) {
        writeRaw(LS_FALLBACK_KEY, JSON.stringify(list.filter((m) => !ids.has(m.mutationId))), ls)
      }
    } catch {
      /* 忽略：单后端清理失败不阻断其余后端 */
    }
  }
  try {
    const db = await openDB()
    for (const id of ids) {
      await withStore(db, OUTBOX_STORE, 'readwrite', (store) => store.delete(id))
    }
    db.close()
  } catch {
    /* IDB 不可用：兜底后端已清，IDB 恢复后同 id 仍可能复活一次，
       靠 baseRevision 乐观锁在推送时收敛，不在此抛错 */
  }
}

/**
 * 清空队列（仅在用户明确选择"放弃本机改动"时调用，绝不用于错误恢复）。
 * 三后端全清：只清 IDB 时兜底后端里的旧队列会在合并读时整体复活，
 * 等于用户放弃的改动又被推上云端。
 */
export async function clearOutbox(): Promise<void> {
  memoryOutbox = []
  removeRaw(LS_FALLBACK_KEY)
  try {
    const db = await openDB()
    await withStore(db, OUTBOX_STORE, 'readwrite', (store) => store.clear())
    db.close()
  } catch {
    /* IDB 不可用：兜底已清 */
  }
}

/* ==========================================================================
 * 冲突集合读写
 * ========================================================================== */

/**
 * 读冲突集合：三后端合并、按 conflictId 去重，IDB 副本优先（最后写入 Map）。
 * 只认第一个成功后端时，IDB 不可用期间落兜底的冲突会在 IDB 恢复后消失，
 * 或已裁决冲突从旧后端复活；writeConflicts 成功时会清掉其余后端，
 * 故合并只会拾回真正滞留的冲突。
 */
export async function readConflicts(): Promise<SyncConflictItem[]> {
  let idbList: SyncConflictItem[] = []
  try {
    const db = await openDB()
    const row = await withStore<{ key: string; value: SyncConflictItem[] } | undefined>(
      db,
      META_STORE,
      'readonly',
      (store) => store.get('conflicts'),
    )
    db.close()
    idbList = row?.value ?? []
  } catch {
    /* IDB 不可用：只合并兜底 */
  }
  const byId = new Map<string, SyncConflictItem>()
  for (const c of [...readLsConflicts(), ...memoryConflicts, ...idbList]) {
    byId.set(c.conflictId, c)
  }
  return [...byId.values()]
}

/**
 * 写同步冲突列表：优先 IndexedDB，失败降级 localStorage，再失败放内存。
 * @param conflicts 待持久化的冲突列表
 */
export async function writeConflicts(conflicts: readonly SyncConflictItem[]): Promise<void> {
  const value = [...conflicts]
  try {
    const db = await openDB()
    await withStore(db, META_STORE, 'readwrite', (store) => store.put({ key: 'conflicts', value }))
    db.close()
    // 主后端已落盘：清掉兜底旧副本，防已裁决冲突被合并读复活
    removeRaw(LS_CONFLICT_KEY)
    memoryConflicts = []
    return
  } catch {
    /* 降级 */
  }
  const ls = getLocalStorage()
  if (ls) {
    try {
      writeRaw(LS_CONFLICT_KEY, JSON.stringify(value), ls)
      memoryConflicts = []
      return
    } catch {
      /* 忽略 */
    }
  }
  memoryConflicts = value
}

/* ==========================================================================
 * 上次同步时刻
 * ========================================================================== */

export async function readLastSyncedAt(): Promise<number | null> {
  try {
    const db = await openDB()
    const row = await withStore<{ key: string; value: number } | undefined>(
      db,
      META_STORE,
      'readonly',
      (store) => store.get('lastSyncedAt'),
    )
    db.close()
    return row?.value ?? null
  } catch {
    /* 降级 */
  }
  return memoryLastSyncedAt
}

/**
 * 写上次同步时间戳：先记内存，再写 IndexedDB；写库失败时只留内存（时间戳丢失不影响正确性）。
 * @param ms 上次同步成功的毫秒时间戳
 */
export async function writeLastSyncedAt(ms: number): Promise<void> {
  memoryLastSyncedAt = ms
  try {
    const db = await openDB()
    await withStore(db, META_STORE, 'readwrite', (store) => store.put({ key: 'lastSyncedAt', value: ms }))
    db.close()
    return
  } catch {
    /* 降级到内存即可，时间戳丢失不影响正确性 */
  }
}
