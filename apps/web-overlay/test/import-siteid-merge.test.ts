import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import {
  useFavorites,
  __resetFavoritesForTests,
  __setSharedFavoritesForTests,
  __getSharedFavoritesForTests,
  type FavoritesApi,
  type LocalFavorite,
} from '../src/hooks/useFavorites'

/**
 * importJson 两档合并：指纹命中整对象更新，仅 siteId 命中时只合并用户字段。
 *
 * 背景：站点改链后，旧备份里的条目 siteId 与已存条目相同、href 却不同
 * （remove.bg 2026-12-01 下线并入 Canva 是首例：旧备份 href 仍是
 * remove.bg，已存好链是 Canva 深链）。旧语义对「仅 siteId 命中」也走
 * 整对象展开覆盖，会把好链写回死链，并把导入缺失的 note/tags/快捷链接
 * 以 undefined 清掉。本文件钉死新语义；指纹命中分支保持原样。
 *
 * 脚手架复用 import-persist-failure.test.ts 的模式（node 环境、无 jsdom，
 * renderToString 拿 hook 本体；importJson 只依赖模块级共享状态与 localStorage）。
 */

const CANVA_ID = 'nav-03b44480b539'
const CANVA_HREF = 'https://www.canva.com/features/background-remover/'
const CANVA_TITLE = 'Remove.bg（已并入 Canva）'
const CANVA_ICON = 'https://www.canva.com/favicon.ico'
const CANVA_DESC = 'Canva Pro 抠图，需登录，可免费试用'

const globals = globalThis as unknown as { window?: unknown; localStorage?: unknown }

function installStorage() {
  const store: Record<string, string> = {}
  const localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => {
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

function importPayload(items: Array<Record<string, unknown>>): string {
  return JSON.stringify({ version: 1, items })
}

function canvaFavorite(overrides: Partial<LocalFavorite> = {}): LocalFavorite {
  return {
    siteId: CANVA_ID,
    title: CANVA_TITLE,
    href: CANVA_HREF,
    icon: CANVA_ICON,
    description: CANVA_DESC,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  }
}

function staleRemoveBgItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    siteId: CANVA_ID,
    title: 'Remove.bg',
    href: 'https://www.remove.bg/',
    icon: 'https://www.remove.bg/favicon.ico',
    description: '在线抠图',
    createdAt: 500,
    ...overrides,
  }
}

describe('importJson：仅 siteId 命中时不碰展示字段，只合并用户字段', () => {
  it('旧备份不覆盖已存好链：href/标题/图标/描述不动，计 alreadyExisted，不刷 updatedAt', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([canvaFavorite()])
    installStorage()
    try {
      const api = captureApi()
      const res = api.importJson(importPayload([staleRemoveBgItem()]))
      expect(res.ok).toBe(true)
      expect(res.imported).toBe(0)
      expect(res.updated).toBe(0)
      expect(res.alreadyExisted).toBe(1)
      const stored = __getSharedFavoritesForTests()
      expect(stored).toHaveLength(1)
      expect(stored[0]?.siteId).toBe(CANVA_ID)
      expect(stored[0]?.href).toBe(CANVA_HREF)
      expect(stored[0]?.title).toBe(CANVA_TITLE)
      expect(stored[0]?.icon).toBe(CANVA_ICON)
      expect(stored[0]?.description).toBe(CANVA_DESC)
      expect(stored[0]?.createdAt).toBe(1000)
      expect(stored[0]?.updatedAt).toBe(1000)
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })

  it('导入带用户字段时只合并用户字段：note/tags/folderId 更新，展示字段不动', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([canvaFavorite()])
    installStorage()
    try {
      const api = captureApi()
      const res = api.importJson(
        importPayload([staleRemoveBgItem({ note: '抠图备用', tags: ['设计'], folderId: 'f1' })]),
      )
      expect(res.ok).toBe(true)
      expect(res.updated).toBe(1)
      expect(res.alreadyExisted).toBe(0)
      const stored = __getSharedFavoritesForTests()
      expect(stored[0]?.href).toBe(CANVA_HREF)
      expect(stored[0]?.title).toBe(CANVA_TITLE)
      expect(stored[0]?.note).toBe('抠图备用')
      expect(stored[0]?.tags).toEqual(['设计'])
      expect(stored[0]?.folderId).toBe('f1')
      expect(stored[0]?.updatedAt).toBeGreaterThan(1000)
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })

  it('导入缺失的用户字段不清已存值：note 缺失、folderId 为 null、tags 缺失时原值保留', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([
      canvaFavorite({ note: '别动我', tags: ['旧标签'], folderId: 'old-folder' }),
    ])
    installStorage()
    try {
      const api = captureApi()
      // 通用导入路径在无文件夹时显式传 folderId: null；note/tags 直接缺失。
      const res = api.importJson(importPayload([staleRemoveBgItem({ folderId: null })]))
      expect(res.ok).toBe(true)
      expect(res.updated).toBe(0)
      expect(res.alreadyExisted).toBe(1)
      const stored = __getSharedFavoritesForTests()
      expect(stored[0]?.note).toBe('别动我')
      expect(stored[0]?.tags).toEqual(['旧标签'])
      expect(stored[0]?.folderId).toBe('old-folder')
      expect(stored[0]?.href).toBe(CANVA_HREF)
      expect(stored[0]?.updatedAt).toBe(1000)
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })

  it('快捷链接成对接管：导入带模板时替换一对，无模板时保留已存一对', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([
      canvaFavorite({ quickPrefix: 'gh', templateUrl: 'https://github.com/search?q={q}' }),
    ])
    installStorage()
    try {
      const api = captureApi()
      const withTemplate = api.importJson(
        importPayload([
          staleRemoveBgItem({ quickPrefix: 'ex', templateUrl: 'https://example.com/s?q={q}' }),
        ]),
      )
      expect(withTemplate.updated).toBe(1)
      let stored = __getSharedFavoritesForTests()
      expect(stored[0]?.templateUrl).toBe('https://example.com/s?q={q}')
      expect(stored[0]?.quickPrefix).toBe('ex')
      expect(stored[0]?.href).toBe(CANVA_HREF)

      const withoutTemplate = api.importJson(importPayload([staleRemoveBgItem()]))
      expect(withoutTemplate.alreadyExisted).toBe(1)
      stored = __getSharedFavoritesForTests()
      expect(stored[0]?.templateUrl).toBe('https://example.com/s?q={q}')
      expect(stored[0]?.quickPrefix).toBe('ex')
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })

  it('重导入同一仅 siteId 文件：第二次为 alreadyExisted，updatedAt 不再变', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([canvaFavorite()])
    installStorage()
    try {
      const api = captureApi()
      const payload = importPayload([staleRemoveBgItem({ note: '抠图备用' })])
      const first = api.importJson(payload)
      expect(first.updated).toBe(1)
      const updatedAtAfterFirst = __getSharedFavoritesForTests()[0]?.updatedAt
      expect(updatedAtAfterFirst).toBeGreaterThan(1000)
      const second = api.importJson(payload)
      expect(second.ok).toBe(true)
      expect(second.updated).toBe(0)
      expect(second.alreadyExisted).toBe(1)
      expect(__getSharedFavoritesForTests()[0]?.updatedAt).toBe(updatedAtAfterFirst)
      expect(__getSharedFavoritesForTests()[0]?.href).toBe(CANVA_HREF)
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })

  it('指纹命中回归：同 URL 改标题仍整对象更新（该分支语义不动）', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([
      { siteId: 'x1', title: '旧标题', href: 'https://example.com/x1', createdAt: 1000, updatedAt: 1000 },
    ])
    installStorage()
    try {
      const api = captureApi()
      const res = api.importJson(
        importPayload([{ siteId: 'x1', title: '新标题', href: 'https://example.com/x1', createdAt: 1000 }]),
      )
      expect(res.ok).toBe(true)
      expect(res.updated).toBe(1)
      const stored = __getSharedFavoritesForTests()
      expect(stored[0]?.title).toBe('新标题')
      expect(stored[0]?.href).toBe('https://example.com/x1')
      expect(stored[0]?.updatedAt).toBeGreaterThan(1000)
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })

  it('无已存条目时：旧 href 条目正常新增，importJson 不改写 href', () => {
    __resetFavoritesForTests()
    __setSharedFavoritesForTests([])
    installStorage()
    try {
      const api = captureApi()
      const res = api.importJson(importPayload([staleRemoveBgItem()]))
      expect(res.ok).toBe(true)
      expect(res.imported).toBe(1)
      const stored = __getSharedFavoritesForTests()
      expect(stored).toHaveLength(1)
      expect(stored[0]?.siteId).toBe(CANVA_ID)
      // href 保持文件原值：改链是渲染层回填（favorites-live-resolve）的事，
      // importJson 不在存储层拼新链。
      expect(stored[0]?.href).toBe('https://www.remove.bg/')
    } finally {
      delete globals.window
      delete globals.localStorage
      __resetFavoritesForTests()
    }
  })
})
