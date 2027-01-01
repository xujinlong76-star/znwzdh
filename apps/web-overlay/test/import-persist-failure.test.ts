import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import {
  useFavorites,
  __resetFavoritesForTests,
  __setSharedFavoritesForTests,
  type FavoritesApi,
  type LocalFavorite,
} from '../src/hooks/useFavorites'

/**
 * B-5：`importJson` 吞掉 `persist` 失败的回归测试。
 *
 * 环境：仓库 vitest 是 node 环境、无 jsdom / @testing-library——组件挂载
 * 测不了，但 hook 本体可以用 `renderToString` 跑一次拿到 `importJson`
 * （effects 在 SSR 下不跑，importJson 只依赖模块级共享状态与 localStorage）。
 * quota 满用“setItem 抛错”的 localStorage 模拟（saveLocal 收到抛错返回 false）。
 */

const FAVORITES_KEY = 'navhub.favorites.v1'
const DIRTY_KEY = 'navhub.favorites.dirty.v1'

const globals = globalThis as unknown as { window?: unknown; localStorage?: unknown }

function installStorage(opts: { failSet?: boolean; seed?: Record<string, string> }) {
  const store: Record<string, string> = { ...(opts.seed ?? {}) }
  const localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => {
      if (opts.failSet) throw new Error('QuotaExceededError')
      store[k] = String(v)
    },
    removeItem: (k: string) => {
      delete store[k]
    },
  }
  globals.localStorage = localStorage
  globals.window = {
    localStorage,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  }
  return store
}

function captureApi(): FavoritesApi {
  let api: FavoritesApi | null = null
  function Probe() {
    api = useFavorites()
    return null
  }
  renderToString(createElement(Probe))
  if (!api) throw new Error('hook did not run')
  return api
}

function importPayload(items: Array<Record<string, unknown>>, opts?: { stale?: boolean }): string {
  return JSON.stringify(opts?.stale ? { version: 1, staleSnapshot: true, items } : { version: 1, items })
}

describe('B-5：importJson 不再把未落盘的 chunk 报成成功', () => {
  it('persist 失败时返回 ok:false + 本地存储不可用，不置脏、不报新增', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([])
    const store = installStorage({ failSet: true })
    try {
      const api = captureApi()
      const res = api.importJson(
        importPayload([
          { siteId: 'x1', title: '站 1', href: 'https://example.com/x1', createdAt: 1 },
          // 模板非法条：失败返回里 skippedInvalid 也要照实上报
          { siteId: 'x2', title: '坏模板', href: 'https://example.com/x2', quickPrefix: 'gh', templateUrl: 'javascript:alert({q})', createdAt: 1 },
        ]),
      )
      expect(res.ok).toBe(false)
      expect(res.error).toBe('本地存储不可用')
      expect(res.imported).toBe(0)
      expect(res.addedSiteIds).toEqual([])
      expect(res.skippedInvalid).toBe(1)
      // 失败时不置脏：没存进去的条目没有待推变更
      expect(store[DIRTY_KEY]).toBeUndefined()
      expect(store[FAVORITES_KEY]).toBeUndefined()
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })

  it('persist 成功时照常 ok:true、报实际新增、置脏', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([])
    const store = installStorage({})
    try {
      const api = captureApi()
      const res = api.importJson(
        importPayload([{ siteId: 'x1', title: '站 1', href: 'https://example.com/x1', createdAt: 1 }]),
      )
      expect(res.ok).toBe(true)
      expect(res.imported).toBe(1)
      expect(res.addedSiteIds).toEqual(['x1'])
      expect(store[FAVORITES_KEY]).toContain('x1')
      expect(store[DIRTY_KEY]).toContain('x1')
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })

  it('先成功、后 quota 满：第二次失败不影响第一次已落盘的成功', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([])
    const store = installStorage({})
    try {
      const api = captureApi()
      const first = api.importJson(
        importPayload([{ siteId: 'x1', title: '站 1', href: 'https://example.com/x1', createdAt: 1 }]),
      )
      expect(first.ok).toBe(true)
      const diskAfterFirst = store[FAVORITES_KEY]
      expect(diskAfterFirst).toContain('x1')
      // 第二次写盘开始抛错（quota 在两次写入之间满了）
      const failing = {
        getItem: (k: string) => (k in store ? store[k] : null),
        setItem: () => {
          throw new Error('QuotaExceededError')
        },
        removeItem: (k: string) => {
          delete store[k]
        },
      }
      globals.localStorage = failing
      globals.window = { localStorage: failing, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true }
      const second = api.importJson(
        importPayload([{ siteId: 'x2', title: '站 2', href: 'https://example.com/x2', createdAt: 1 }]),
      )
      expect(second.ok).toBe(false)
      expect(second.error).toBe('本地存储不可用')
      // 磁盘仍是第一次的结果：失败的 chunk 没有覆盖、没有谎报
      expect(store[FAVORITES_KEY]).toBe(diskAfterFirst)
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })
})

describe('F3：exportJson stale 快照标记', () => {
  const sampleItems: LocalFavorite[] = [
    { siteId: 'x1', title: '站 1', href: 'https://example.com/x1', createdAt: 1 },
    { siteId: 'x2', title: '站 2', href: 'https://example.com/x2', createdAt: 2, triageStatus: 'inbox', triageAt: 2 },
  ]

  it('stale 时顶层带 staleSnapshot:true，items 原样且仍剥离分流字段', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([])
    installStorage({})
    try {
      const api = captureApi()
      const parsed = JSON.parse(api.exportJson(sampleItems, true)) as {
        version: number
        staleSnapshot?: boolean
        items: Array<Record<string, unknown>>
      }
      expect(parsed.version).toBe(1)
      expect(parsed.staleSnapshot).toBe(true)
      expect(parsed.items).toHaveLength(2)
      expect(parsed.items[0]?.siteId).toBe('x1')
      expect(parsed.items[1]?.siteId).toBe('x2')
      // stale 标记不破坏分流字段剥离（与 triage :341 同口径）
      for (const item of parsed.items) {
        expect(item).not.toHaveProperty('triageStatus')
        expect(item).not.toHaveProperty('triageAt')
      }
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })

  it('新鲜导出与改动前一致：无 staleSnapshot 键', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([])
    installStorage({})
    try {
      const api = captureApi()
      for (const stale of [undefined, false] as const) {
        const parsed = JSON.parse(api.exportJson(sampleItems, stale)) as Record<string, unknown>
        expect(Object.hasOwn(parsed, 'staleSnapshot')).toBe(false)
        expect(parsed.version).toBe(1)
        expect((parsed.items as unknown[]).length).toBe(2)
      }
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })

  it('含 staleSnapshot 的文件正常导入，计数与无标记文件一致', () => {
    const row = { siteId: 'x1', title: '站 1', href: 'https://example.com/x1', createdAt: 1 }
    const runOnce = (json: string) => {
      __resetFavoritesForTests()
      __setSharedFavoritesForTests([])
      const store = installStorage({})
      try {
        const api = captureApi()
        const res = api.importJson(json)
        return { res, disk: store[FAVORITES_KEY] as string | undefined }
      } finally {
        delete globals.window
        delete globals.localStorage
        __resetFavoritesForTests()
      }
    }
    const plain = runOnce(importPayload([row]))
    expect(plain.res.ok).toBe(true)
    expect(plain.res.imported).toBe(1)
    const stale = runOnce(importPayload([row], { stale: true }))
    expect(stale.res.ok).toBe(true)
    expect(stale.res.imported).toBe(plain.res.imported)
    expect(stale.res.updated).toBe(plain.res.updated)
    expect(stale.res.alreadyExisted).toBe(plain.res.alreadyExisted)
    // 标记只在文件顶层，不进条目、不落盘
    expect(stale.disk).not.toContain('staleSnapshot')
    expect(stale.disk).toContain('x1')
  })

  it('数组形态旧文件同样正常导入', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([])
    installStorage({})
    try {
      const api = captureApi()
      const res = api.importJson(
        JSON.stringify([{ siteId: 'x1', title: '站 1', href: 'https://example.com/x1', createdAt: 1 }]),
      )
      expect(res.ok).toBe(true)
      expect(res.imported).toBe(1)
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })
})

describe('importJson 脏字段归一：毒数据不落盘、不谎报', () => {
  it('非 string title/note/folderId、字符串 createdAt 归一为安全值后落盘', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([])
    const store = installStorage({})
    try {
      const api = captureApi()
      const res = api.importJson(
        importPayload([
          {
            siteId: 'x1',
            href: 'https://example.com/x1',
            title: { a: 1 },
            note: { b: 2 },
            folderId: { c: 3 },
            description: 42,
            icon: ['x'],
            createdAt: '昨天',
            unknownPoison: { d: 4 },
          } as unknown as Record<string, unknown>,
        ]),
      )
      expect(res.ok).toBe(true)
      expect(res.imported).toBe(1)
      const disk = JSON.parse(store[FAVORITES_KEY] as string) as Array<Record<string, unknown>>
      expect(disk).toHaveLength(1)
      // title 回退 href（string），渲染 {f.title} 不再崩；其余脏字段不进持久层
      expect(disk[0]?.title).toBe('https://example.com/x1')
      expect(disk[0]).not.toHaveProperty('note')
      expect(disk[0]).not.toHaveProperty('folderId')
      expect(disk[0]).not.toHaveProperty('description')
      expect(disk[0]).not.toHaveProperty('icon')
      expect(disk[0]).not.toHaveProperty('unknownPoison')
      expect(typeof disk[0]?.createdAt).toBe('number')
      expect(Number.isFinite(disk[0]?.createdAt as number)).toBe(true)
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })

  it('空 siteId 整条计入 skippedInvalid，不落盘、不报导入', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([])
    const store = installStorage({})
    try {
      const api = captureApi()
      const res = api.importJson(
        importPayload([
          { siteId: '  ', title: '无身份', href: 'https://example.com/blank', createdAt: 1 },
          { siteId: 'x1', title: '站 1', href: 'https://example.com/x1', createdAt: 1 },
        ]),
      )
      expect(res.ok).toBe(true)
      expect(res.imported).toBe(1)
      expect(res.skippedInvalid).toBe(1)
      const disk = JSON.parse(store[FAVORITES_KEY] as string) as Array<Record<string, unknown>>
      expect(disk.map((i) => i.siteId)).toEqual(['x1'])
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })
})
