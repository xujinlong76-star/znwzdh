import type { OutboxMutation, SyncConflictItem } from './favorites-sync'
import { compactOutbox, OUTBOX_MAX_ITEMS, OUTBOX_STORE } from './favorites-sync'

/**
 * 收藏同步 Outbox 的持久化层（2026-11-21；2026-12-07 §4.1 原子化）。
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
 *
 * ## 原子化（v2，2026-12-07）
 *
 * v1 实现每次操作新开连接，`appendMutation` 跨三个事务完成
 * 「getAll 全表扫查同条目 → delete 旧 → put 新」：两个并发追加会
 * 各自读到同一份旧快照、各写一条同 itemId 记录——合并字段在存储层
 * 丢失，且同步后按 mutationId 删除只删压缩胜者，败者会「复活」
 * 成待同步项。v2 改为：
 *
 * - `by_itemId` 唯一索引：同条目在存储层至多一条，由数据库强制；
 * - 模块级单例连接（versionchange/close 自愈重开），不再反复开关；
 * - `appendMutation` 单个 readwrite 事务内「索引查旧 → 合并 → 删旧
 *   put 新」，读写事务按创建序串行，并发追加后到者必然看到先到者
 *   的合并结果；
 * - v1→v2 升级先在 versionchange 事务内合并存量重复条目，再建
 *   唯一索引，存量记录不丢。
 */

const DB_NAME = 'navhub_favorites_sync_v1'
const DB_VERSION = 2
const META_STORE = 'sync_meta'
const BY_ITEM_ID_INDEX = 'by_itemId'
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
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
  } catch {
    /* 隐私模式/禁用存储时访问会抛 */
  }
  return null
}

/* ==========================================================================
 * 单例连接
 * ========================================================================== */

let dbPromise: Promise<IDBDatabase> | null = null
let currentDb: IDBDatabase | null = null

// 连接失效时清掉单例缓存，下一次操作重新打开（自愈）
function resetConnection(db?: IDBDatabase): void {
  if (db && currentDb && db !== currentDb) return
  currentDb = null
  dbPromise = null
}

/** v1→v2 升级被其它未关闭标签页阻塞时的超时保护（毫秒），超时后降级 localStorage 不卡死收藏操作 */
const OPEN_DB_BLOCKED_TIMEOUT_MS = 3500

// 打开同步发件箱数据库（v2：发件箱带 by_itemId 唯一索引 + 元数据仓库），不可用时抛错
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const idb = getIndexedDB()
    if (!idb) return reject(new Error('IndexedDB unavailable'))
    let settled = false
    let blockedTimer: ReturnType<typeof setTimeout> | null = null
    const clearBlockedTimer = () => {
      if (blockedTimer !== null) {
        clearTimeout(blockedTimer)
        blockedTimer = null
      }
    }
    const request = idb.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      const tx = request.transaction
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        const store = db.createObjectStore(OUTBOX_STORE, { keyPath: 'mutationId' })
        store.createIndex(BY_ITEM_ID_INDEX, 'itemId', { unique: true })
      } else if (tx) {
        const store = tx.objectStore(OUTBOX_STORE)
        if (!store.indexNames.contains(BY_ITEM_ID_INDEX)) {
          dedupeThenCreateIndex(store)
        }
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'key' })
      }
    }
    request.onsuccess = () => {
      clearBlockedTimer()
      const db = request.result
      if (settled) {
        try {
          db.close()
        } catch {
          /* 已关闭 */
        }
        return
      }
      settled = true
      // 其它标签页升级版本时主动让路并清缓存，下一次操作以新版本重开
      db.onversionchange = () => {
        try {
          db.close()
        } catch {
          /* 已关闭 */
        }
        resetConnection(db)
      }
      // UA 异常关闭连接时清缓存自愈
      db.onclose = () => resetConnection(db)
      resolve(db)
    }
    request.onerror = () => {
      clearBlockedTimer()
      if (settled) return
      settled = true
      reject(request.error)
    }
    request.onblocked = () => {
      if (settled || blockedTimer !== null) return
      blockedTimer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error('IndexedDB upgrade blocked timeout'))
      }, OPEN_DB_BLOCKED_TIMEOUT_MS)
    }
  })
}

/**
 * v1→v2 升级：先合并存量重复条目，再建唯一索引。
 *
 * v1 的三事务追加可能留下同 itemId 多条记录，直接建唯一索引会
 * 让整个升级事务中止（用户数据打不开）。这里在 versionchange
 * 事务内用 compactOutbox 的合并口径（最早 baseRevision、字段并集、
 * 最大 retryCount）收敛重复条目，删败者、写回合并结果，全部
 * 请求完成后再 createIndex——全程同一事务，要么全成要么全回滚。
 */
function dedupeThenCreateIndex(store: IDBObjectStore): void {
  const getAllReq = store.getAll()
  getAllReq.onsuccess = () => {
    const all = (getAllReq.result ?? []) as OutboxMutation[]
    const compacted = compactOutbox(all)
    const winnerIds = new Set(compacted.map((m) => m.mutationId))
    const byId = new Map(all.map((m) => [m.mutationId, m]))
    let pending = 0
    const maybeCreateIndex = () => {
      if (pending === 0) store.createIndex(BY_ITEM_ID_INDEX, 'itemId', { unique: true })
    }
    const track = (req: IDBRequest) => {
      pending += 1
      req.onsuccess = () => {
        pending -= 1
        maybeCreateIndex()
      }
      // 请求失败时升级事务会中止并回滚，open 报错后走降级链
    }
    for (const m of all) {
      if (!winnerIds.has(m.mutationId)) track(store.delete(m.mutationId))
    }
    for (const winner of compacted) {
      const orig = byId.get(winner.mutationId)
      const changed =
        !orig ||
        orig.baseRevision !== winner.baseRevision ||
        orig.retryCount !== winner.retryCount ||
        orig.changedFields.length !== winner.changedFields.length ||
        orig.changedFields.some((f, i) => f !== winner.changedFields[i])
      if (changed) track(store.put(winner))
    }
    maybeCreateIndex()
  }
}

// 取单例连接：并发调用共享同一次 open，打开失败不缓存（下次可重试）
function getDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = openDB()
    .then((db) => {
      currentDb = db
      return db
    })
    .catch((err) => {
      dbPromise = null
      throw err
    })
  return dbPromise
}

// 判断错误是否为连接已关闭（单例缓存过期，需要重开）
function isClosedConnectionError(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'InvalidStateError'
}

/**
 * 在单例连接上执行一次操作；连接已被关闭（versionchange/UA 关闭后
 * 缓存未及时清掉的竞态窗口）时清缓存重开重试一次。
 */
async function withDB<T>(fn: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await getDB()
  try {
    return await fn(db)
  } catch (err) {
    if (!isClosedConnectionError(err)) throw err
    resetConnection(db)
    const reopened = await getDB()
    return fn(reopened)
  }
}

// 事务完成承诺：写操作必须等事务提交才算落盘（请求成功 ≠ 事务提交）
function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}

// 单请求事务：读一个键或写一个键，等事务提交后返回结果
async function singleRequest<T>(
  db: IDBDatabase,
  store: string,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const tx = db.transaction(store, mode)
  const done = txDone(tx)
  const req = fn(tx.objectStore(store))
  const result = await new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  await done
  return result
}

/* ==========================================================================
 * 读：整队列
 * ========================================================================== */

/**
 * 读取全部待同步变更（已按 itemId 压缩，同条目多次编辑只留一条）。
 *
 * 全量读是消费语义本身（引擎要拿到整队列排批推送），不是查重扫描；
 * v2 后存储层已由唯一索引保证一条目一条记录，compactOutbox 只作
 * 降级层与存量数据的保险。
 */
export async function readOutbox(): Promise<OutboxMutation[]> {
  try {
    const all = await withDB((db) =>
      singleRequest<OutboxMutation[]>(db, OUTBOX_STORE, 'readonly', (store) => store.getAll()),
    )
    return compactOutbox(all ?? [])
  } catch {
    /* 降级：localStorage → 内存 */
  }
  const ls = getLocalStorage()
  if (ls) {
    try {
      const raw = ls.getItem(LS_FALLBACK_KEY)
      if (raw) return compactOutbox(JSON.parse(raw) as OutboxMutation[])
    } catch {
      /* 坏数据按空队列处理：宁可少同步，不可读到半截 JSON 后写坏 */
    }
  }
  return compactOutbox(memoryOutbox)
}

/* ==========================================================================
 * 写：追加一条变更（本机写入即成功）
 * ========================================================================== */

// 合并同条目的新旧变更：保留最早 baseRevision、字段并集、最大 retryCount
function mergeMutation(prev: OutboxMutation, next: OutboxMutation): OutboxMutation {
  return {
    ...next,
    baseRevision: Math.min(prev.baseRevision, next.baseRevision),
    changedFields: [...new Set([...prev.changedFields, ...next.changedFields])],
    retryCount: Math.max(prev.retryCount, next.retryCount),
  }
}

/**
 * 追加一条 Outbox 变更。
 *
 * **返回即代表本机已存**——调用方不要 await 云端。
 * 若同一 itemId 已有更早的变更，保留最早的 baseRevision（乐观锁基线）。
 *
 * IndexedDB 路径在单个 readwrite 事务内完成「索引查旧 → 合并 →
 * 删旧写新」：读写事务按创建序串行执行，并发追加的后到者查到的
 * 必然是先到者合并后的记录，不存在跨事务覆盖窗口。
 */
export async function appendMutation(mutation: OutboxMutation): Promise<void> {
  try {
    await withDB(async (db) => {
      const tx = db.transaction(OUTBOX_STORE, 'readwrite')
      const done = txDone(tx)
      const store = tx.objectStore(OUTBOX_STORE)
      const getReq = store.index(BY_ITEM_ID_INDEX).get(mutation.itemId)
      getReq.onsuccess = () => {
        const prev = getReq.result as OutboxMutation | undefined
        const merged = prev ? mergeMutation(prev, mutation) : mutation
        if (prev && prev.mutationId !== merged.mutationId) {
          store.delete(prev.mutationId)
        }
        store.put(merged)
      }
      await done
    })
    return
  } catch {
    /* 降级 */
  }
  const ls = getLocalStorage()
  if (ls) {
    try {
      const raw = ls.getItem(LS_FALLBACK_KEY)
      const list = raw ? (JSON.parse(raw) as OutboxMutation[]) : []
      const prevIdx = list.findIndex((m) => m.itemId === mutation.itemId)
      if (prevIdx >= 0) {
        list[prevIdx] = mergeMutation(list[prevIdx], mutation)
      } else {
        list.push(mutation)
      }
      ls.setItem(LS_FALLBACK_KEY, JSON.stringify(list.slice(-OUTBOX_MAX_ITEMS)))
      return
    } catch {
      /* 配额满等：落到内存 */
    }
  }
  memoryOutbox = compactOutbox([...memoryOutbox, mutation])
}

/** 移除已成功同步的变更（按 mutationId，单事务批量删除） */
export async function removeMutations(mutationIds: readonly string[]): Promise<void> {
  if (mutationIds.length === 0) return
  const ids = new Set(mutationIds)
  try {
    await withDB(async (db) => {
      const tx = db.transaction(OUTBOX_STORE, 'readwrite')
      const done = txDone(tx)
      const store = tx.objectStore(OUTBOX_STORE)
      for (const id of ids) store.delete(id)
      await done
    })
    return
  } catch {
    /* 降级 */
  }
  const ls = getLocalStorage()
  if (ls) {
    try {
      const raw = ls.getItem(LS_FALLBACK_KEY)
      const list = raw ? (JSON.parse(raw) as OutboxMutation[]) : []
      ls.setItem(LS_FALLBACK_KEY, JSON.stringify(list.filter((m) => !ids.has(m.mutationId))))
      return
    } catch {
      /* 忽略 */
    }
  }
  memoryOutbox = memoryOutbox.filter((m) => !ids.has(m.mutationId))
}

/** 清空队列（仅在用户明确选择"放弃本机改动"时调用，绝不用于错误恢复） */
export async function clearOutbox(): Promise<void> {
  try {
    await withDB((db) => singleRequest(db, OUTBOX_STORE, 'readwrite', (store) => store.clear()))
    return
  } catch {
    /* 降级 */
  }
  getLocalStorage()?.removeItem(LS_FALLBACK_KEY)
  memoryOutbox = []
}

/* ==========================================================================
 * 冲突集合读写
 * ========================================================================== */

export async function readConflicts(): Promise<SyncConflictItem[]> {
  try {
    const row = await withDB((db) =>
      singleRequest<{ key: string; value: SyncConflictItem[] } | undefined>(
        db,
        META_STORE,
        'readonly',
        (store) => store.get('conflicts'),
      ),
    )
    return row?.value ?? []
  } catch {
    /* 降级 */
  }
  const ls = getLocalStorage()
  if (ls) {
    try {
      const raw = ls.getItem(LS_CONFLICT_KEY)
      if (raw) return JSON.parse(raw) as SyncConflictItem[]
    } catch {
      /* 坏数据按无冲突处理 */
    }
  }
  return memoryConflicts
}

/**
 * 写同步冲突列表：优先 IndexedDB，失败降级 localStorage，再失败放内存。
 * @param conflicts 待持久化的冲突列表
 */
export async function writeConflicts(conflicts: readonly SyncConflictItem[]): Promise<void> {
  const value = [...conflicts]
  try {
    await withDB((db) =>
      singleRequest(db, META_STORE, 'readwrite', (store) => store.put({ key: 'conflicts', value })),
    )
    return
  } catch {
    /* 降级 */
  }
  const ls = getLocalStorage()
  if (ls) {
    try {
      ls.setItem(LS_CONFLICT_KEY, JSON.stringify(value))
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
    const row = await withDB((db) =>
      singleRequest<{ key: string; value: number } | undefined>(
        db,
        META_STORE,
        'readonly',
        (store) => store.get('lastSyncedAt'),
      ),
    )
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
    await withDB((db) =>
      singleRequest(db, META_STORE, 'readwrite', (store) => store.put({ key: 'lastSyncedAt', value: ms })),
    )
    return
  } catch {
    /* 降级到内存即可，时间戳丢失不影响正确性 */
  }
}
