import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OUTBOX_STORE, type OutboxMutation } from '../src/lib/favorites-sync'

/**
 * 收藏 Outbox 原子化回归（Wave 2 §4.1 前半，2026-12-07）。
 *
 * node 环境无 IndexedDB：这里用一个忠实建模 IDB 事务语义的假实现——
 * 只读事务在激活时取快照、读写事务按创建序串行、事务内请求按序执行、
 * 唯一索引冲突中止事务并回滚、版本升级走 versionchange 事务。
 * 测的是真实的 favorites-sync-outbox 代码路径，不是替身实现。
 *
 * 旧实现（三事务：readonly getAll → readwrite delete → readwrite put，
 * 每次新开连接）下，并发 appendMutation 会各自读到同一份旧快照、
 * 各写一条同 itemId 记录：合并字段在存储层丢失，且 flush 后按
 * mutationId 删除只删掉压缩胜者，败者记录会「复活」成待同步项。
 * 本文件的并发用例在旧实现上红、新实现（v2 + by_itemId 唯一索引 +
 * 单例连接 + 单事务查重合并）上绿。
 */

/* ============================ 假 IndexedDB ============================ */

type Row = Record<string, unknown>

interface IndexDef {
  keyPath: string
  unique: boolean
}

interface StoreData {
  keyPath: string
  rows: Map<string, Row>
  indexes: Map<string, IndexDef>
}

interface DBData {
  version: number
  stores: Map<string, StoreData>
}

function clone<T>(value: T): T {
  return value === undefined ? value : (structuredClone(value) as T)
}

function namedError(name: string, message: string): Error {
  const err = new Error(message)
  err.name = name
  return err
}

class FakeRequest<T = unknown> {
  result: T = undefined as T
  error: unknown = null
  onsuccess: ((ev: { target: FakeRequest<T> }) => void) | null = null
  onerror: ((ev: { target: FakeRequest<T> }) => void) | null = null
  onupgradeneeded: ((ev: { target: FakeRequest<T>; oldVersion: number; newVersion: number }) => void) | null = null
  transaction: FakeTransaction | null = null

  succeed(result: T): void {
    this.result = result
    queueMicrotask(() => this.onsuccess?.({ target: this }))
  }

  fail(error: unknown): void {
    this.error = error
    queueMicrotask(() => this.onerror?.({ target: this }))
  }
}

class FakeIndex {
  constructor(
    private readonly tx: FakeTransaction,
    private readonly storeName: string,
    private readonly def: IndexDef,
  ) {}

  get(key: string): FakeRequest<Row | undefined> {
    const req = new FakeRequest<Row | undefined>()
    this.tx.addRequest(req, () => {
      for (const row of this.tx.rowsForRead(this.storeName).values()) {
        if (String(row[this.def.keyPath]) === String(key)) return clone(row)
      }
      return undefined
    })
    return req
  }
}

class FakeObjectStore {
  constructor(
    private readonly db: FakeDatabase,
    private readonly tx: FakeTransaction,
    private readonly storeName: string,
  ) {}

  private get data(): StoreData {
    const data = this.db.data.stores.get(this.storeName)
    if (!data) throw namedError('NotFoundError', `no such store: ${this.storeName}`)
    return data
  }

  get indexNames(): { contains: (name: string) => boolean } {
    return { contains: (name: string) => this.data.indexes.has(name) }
  }

  index(name: string): FakeIndex {
    const def = this.data.indexes.get(name)
    if (!def) throw namedError('NotFoundError', `no such index: ${name}`)
    return new FakeIndex(this.tx, this.storeName, def)
  }

  createIndex(name: string, keyPath: string, opts?: { unique?: boolean }): FakeIndex {
    if (!this.tx.versionchange) throw namedError('InvalidStateError', 'createIndex outside versionchange')
    const def: IndexDef = { keyPath, unique: Boolean(opts?.unique) }
    if (def.unique) {
      const seen = new Set<string>()
      for (const row of this.data.rows.values()) {
        const k = String(row[keyPath])
        if (seen.has(k)) {
          // 真实 IDB：唯一索引建在有重复键的数据上会中止升级事务
          queueMicrotask(() => this.tx.abort(namedError('ConstraintError', `duplicate key ${k} for index ${name}`)))
          return new FakeIndex(this.tx, this.storeName, def)
        }
        seen.add(k)
      }
    }
    this.data.indexes.set(name, def)
    return new FakeIndex(this.tx, this.storeName, def)
  }

  put(value: Row): FakeRequest<string> {
    const req = new FakeRequest<string>()
    this.tx.addRequest(req, () => {
      const data = this.data
      const key = String(value[data.keyPath])
      for (const def of data.indexes.values()) {
        if (!def.unique) continue
        for (const [pk, row] of data.rows) {
          if (pk !== key && String(row[def.keyPath]) === String(value[def.keyPath])) {
            throw namedError('ConstraintError', `unique index ${def.keyPath} violated`)
          }
        }
      }
      data.rows.set(key, clone(value))
      return key
    })
    return req
  }

  get(key: string): FakeRequest<Row | undefined> {
    const req = new FakeRequest<Row | undefined>()
    this.tx.addRequest(req, () => clone(this.tx.rowsForRead(this.storeName).get(String(key))))
    return req
  }

  getAll(): FakeRequest<Row[]> {
    const req = new FakeRequest<Row[]>()
    this.tx.addRequest(req, () => [...this.tx.rowsForRead(this.storeName).values()].map((r) => clone(r)))
    return req
  }

  delete(key: string): FakeRequest<void> {
    const req = new FakeRequest<void>()
    this.tx.addRequest(req, () => {
      this.data.rows.delete(String(key))
      return undefined
    })
    return req
  }

  clear(): FakeRequest<void> {
    const req = new FakeRequest<void>()
    this.tx.addRequest(req, () => {
      this.data.rows.clear()
      return undefined
    })
    return req
  }
}

class FakeTransaction {
  oncomplete: ((ev: { target: FakeTransaction }) => void) | null = null
  onerror: ((ev: { target: FakeTransaction }) => void) | null = null
  onabort: ((ev: { target: FakeTransaction }) => void) | null = null
  error: unknown = null
  versionchange = false
  active = false
  finished = false
  private pending = 0
  private readonly queued: Array<() => void> = []
  private snapshots = new Map<string, Map<string, Row>>()
  private backup: Map<string, Map<string, Row>> | null = null
  private structureBackup: Map<string, StoreData> | null = null

  constructor(
    readonly db: FakeDatabase,
    private readonly storeNames: string[],
    readonly mode: 'readonly' | 'readwrite' | 'versionchange',
  ) {}

  objectStore(name: string): FakeObjectStore {
    if (!this.versionchange && !this.storeNames.includes(name)) {
      throw namedError('NotFoundError', `store ${name} not in transaction scope`)
    }
    if (!this.db.data.stores.has(name)) throw namedError('NotFoundError', `no such store: ${name}`)
    return new FakeObjectStore(this.db, this, name)
  }

  rowsForRead(storeName: string): Map<string, Row> {
    if (this.mode === 'readonly') {
      return this.snapshots.get(storeName) ?? new Map()
    }
    const data = this.db.data.stores.get(storeName)
    return data ? data.rows : new Map()
  }

  addRequest<T>(req: FakeRequest<T>, exec: () => T): void {
    this.pending += 1
    const run = () => {
      if (this.finished) return
      let result: T
      try {
        result = exec()
      } catch (err) {
        this.pending -= 1
        req.error = err
        queueMicrotask(() => {
          req.onerror?.({ target: req })
          this.abort(err)
        })
        return
      }
      req.result = result
      queueMicrotask(() => {
        this.pending -= 1
        req.onsuccess?.({ target: req })
        this.scheduleCheck()
      })
    }
    if (this.active) queueMicrotask(run)
    else this.queued.push(run)
  }

  activate(): void {
    this.active = true
    // 只读事务激活时取快照（IDB 快照隔离）；读写事务留回滚备份
    for (const name of this.db.data.stores.keys()) {
      const rows = this.db.data.stores.get(name)!.rows
      const copy = new Map([...rows].map(([k, v]) => [k, clone(v)]))
      if (this.mode === 'readonly') this.snapshots.set(name, copy)
    }
    if (this.mode !== 'readonly') {
      this.backup = new Map(
        [...this.db.data.stores].map(([name, s]) => [
          name,
          new Map([...s.rows].map(([k, v]) => [k, clone(v)])),
        ]),
      )
      this.structureBackup = new Map(
        [...this.db.data.stores].map(([name, s]) => [
          name,
          { keyPath: s.keyPath, rows: s.rows, indexes: new Map(s.indexes) },
        ]),
      )
    }
    for (const run of this.queued.splice(0)) queueMicrotask(run)
  }

  scheduleCheck(): void {
    queueMicrotask(() => {
      if (!this.finished && this.active && this.pending === 0) this.finish()
    })
  }

  private finish(): void {
    this.finished = true
    this.db.txFinished(this)
    this.oncomplete?.({ target: this })
  }

  abort(err: unknown): void {
    if (this.finished) return
    this.finished = true
    this.error = err
    if (this.backup) {
      for (const [name, rows] of this.backup) {
        const store = this.db.data.stores.get(name)
        if (store) store.rows = rows
      }
    }
    if (this.versionchange && this.structureBackup) {
      this.db.data.stores = this.structureBackup
    }
    this.db.txFinished(this)
    this.onerror?.({ target: this })
    this.onabort?.({ target: this })
  }
}

class FakeDatabase {
  onversionchange: ((ev: { target: FakeDatabase }) => void) | null = null
  onclose: ((ev: { target: FakeDatabase }) => void) | null = null
  onerror: ((ev: { target: FakeDatabase }) => void) | null = null
  closed = false
  private readonly txQueue: FakeTransaction[] = []
  private readonly activeTxs = new Set<FakeTransaction>()

  constructor(
    readonly factory: FakeIDBFactory,
    readonly data: DBData,
  ) {}

  get objectStoreNames(): { contains: (name: string) => boolean } {
    return { contains: (name: string) => this.data.stores.has(name) }
  }

  createObjectStore(name: string, opts: { keyPath: string }): FakeObjectStore {
    const tx = this.factory.upgradingTx
    if (!tx) throw namedError('InvalidStateError', 'createObjectStore outside versionchange')
    this.data.stores.set(name, { keyPath: opts.keyPath, rows: new Map(), indexes: new Map() })
    return new FakeObjectStore(this, tx, name)
  }

  transaction(storeNames: string | string[], mode: 'readonly' | 'readwrite' = 'readonly'): FakeTransaction {
    if (this.closed) throw namedError('InvalidStateError', 'database connection is closed')
    const names = Array.isArray(storeNames) ? storeNames : [storeNames]
    for (const name of names) {
      if (!this.data.stores.has(name)) throw namedError('NotFoundError', `no such store: ${name}`)
    }
    this.factory.txCount += 1
    if (mode === 'readwrite') this.factory.rwTxCount += 1
    const tx = new FakeTransaction(this, names, mode)
    this.txQueue.push(tx)
    this.tryActivate()
    return tx
  }

  private tryActivate(): void {
    for (const tx of [...this.txQueue]) {
      if (tx.active || tx.finished) continue
      if (tx.mode === 'readwrite') {
        if (this.activeTxs.size === 0) {
          this.activeTxs.add(tx)
          tx.activate()
          tx.scheduleCheck()
        }
        break
      }
      const rwActive = [...this.activeTxs].some((t) => t.mode === 'readwrite')
      if (rwActive) break
      this.activeTxs.add(tx)
      tx.activate()
      tx.scheduleCheck()
    }
  }

  txFinished(tx: FakeTransaction): void {
    this.activeTxs.delete(tx)
    const idx = this.txQueue.indexOf(tx)
    if (idx >= 0) this.txQueue.splice(idx, 1)
    this.tryActivate()
  }

  close(): void {
    this.closed = true
  }

  /** 模拟 UA 异常关闭连接（触发 close 事件） */
  forceClose(): void {
    this.closed = true
    this.onclose?.({ target: this })
  }
}

class FakeIDBFactory {
  data: DBData | null = null
  openCount = 0
  txCount = 0
  rwTxCount = 0
  readonly connections: FakeDatabase[] = []
  upgradingTx: FakeTransaction | null = null

  open(_name: string, version = 1): FakeRequest<FakeDatabase> {
    this.openCount += 1
    const req = new FakeRequest<FakeDatabase>()
    queueMicrotask(() => {
      if (!this.data) this.data = { version: 0, stores: new Map() }
      if (version < this.data.version) {
        req.fail(namedError('VersionError', `requested ${version} < current ${this.data.version}`))
        return
      }
      const db = new FakeDatabase(this, this.data)
      this.connections.push(db)
      req.result = db
      if (version > this.data.version) {
        for (const conn of this.connections) {
          if (conn !== db && !conn.closed) conn.onversionchange?.({ target: conn })
        }
        const oldVersion = this.data.version
        const tx = new FakeTransaction(db, [...this.data.stores.keys()], 'versionchange')
        tx.versionchange = true
        req.transaction = tx
        this.upgradingTx = tx
        tx.oncomplete = () => {
          this.data!.version = version
          this.upgradingTx = null
          req.onsuccess?.({ target: req })
        }
        tx.onabort = () => {
          this.upgradingTx = null
          req.error = tx.error
          req.onerror?.({ target: req })
        }
        tx.activate()
        req.onupgradeneeded?.({ target: req, oldVersion, newVersion: version } as never)
        tx.scheduleCheck()
      } else {
        req.onsuccess?.({ target: req })
      }
    })
    return req
  }

  rawRows(storeName: string): Row[] {
    return [...(this.data?.stores.get(storeName)?.rows.values() ?? [])]
  }
}

/* ============================ localStorage 替身 ============================ */

class FakeLocalStorage {
  private readonly map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value))
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
}

/* ============================ 测试装配 ============================ */

const DB_NAME = 'navhub_favorites_sync_v1'

type OutboxModule = typeof import('../src/lib/favorites-sync-outbox')

let factory: FakeIDBFactory
let ls: FakeLocalStorage
let outbox: OutboxModule

const globals = globalThis as unknown as { window?: unknown }

async function loadOutbox(withIdb = true): Promise<void> {
  vi.resetModules()
  globals.window = {
    ...(withIdb ? { indexedDB: factory as unknown as IDBFactory } : {}),
    localStorage: ls as unknown as Storage,
  }
  outbox = await import('../src/lib/favorites-sync-outbox')
}

function mkMutation(over: Partial<OutboxMutation> & { itemId: string }): OutboxMutation {
  return {
    mutationId: `m-${over.itemId}-${Math.random().toString(36).slice(2, 8)}`,
    op: 'upsert',
    baseRevision: 1,
    changedFields: ['title'],
    payload: { title: 'X' },
    updatedAtMs: 1000,
    retryCount: 0,
    ...over,
  }
}

/** 按旧实现（v1、无索引）预置一个库，模拟存量用户数据 */
async function seedV1Database(rows: OutboxMutation[], conflicts: unknown[] = []): Promise<void> {
  const req = factory.open(DB_NAME, 1)
  const db = await new Promise<FakeDatabase>((resolve, reject) => {
    req.onupgradeneeded = () => {
      const d = req.result
      d.createObjectStore(OUTBOX_STORE, { keyPath: 'mutationId' })
      d.createObjectStore('sync_meta', { keyPath: 'key' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  const tx = db.transaction([OUTBOX_STORE, 'sync_meta'], 'readwrite')
  const done = new Promise<void>((resolve) => {
    tx.oncomplete = () => resolve()
  })
  const store = tx.objectStore(OUTBOX_STORE)
  for (const row of rows) store.put(row as unknown as Row)
  if (conflicts.length > 0) tx.objectStore('sync_meta').put({ key: 'conflicts', value: conflicts })
  await done
  db.close()
}

beforeEach(async () => {
  factory = new FakeIDBFactory()
  ls = new FakeLocalStorage()
  await loadOutbox()
})

afterEach(() => {
  delete globals.window
})

describe('收藏 Outbox 原子化（§4.1）', () => {
  it('并发 append 同一 itemId：存储层只留一条，字段合并、baseRevision 取最小、retryCount 取最大', async () => {
    const a = mkMutation({ itemId: 'site-1', mutationId: 'm-a', baseRevision: 5, changedFields: ['note'], retryCount: 2, payload: { note: 'A' } })
    const b = mkMutation({ itemId: 'site-1', mutationId: 'm-b', baseRevision: 3, changedFields: ['tags'], retryCount: 0, payload: { tags: ['x'] } })
    await Promise.all([outbox.appendMutation(a), outbox.appendMutation(b)])

    // 存储层原子性：同 itemId 在库里只能有一条（旧实现会留下两条）
    expect(factory.rawRows(OUTBOX_STORE)).toHaveLength(1)

    const queue = await outbox.readOutbox()
    expect(queue).toHaveLength(1)
    expect(new Set(queue[0].changedFields)).toEqual(new Set(['note', 'tags']))
    expect(queue[0].baseRevision).toBe(3)
    expect(queue[0].retryCount).toBe(2)
  })

  it('并发 append 后按 mutationId 删除：已同步项不复活', async () => {
    const a = mkMutation({ itemId: 'site-1', mutationId: 'm-a', changedFields: ['note'] })
    const b = mkMutation({ itemId: 'site-1', mutationId: 'm-b', changedFields: ['tags'] })
    await Promise.all([outbox.appendMutation(a), outbox.appendMutation(b)])

    const queue = await outbox.readOutbox()
    expect(queue).toHaveLength(1)
    await outbox.removeMutations(queue.map((m) => m.mutationId))
    // 旧实现：库里还有败者记录，删除胜者后 readOutbox 会把败者读回来
    expect(await outbox.readOutbox()).toEqual([])
    expect(factory.rawRows(OUTBOX_STORE)).toHaveLength(0)
  })

  it('并发 append 不同 itemId：互不干扰，各留一条', async () => {
    await Promise.all([
      outbox.appendMutation(mkMutation({ itemId: 'site-1', mutationId: 'm-1' })),
      outbox.appendMutation(mkMutation({ itemId: 'site-2', mutationId: 'm-2' })),
      outbox.appendMutation(mkMutation({ itemId: 'site-3', mutationId: 'm-3' })),
    ])
    const queue = await outbox.readOutbox()
    expect(queue.map((m) => m.itemId).sort()).toEqual(['site-1', 'site-2', 'site-3'])
  })

  it('串行 append 同一 itemId：合并语义与旧实现一致（保留最早 baseRevision、字段并集）', async () => {
    await outbox.appendMutation(mkMutation({ itemId: 'site-1', mutationId: 'm-1', baseRevision: 7, changedFields: ['title'] }))
    await outbox.appendMutation(mkMutation({ itemId: 'site-1', mutationId: 'm-2', baseRevision: 9, changedFields: ['note'], payload: { note: 'n' } }))
    const queue = await outbox.readOutbox()
    expect(queue).toHaveLength(1)
    expect(queue[0].mutationId).toBe('m-2')
    expect(queue[0].baseRevision).toBe(7)
    expect(new Set(queue[0].changedFields)).toEqual(new Set(['title', 'note']))
    expect(queue[0].payload).toEqual({ note: 'n' })
  })

  it('单事务与单例连接：一次 append 只开一个读写事务，全部操作只开一次连接', async () => {
    await outbox.appendMutation(mkMutation({ itemId: 'site-1', mutationId: 'm-1' }))
    expect(factory.rwTxCount).toBe(1)
    await outbox.appendMutation(mkMutation({ itemId: 'site-2', mutationId: 'm-2' }))
    await outbox.readOutbox()
    await outbox.removeMutations(['m-1', 'm-2'])
    await outbox.writeConflicts([])
    await outbox.readConflicts()
    await outbox.writeLastSyncedAt(1234)
    expect(await outbox.readLastSyncedAt()).toBe(1234)
    expect(factory.openCount).toBe(1)
    // removeMutations 两条 id 也只走一个读写事务
    const rwBefore = factory.rwTxCount
    await outbox.appendMutation(mkMutation({ itemId: 'site-3', mutationId: 'm-3' }))
    await outbox.appendMutation(mkMutation({ itemId: 'site-4', mutationId: 'm-4' }))
    await outbox.removeMutations(['m-3', 'm-4'])
    expect(factory.rwTxCount - rwBefore).toBe(3)
  })

  it('v1→v2 升级：存量记录不丢、重复 itemId 合并、by_itemId 唯一索引建成、冲突集保留', async () => {
    const dupA = mkMutation({ itemId: 'site-x', mutationId: 'm-x1', baseRevision: 4, changedFields: ['note'], payload: { note: '旧' } })
    const dupB = mkMutation({ itemId: 'site-x', mutationId: 'm-x2', baseRevision: 2, changedFields: ['tags'], payload: { tags: ['t'] } })
    const other = mkMutation({ itemId: 'site-y', mutationId: 'm-y1', baseRevision: 1, changedFields: ['title'] })
    await seedV1Database([dupA, dupB, other], [{ conflictId: 'c-1', itemId: 'site-x' }])

    const queue = await outbox.readOutbox()
    expect(factory.data?.version).toBe(2)
    const index = factory.data?.stores.get(OUTBOX_STORE)?.indexes.get('by_itemId')
    expect(index).toEqual({ keyPath: 'itemId', unique: true })
    expect(queue).toHaveLength(2)
    const x = queue.find((m) => m.itemId === 'site-x')!
    expect(x.baseRevision).toBe(2)
    expect(new Set(x.changedFields)).toEqual(new Set(['note', 'tags']))
    expect(factory.rawRows(OUTBOX_STORE)).toHaveLength(2)
    expect(await outbox.readConflicts()).toEqual([{ conflictId: 'c-1', itemId: 'site-x' }])

    // 升级后继续 append 同条目仍合并为一条
    await outbox.appendMutation(mkMutation({ itemId: 'site-x', mutationId: 'm-x3', baseRevision: 8, changedFields: ['folderId'] }))
    const after = await outbox.readOutbox()
    expect(after).toHaveLength(2)
    expect(new Set(after.find((m) => m.itemId === 'site-x')!.changedFields)).toEqual(new Set(['note', 'tags', 'folderId']))
  })

  it('连接被 UA 异常关闭后自愈：下一次操作重开连接且数据完好', async () => {
    await outbox.appendMutation(mkMutation({ itemId: 'site-1', mutationId: 'm-1' }))
    const conn = factory.connections[factory.connections.length - 1]
    conn.forceClose()
    const queue = await outbox.readOutbox()
    expect(queue.map((m) => m.mutationId)).toEqual(['m-1'])
    expect(factory.openCount).toBe(2)
    await outbox.appendMutation(mkMutation({ itemId: 'site-2', mutationId: 'm-2' }))
    expect((await outbox.readOutbox()).map((m) => m.itemId).sort()).toEqual(['site-1', 'site-2'])
  })

  it('clearOutbox 清空队列且不影响冲突集', async () => {
    await outbox.appendMutation(mkMutation({ itemId: 'site-1', mutationId: 'm-1' }))
    await outbox.writeConflicts([{ conflictId: 'c-1' } as never])
    await outbox.clearOutbox()
    expect(await outbox.readOutbox()).toEqual([])
    expect(await outbox.readConflicts()).toEqual([{ conflictId: 'c-1' }])
  })

  it('IndexedDB 不可用时降级 localStorage：并发 append 仍合并为一条', async () => {
    await loadOutbox(false)
    await Promise.all([
      outbox.appendMutation(mkMutation({ itemId: 'site-1', mutationId: 'm-a', baseRevision: 5, changedFields: ['note'] })),
      outbox.appendMutation(mkMutation({ itemId: 'site-1', mutationId: 'm-b', baseRevision: 3, changedFields: ['tags'] })),
    ])
    const queue = await outbox.readOutbox()
    expect(queue).toHaveLength(1)
    expect(new Set(queue[0].changedFields)).toEqual(new Set(['note', 'tags']))
    expect(queue[0].baseRevision).toBe(3)
    await outbox.removeMutations(queue.map((m) => m.mutationId))
    expect(await outbox.readOutbox()).toEqual([])
  })
})
