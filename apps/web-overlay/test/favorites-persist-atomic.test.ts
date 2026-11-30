import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __getSharedFavoritesForTests,
  __resetFavoritesForTests,
  __setSharedFavoritesForTests,
  addFavoritesLocal,
  applyMetaUpdate,
  clearFavoritesLocal,
  restoreRemovedFavorites,
  snapshotAndRemoveLocal,
  type LocalFavorite,
} from '@/hooks/useFavorites'

const KEY = 'navhub.favorites.v1'
const original: LocalFavorite[] = [
  { siteId: 'a', title: 'A', href: 'https://a.example', createdAt: 1000, note: '原备注' },
  { siteId: 'b', title: 'B', href: 'https://b.example', createdAt: 2000 },
]
let store: Map<string, string>
let failWrites: boolean

beforeEach(() => {
  store = new Map([[KEY, JSON.stringify(original)]])
  failWrites = true
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key === KEY && failWrites) throw new Error('QuotaExceededError')
        store.set(key, value)
      },
      removeItem: (key: string) => store.delete(key),
    },
    dispatchEvent: () => true,
  })
  __resetFavoritesForTests()
  __setSharedFavoritesForTests(original)
})

afterEach(() => {
  __resetFavoritesForTests()
  vi.unstubAllGlobals()
})

describe('收藏失败写入不发布共享状态', () => {
  it.each([
    { name: '删除', run: () => snapshotAndRemoveLocal(['a'], 'single'), failure: null },
    { name: '清空', run: () => clearFavoritesLocal(), failure: null },
    { name: '新增', run: () => addFavoritesLocal([{ siteId: 'c', title: 'C', href: 'https://c.example', createdAt: 3000 }]), failure: null },
    { name: '编辑备注', run: () => applyMetaUpdate('a', { note: '新备注' }), failure: false },
  ])('$name 失败时内存、磁盘和副作用均不改变', ({ run, failure }) => {
    expect(run()).toBe(failure)
    expect(__getSharedFavoritesForTests()).toEqual(original)
    expect(store.get(KEY)).toBe(JSON.stringify(original))
    expect(store.has('navhub.favorites.dirty.v1')).toBe(false)
    expect(store.has('navhub.favorites.trash.v1')).toBe(false)
  })

  it('恢复失败时不会在内存里复活条目', () => {
    const restored = { siteId: 'c', title: 'C', href: 'https://c.example', createdAt: 3000 }
    expect(restoreRemovedFavorites([{ item: restored, index: 0 }], 'trash').ok).toBe(false)
    expect(__getSharedFavoritesForTests()).toEqual(original)
    expect(store.get(KEY)).toBe(JSON.stringify(original))
    expect(store.has('navhub.favorites.dirty.v1')).toBe(false)
  })

  it('存储恢复后可重试原操作，并只保存一次真实变更', () => {
    expect(snapshotAndRemoveLocal(['a'], 'single')).toBeNull()
    failWrites = false
    const result = snapshotAndRemoveLocal(['a'], 'single')
    expect(result?.removed.map(entry => entry.item.siteId)).toEqual(['a'])
    expect(__getSharedFavoritesForTests().map(item => item.siteId)).toEqual(['b'])
    expect(JSON.parse(store.get(KEY)!)).toEqual([original[1]])
    expect(JSON.parse(store.get('navhub.favorites.trash.v1')!).items.map((item: { siteId: string }) => item.siteId)).toEqual(['a'])
    expect(JSON.parse(store.get('navhub.favorites.dirty.v1')!)).toEqual(['a'])
  })
})
