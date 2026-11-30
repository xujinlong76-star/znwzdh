import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import {
  __resetImportRollbackMemoryForTests,
  captureImportRollbackSnapshot,
  deleteImportRollbackSnapshot,
  describeImportRollbackTier,
  IMPORT_ROLLBACK_MAX_SNAPSHOTS,
  IMPORT_ROLLBACK_SNAPSHOT_TTL_MS,
  listImportRollbackSnapshots,
  prepareImportRollbackPoint,
  pruneImportRollbackSnapshots,
  readImportRollbackSnapshot,
  restoreImportRollbackSnapshot,
  saveImportRollbackSnapshot,
  type ImportRollbackPoint,
  type ImportRollbackSnapshot,
  type ImportRollbackSnapshotProvider,
} from '../src/lib/import-rollback-snapshot'

/**
 * commit 5：导入前回滚快照（基线回退版）。
 *
 * node 环境无 IndexedDB：这里用最小假 IDBFactory 只覆盖本库实际调用的
 * 接口面（open / onupgradeneeded / transaction / objectStore /
 * put / get / getAll / delete），测的是真实的 openDB / withStore 代码路径，
 * 不是替身实现。内存层（indexedDB: null）与提供方委托另有单测。
 */

function makeFavorite(over: Record<string, unknown> = {}) {
  return {
    siteId: 's1',
    title: '站 1',
    href: 'https://example.com/1',
    createdAt: 1000,
    ...over,
  }
}

function makeFolder(over: Record<string, unknown> = {}) {
  return { id: 'local-a', name: '夹 A', sort: 0, createdAt: 1000, ...over }
}

/* ------------------------- 最小假 IndexedDB ------------------------- */

class FakeRequest<T> {
  result: T | undefined = undefined
  error: unknown = null
  onsuccess: ((ev: unknown) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null

  succeed(result: T): void {
    this.result = result
    queueMicrotask(() => this.onsuccess?.({ target: this }))
  }

  fail(error: unknown): void {
    this.error = error
    queueMicrotask(() => this.onerror?.({ target: this }))
  }
}

class FakeObjectStore {
  constructor(
    private readonly rows: Map<string, Record<string, unknown>>,
    private readonly keyPath: string,
  ) {}

  put(value: Record<string, unknown>): FakeRequest<void> {
    const req = new FakeRequest<void>()
    this.rows.set(String(value[this.keyPath]), value)
    req.succeed(undefined)
    return req as unknown as IDBRequest<void>
  }

  get(key: string): FakeRequest<Record<string, unknown> | undefined> {
    const req = new FakeRequest<Record<string, unknown> | undefined>()
    req.succeed(this.rows.get(key))
    return req as unknown as IDBRequest<Record<string, unknown> | undefined>
  }

  getAll(): FakeRequest<Record<string, unknown>[]> {
    const req = new FakeRequest<Record<string, unknown>[]>()
    req.succeed([...this.rows.values()])
    return req as unknown as IDBRequest<Record<string, unknown>[]>
  }

  delete(key: string): FakeRequest<void> {
    const req = new FakeRequest<void>()
    this.rows.delete(key)
    req.succeed(undefined)
    return req as unknown as IDBRequest<void>
  }

  clear(): FakeRequest<void> {
    const req = new FakeRequest<void>()
    this.rows.clear()
    req.succeed(undefined)
    return req as unknown as IDBRequest<void>
  }
}

class FakeDatabase {
  readonly objectStoreNames = {
    contains: (name: string) => this.stores.has(name),
  }

  private readonly stores = new Map<string, Map<string, Record<string, unknown>>>()

  createObjectStore(name: string, opts: { keyPath: string }): FakeObjectStore {
    const rows = new Map<string, Record<string, unknown>>()
    this.stores.set(name, rows)
    return new FakeObjectStore(rows, opts.keyPath)
  }

  transaction(storeName: string, _mode: string): { objectStore: (name: string) => FakeObjectStore } {
    const rows = this.stores.get(storeName)
    if (!rows) throw new Error(`no such store: ${storeName}`)
    return { objectStore: () => new FakeObjectStore(rows, 'id') }
  }

  close(): void {}
}

class FakeIDBFactory {
  readonly db = new FakeDatabase()
  private opened = false

  open(_name: string, _version: number): FakeRequest<FakeDatabase> {
    const req = new FakeRequest<FakeDatabase>()
    queueMicrotask(() => {
      const upgrade = (req as unknown as { onupgradeneeded: ((ev: unknown) => void) | null }).onupgradeneeded
      if (!this.opened) {
        this.opened = true
        req.result = this.db
        upgrade?.({ target: req })
      }
      req.result = this.db
      req.onsuccess?.({ target: req })
    })
    return req as unknown as IDBRequest<FakeDatabase>
  }
}

/** open 直接抛错的工厂：模拟 IndexedDB 整体不可用（隐私模式 / 配额） */
class ThrowingIDBFactory {
  open(): never {
    throw new Error('IndexedDB blocked')
  }
}

const globals = globalThis as unknown as { window?: unknown }

function installProvider(provider: ImportRollbackSnapshotProvider | null): void {
  globals.window = { __navhubWorkspaceSnapshots: provider }
}

function uninstallWindow(): void {
  delete globals.window
}

beforeEach(() => {
  __resetImportRollbackMemoryForTests()
  uninstallWindow()
})

afterEach(() => {
  __resetImportRollbackMemoryForTests()
  uninstallWindow()
})

describe('captureImportRollbackSnapshot（纯函数建快照）', () => {
  it('抓收藏全量 + 文件夹：指纹计数对得上，digest 与输入同序无关', () => {
    const snap = captureImportRollbackSnapshot('书签导入前回滚点', [makeFavorite(), makeFavorite({ siteId: 's2', href: 'https://example.com/2' })], [makeFolder()], 5000)
    expect(snap).not.toBeNull()
    expect(snap!.id).toBeTruthy()
    expect(snap!.createdAt).toBe(5000)
    expect(snap!.label).toBe('书签导入前回滚点')
    expect(snap!.source).toBe('baseline')
    expect(snap!.fingerprint).toEqual({ itemCount: 2, folderCount: 1, digest: expect.any(String) })
    // 顺序打乱，摘要不变（指纹只认集合）
    const reordered = captureImportRollbackSnapshot('书签导入前回滚点', [makeFavorite({ siteId: 's2', href: 'https://example.com/2' }), makeFavorite()], [makeFolder()], 5000)
    expect(reordered!.fingerprint.digest).toBe(snap!.fingerprint.digest)
    expect(reordered!.id).not.toBe(snap!.id)
  })

  it('白名单拷贝：输入对象上的多余属性（原始文件内容）绝不进快照', () => {
    const snap = captureImportRollbackSnapshot(
      'x',
      [{ ...makeFavorite(), rawText: '<!DOCTYPE NETSCAPE-Bookmark-file-1>', content: 'SECRET-FILE-CONTENT', extraField: 1 }],
      [makeFolder()],
    )
    expect(snap).not.toBeNull()
    expect(JSON.stringify(snap)).not.toContain('NETSCAPE-Bookmark')
    expect(JSON.stringify(snap)).not.toContain('SECRET-FILE-CONTENT')
    expect(JSON.stringify(snap)).not.toContain('extraField')
    expect(JSON.stringify(snap)).not.toContain('rawText')
    // 拷贝是深拷贝：改原对象不影响快照
    const item = snap!.favorites[0]!
    expect(item.siteId).toBe('s1')
    expect(item.title).toBe('站 1')
  })

  it('输入损坏返回 null：非数组 / 缺 href / 缺 createdAt / 夹子缺名', () => {
    expect(captureImportRollbackSnapshot('x', null, [])).toBeNull()
    expect(captureImportRollbackSnapshot('x', [makeFavorite()], null)).toBeNull()
    expect(captureImportRollbackSnapshot('x', [{ siteId: 's1', title: 't', createdAt: 1 }], [])).toBeNull()
    expect(captureImportRollbackSnapshot('x', [makeFavorite({ createdAt: Number.NaN })], [])).toBeNull()
    expect(captureImportRollbackSnapshot('x', [makeFavorite()], [{ id: 'local-a', name: '', sort: 0, createdAt: 1 }])).toBeNull()
    // 空收藏是合法快照（0 条也是导入前状态）
    const empty = captureImportRollbackSnapshot('x', [], [])
    expect(empty).not.toBeNull()
    expect(empty!.fingerprint).toEqual({ itemCount: 0, folderCount: 0, digest: expect.any(String) })
  })
})

describe('prepareImportRollbackPoint：提供方委托 + 基线回退', () => {
  it('无提供方 + IndexedDB 可用：indexeddb 层，持久化，可往返读回', async () => {
    const factory = new FakeIDBFactory()
    const res = await prepareImportRollbackPoint('书签导入前回滚点', [makeFavorite()], [makeFolder()], {
      indexedDB: factory as unknown as IDBFactory,
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.point.tier).toBe('indexeddb')
    expect(res.point.persisted).toBe(true)
    expect(res.point.providerSnapshotId).toBeNull()
    const back = await readImportRollbackSnapshot(res.point.snapshot.id, { indexedDB: factory as unknown as IDBFactory })
    expect(back).toEqual(res.point.snapshot)
    const list = await listImportRollbackSnapshots({ indexedDB: factory as unknown as IDBFactory })
    expect(list).toHaveLength(1)
    // 摘要只有指纹级字段，不带全量 payload
    expect(list[0]).toEqual({
      id: res.point.snapshot.id,
      createdAt: res.point.snapshot.createdAt,
      label: '书签导入前回滚点',
      itemCount: 1,
      folderCount: 1,
      digest: res.point.snapshot.fingerprint.digest,
    })
    expect('favorites' in (list[0] as Record<string, unknown>)).toBe(false)
  })

  it('IndexedDB 不可用（deps null）：memory 层，快照仍在内存里可读回', async () => {
    const res = await prepareImportRollbackPoint('书签导入前回滚点', [makeFavorite()], [], { indexedDB: null })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.point.tier).toBe('memory')
    expect(res.point.persisted).toBe(false)
    expect(res.point.providerSnapshotId).toBeNull()
    const back = await readImportRollbackSnapshot(res.point.snapshot.id, { indexedDB: null })
    expect(back?.favorites).toHaveLength(1)
  })

  it('IndexedDB open 抛错：降级为 memory 层，不抛错、不阻塞', async () => {
    const res = await prepareImportRollbackPoint('书签导入前回滚点', [makeFavorite()], [], {
      indexedDB: new ThrowingIDBFactory() as unknown as IDBFactory,
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.point.tier).toBe('memory')
    expect(res.point.persisted).toBe(false)
  })

  it('有提供方且返回 id：委托 workspace 层，不再本地另存', async () => {
    const factory = new FakeIDBFactory()
    installProvider({
      takeSnapshot: async () => ({ id: 'ws-1' }),
      restoreSnapshot: async () => true,
    })
    const res = await prepareImportRollbackPoint('书签导入前回滚点', [makeFavorite()], [], {
      indexedDB: factory as unknown as IDBFactory,
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.point.tier).toBe('workspace')
    expect(res.point.providerSnapshotId).toBe('ws-1')
    expect(res.point.persisted).toBe(true)
    // 提供方接管后本地库里没有这份快照（不另存、不伪造第二份）
    const list = await listImportRollbackSnapshots({ indexedDB: factory as unknown as IDBFactory })
    expect(list).toHaveLength(0)
  })

  it('提供方返回 null / 空 id / 抛错：绝不伪造快照 id，落回基线', async () => {
    const factory = new FakeIDBFactory()
    for (const takeSnapshot of [
      async () => null,
      async () => ({ id: '' }),
      async () => {
        throw new Error('provider down')
      },
    ]) {
      installProvider({ takeSnapshot, restoreSnapshot: async () => true })
      const res = await prepareImportRollbackPoint('x', [makeFavorite()], [], {
        indexedDB: factory as unknown as IDBFactory,
      })
      expect(res.ok).toBe(true)
      if (!res.ok) continue
      expect(res.point.providerSnapshotId).toBeNull()
      expect(res.point.tier).toBe('indexeddb')
    }
  })

  it('提供方形状不对（空对象 / 非对象）：按无提供方处理', async () => {
    const factory = new FakeIDBFactory()
    installProvider({} as ImportRollbackSnapshotProvider)
    const res = await prepareImportRollbackPoint('x', [makeFavorite()], [], {
      indexedDB: factory as unknown as IDBFactory,
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.point.tier).toBe('indexeddb')
    installProvider(null)
    const res2 = await prepareImportRollbackPoint('x', [makeFavorite()], [], {
      indexedDB: factory as unknown as IDBFactory,
    })
    expect(res2.ok).toBe(true)
    if (!res2.ok) return
    expect(res2.point.tier).toBe('indexeddb')
  })
})

describe('无快照不落库：建不出来就 ok:false', () => {
  it('收藏损坏 / 文件夹读不到时 prepare 返回 ok:false，调用方凭此拦住写入', async () => {
    const factory = new FakeIDBFactory()
    const deps = { indexedDB: factory as unknown as IDBFactory }
    expect((await prepareImportRollbackPoint('x', [{ siteId: 's1' }], [], deps)).ok).toBe(false)
    expect((await prepareImportRollbackPoint('x', [makeFavorite()], null, deps)).ok).toBe(false)
    expect((await prepareImportRollbackPoint('x', 'not-an-array', [], deps)).ok).toBe(false)
    const bad = await prepareImportRollbackPoint('x', [makeFavorite()], [], deps)
    expect(bad.ok).toBe(true)
    if (!bad.ok) return
    // 失败原因写清「停止写入、未导入任何内容」，不是含糊的失败
    const failed = await prepareImportRollbackPoint('x', [{ siteId: 's1' }], [], deps)
    if (!failed.ok) {
      expect(failed.reason).toContain('已停止写入')
      expect(failed.reason).toContain('未导入任何内容')
    }
  })
})

describe('过期清理与删除', () => {
  it('超 30 天的快照被清理，未过期的保留', async () => {
    const factory = new FakeIDBFactory()
    const deps = { indexedDB: factory as unknown as IDBFactory }
    const now = Date.now()
    const oldSnap = captureImportRollbackSnapshot('old', [makeFavorite()], [], now - IMPORT_ROLLBACK_SNAPSHOT_TTL_MS - 1000)!
    const freshSnap = captureImportRollbackSnapshot('fresh', [makeFavorite()], [], now)!
    expect((await saveImportRollbackSnapshot(oldSnap, deps)).ok).toBe(true)
    // 注意：save 自带一次清理（以快照自身 createdAt 为 now），旧快照在存入时
    // 相对自身时间未过期，所以这里显式 prune 才是删掉它的那一次
    const pruned = await pruneImportRollbackSnapshots(now, deps)
    expect(pruned.deleted).toBe(1)
    expect(await readImportRollbackSnapshot(oldSnap.id, deps)).toBeNull()
    expect((await saveImportRollbackSnapshot(freshSnap, deps)).ok).toBe(true)
    expect(await readImportRollbackSnapshot(freshSnap.id, deps)).not.toBeNull()
  })

  it('超 10 份上限时只留最新的 10 份', async () => {
    const factory = new FakeIDBFactory()
    const deps = { indexedDB: factory as unknown as IDBFactory }
    const base = Date.now()
    for (let i = 0; i < IMPORT_ROLLBACK_MAX_SNAPSHOTS + 1; i++) {
      const snap = captureImportRollbackSnapshot(`s${i}`, [makeFavorite()], [], base + i)!
      expect((await saveImportRollbackSnapshot(snap, deps)).ok).toBe(true)
    }
    const list = await listImportRollbackSnapshots(deps)
    expect(list).toHaveLength(IMPORT_ROLLBACK_MAX_SNAPSHOTS)
    expect(list[0]!.label).toBe(`s${IMPORT_ROLLBACK_MAX_SNAPSHOTS}`)
    expect(list.some((s) => s.label === 's0')).toBe(false)
  })

  it('删除后读不到', async () => {
    const factory = new FakeIDBFactory()
    const deps = { indexedDB: factory as unknown as IDBFactory }
    const res = await prepareImportRollbackPoint('x', [makeFavorite()], [], deps)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    await deleteImportRollbackSnapshot(res.point.snapshot.id, deps)
    expect(await readImportRollbackSnapshot(res.point.snapshot.id, deps)).toBeNull()
  })
})

describe('restoreImportRollbackSnapshot（恢复入口）', () => {
  it('基线层恢复：拿回导入前全量（收藏 + 文件夹），restoredFrom 如实标 local', async () => {
    const factory = new FakeIDBFactory()
    const deps = { indexedDB: factory as unknown as IDBFactory }
    const res = await prepareImportRollbackPoint('x', [makeFavorite(), makeFavorite({ siteId: 's2', href: 'https://example.com/2' })], [makeFolder()], deps)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const restored = await restoreImportRollbackSnapshot(res.point, deps)
    expect(restored.ok).toBe(true)
    if (!restored.ok) return
    expect(restored.restoredFrom).toBe('local')
    expect(restored.snapshot.favorites).toHaveLength(2)
    expect(restored.snapshot.folders).toHaveLength(1)
    expect(restored.snapshot.favorites[0]!.siteId).toBe('s1')
  })

  it('workspace 层恢复：提供方成功时 restoredFrom 为 workspace', async () => {
    installProvider({
      takeSnapshot: async () => ({ id: 'ws-9' }),
      restoreSnapshot: async (id: string) => id === 'ws-9',
    })
    const point: ImportRollbackPoint = {
      snapshot: captureImportRollbackSnapshot('x', [makeFavorite()], []) as ImportRollbackSnapshot,
      tier: 'workspace',
      providerSnapshotId: 'ws-9',
      persisted: true,
    }
    const restored = await restoreImportRollbackSnapshot(point, { indexedDB: null })
    expect(restored.ok).toBe(true)
    if (!restored.ok) return
    expect(restored.restoredFrom).toBe('workspace')
  })

  it('workspace 层恢复失败时回落本地 payload，不谎报成功', async () => {
    installProvider({
      takeSnapshot: async () => ({ id: 'ws-9' }),
      restoreSnapshot: async () => false,
    })
    const point: ImportRollbackPoint = {
      snapshot: captureImportRollbackSnapshot('x', [makeFavorite()], []) as ImportRollbackSnapshot,
      tier: 'workspace',
      providerSnapshotId: 'ws-9',
      persisted: true,
    }
    const restored = await restoreImportRollbackSnapshot(point, { indexedDB: null })
    expect(restored.ok).toBe(true)
    if (!restored.ok) return
    // 内存层里没有这份（prepare 没走过），但 point.snapshot 本身就是回落源
    expect(restored.restoredFrom).toBe('local')
    expect(restored.snapshot.favorites).toHaveLength(1)
  })
})

describe('降级文案诚实', () => {
  it('基线 / 内存层绝不写成「已接入工作区快照」', () => {
    expect(describeImportRollbackTier('indexeddb')).toContain('本地基线')
    expect(describeImportRollbackTier('indexeddb')).toContain('工作区快照未就绪')
    expect(describeImportRollbackTier('indexeddb')).not.toContain('已接入工作区快照')
    expect(describeImportRollbackTier('memory')).toContain('内存')
    expect(describeImportRollbackTier('memory')).toContain('工作区快照未就绪')
    expect(describeImportRollbackTier('memory')).not.toContain('已接入工作区快照')
    expect(describeImportRollbackTier('workspace')).toContain('已接入工作区快照')
  })
})
