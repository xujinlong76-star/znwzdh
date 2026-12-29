import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutboxMutation, SyncConflictItem } from '../src/lib/favorites-sync'

/**
 * Outbox 三后端一致性守卫（2026-12-30 维护轮）。
 *
 * 降级链 IndexedDB → localStorage → 内存若只认第一个成功后端：
 *  - IDB 临时不可用期间落 localStorage 的待同步变更，IDB 恢复后被永久
 *    忽略（静默丢同步，徽标却显示已同步）；
 *  - clear/remove 只清一个后端，已清队列从旧后端复活重推。
 * 本文件锁：读合并三后端、清除/移除全后端、冲突集同口径。
 */

const LS_OUTBOX_KEY = 'navhub.favorites.outbox.v1'
const LS_CONFLICT_KEY = 'navhub.favorites.conflicts.v1'

function mkMutation(partial: Partial<OutboxMutation>): OutboxMutation {
  return {
    mutationId: 'm1',
    itemId: 'item1',
    op: 'upsert',
    baseRevision: 1,
    changedFields: ['title'],
    payload: { title: 'X' },
    updatedAtMs: 1000,
    retryCount: 0,
    ...partial,
  }
}

function mkConflict(partial: Partial<SyncConflictItem>): SyncConflictItem {
  return {
    conflictId: 'c1',
    itemId: 'item1',
    itemTitle: 'X',
    conflictType: 'field_divergence',
    divergedFields: ['title'],
    baseSnapshot: null,
    localSnapshot: null,
    remoteSnapshot: null,
    localUpdatedAtMs: 1000,
    remoteUpdatedAtMs: 1000,
    remoteRevision: 2,
    ...partial,
  }
}

/** 最小 fake IndexedDB：只实现 outbox 层用到的 open/transaction/objectStore 面 */
function makeFakeIndexedDB() {
  const stores = new Map<string, Map<string, unknown>>()
  const keyPaths = new Map<string, string>()
  const request = <T,>(produce: () => T) => {
    const req: { result?: T; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {}
    queueMicrotask(() => {
      try {
        req.result = produce()
        req.onsuccess?.()
      } catch (err) {
        req.error = err
        req.onerror?.()
      }
    })
    return req
  }
  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string, opts: { keyPath: string }) => {
      stores.set(name, new Map())
      keyPaths.set(name, opts.keyPath)
    },
    transaction: (storeName: string) => ({
      objectStore: (name: string) => {
        if (name !== storeName) throw new Error('store mismatch')
        const store = stores.get(name) ?? new Map<string, unknown>()
        stores.set(name, store)
        const keyPath = keyPaths.get(name) ?? 'mutationId'
        return {
          getAll: () => request(() => [...store.values()]),
          get: (key: string) => request(() => store.get(key)),
          put: (value: Record<string, unknown>) =>
            request(() => store.set(String(value[keyPath]), value)),
          delete: (key: string) => request(() => store.delete(key)),
          clear: () => request(() => store.clear()),
        }
      },
    }),
    close: () => {},
  }
  return {
    stores,
    open: () => {
      const req: {
        result: typeof db
        error?: unknown
        onsuccess?: () => void
        onerror?: () => void
        onupgradeneeded?: () => void
      } = { result: db }
      queueMicrotask(() => {
        req.onupgradeneeded?.()
        req.onsuccess?.()
      })
      return req
    },
  }
}

function makeFakeLocalStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size
    },
  }
}

describe('favorites-sync-outbox 三后端一致性', () => {
  let fakeIdb: ReturnType<typeof makeFakeIndexedDB>
  let fakeLs: ReturnType<typeof makeFakeLocalStorage>

  beforeEach(() => {
    vi.resetModules()
    fakeIdb = makeFakeIndexedDB()
    fakeLs = makeFakeLocalStorage()
    Object.defineProperty(globalThis, 'window', {
      value: { indexedDB: fakeIdb, localStorage: fakeLs },
      writable: true,
      configurable: true,
    })
  })

  it('IDB 为空但 localStorage 滞留变更：合并读不丢同步', async () => {
    fakeLs.setItem(LS_OUTBOX_KEY, JSON.stringify([mkMutation({ mutationId: 'ls1' })]))
    const { readOutbox } = await import('../src/lib/favorites-sync-outbox')
    const list = await readOutbox()
    expect(list.map((m) => m.mutationId)).toEqual(['ls1'])
  })

  it('同条目跨后端：最新 payload 胜出、baseRevision 取最早', async () => {
    fakeLs.setItem(
      LS_OUTBOX_KEY,
      JSON.stringify([
        mkMutation({ mutationId: 'old', baseRevision: 3, updatedAtMs: 1000, payload: { title: '旧' } }),
      ]),
    )
    const { appendMutation, readOutbox } = await import('../src/lib/favorites-sync-outbox')
    await appendMutation(
      mkMutation({ mutationId: 'new', baseRevision: 5, updatedAtMs: 2000, payload: { title: '新' } }),
    )
    const list = await readOutbox()
    expect(list).toHaveLength(1)
    expect(list[0].payload).toEqual({ title: '新' })
    expect(list[0].baseRevision).toBe(3)
  })

  it('clearOutbox 全后端清空：兜底旧队列不复活', async () => {
    fakeLs.setItem(LS_OUTBOX_KEY, JSON.stringify([mkMutation({ mutationId: 'ls1' })]))
    const { appendMutation, clearOutbox, readOutbox } = await import(
      '../src/lib/favorites-sync-outbox'
    )
    await appendMutation(mkMutation({ mutationId: 'idb1', itemId: 'item2' }))
    await clearOutbox()
    expect(await readOutbox()).toEqual([])
    expect(fakeLs.getItem(LS_OUTBOX_KEY)).toBeNull()
  })

  it('removeMutations 全后端移除：IDB 成功也清 localStorage 副本', async () => {
    fakeLs.setItem(
      LS_OUTBOX_KEY,
      JSON.stringify([mkMutation({ mutationId: 'done1' }), mkMutation({ mutationId: 'keep1', itemId: 'item2' })]),
    )
    const { removeMutations, readOutbox } = await import('../src/lib/favorites-sync-outbox')
    await removeMutations(['done1'])
    const list = await readOutbox()
    expect(list.map((m) => m.mutationId)).toEqual(['keep1'])
  })

  it('冲突集：IDB 为空时合并读 localStorage 滞留冲突，写空集清兜底', async () => {
    fakeLs.setItem(LS_CONFLICT_KEY, JSON.stringify([mkConflict({})]))
    const { readConflicts, writeConflicts } = await import('../src/lib/favorites-sync-outbox')
    expect((await readConflicts()).map((c) => c.conflictId)).toEqual(['c1'])
    await writeConflicts([])
    expect(fakeLs.getItem(LS_CONFLICT_KEY)).toBeNull()
    expect(await readConflicts()).toEqual([])
  })

  it('IDB 不可用时仍读 localStorage 队列（降级不丢）', async () => {
    Object.defineProperty(globalThis, 'window', {
      value: { localStorage: fakeLs },
      writable: true,
      configurable: true,
    })
    fakeLs.setItem(LS_OUTBOX_KEY, JSON.stringify([mkMutation({ mutationId: 'ls1' })]))
    const { readOutbox } = await import('../src/lib/favorites-sync-outbox')
    expect((await readOutbox()).map((m) => m.mutationId)).toEqual(['ls1'])
  })
})
