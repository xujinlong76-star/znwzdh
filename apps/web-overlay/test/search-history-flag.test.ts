/**
 * 搜索历史本机开关的客户端接线（P1-⑧ 根子修复）。
 *
 * 锁三层：
 *  1. searchSites 把本机开关随请求带上（默认读 localStorage，显式传值优先）；
 *  2. searchApiPath 只在明确传值时带上开关（SSR 路径不改既有 URL）；
 *  3. 开关写进本机设置时同步一枚 SSR cookie，供 /search 页服务端直出读取；
 *     页面确实读 cookie 并传给 loadSearchPage（源码守卫）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { searchSites } from '../src/lib/navhub-api'
import { searchApiPath } from '../src/lib/search-page'
import {
  SEARCH_HISTORY_COOKIE,
  USER_SETTINGS_STORAGE_KEY,
  normalizeUserSettings,
  syncSearchHistoryCookie,
  writeLocalUserSettings,
} from '../src/lib/user-settings'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位并读取 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

const realFetch = globalThis.fetch
let requestedUrls: string[]

function stubFetch() {
  requestedUrls = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrls.push(String(input))
    return new Response(
      JSON.stringify({ hits: [], channelsUsed: [], semanticAvailable: false, tookMs: 0 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as unknown as typeof fetch
}

function stubLocalStorage(settings: Record<string, unknown>) {
  const store = new Map<string, string>()
  store.set(USER_SETTINGS_STORAGE_KEY, JSON.stringify(normalizeUserSettings(settings)))
  const localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  }
  vi.stubGlobal('window', {
    localStorage,
    dispatchEvent: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  return store
}

/** 按浏览器语义累积的 cookie 替身：同名赋值覆盖，不同名并存 */
function stubDocumentCookie() {
  const jar = new Map<string, string>()
  const doc = {
    get cookie() {
      return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
    },
    set cookie(raw: string) {
      const [pair] = raw.split(';')
      const eq = pair.indexOf('=')
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
    },
  }
  vi.stubGlobal('document', doc)
  return jar
}

function flagOf(url: string): string | null {
  return new URL(url, 'http://x').searchParams.get('searchHistoryEnabled')
}

beforeEach(() => {
  stubFetch()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  globalThis.fetch = realFetch
})

describe('searchSites 随请求带上本机搜索历史开关', () => {
  it('本机开关关：请求带 searchHistoryEnabled=0', async () => {
    stubLocalStorage({ searchHistoryEnabled: false })
    stubDocumentCookie()
    await searchSites({ q: '关开关测试' })
    expect(requestedUrls).toHaveLength(1)
    expect(flagOf(requestedUrls[0])).toBe('0')
  })

  it('本机开关开：请求带 searchHistoryEnabled=1', async () => {
    stubLocalStorage({ searchHistoryEnabled: true })
    stubDocumentCookie()
    await searchSites({ q: '开开关测试' })
    expect(requestedUrls).toHaveLength(1)
    expect(flagOf(requestedUrls[0])).toBe('1')
  })

  it('没存过设置：默认开，请求带 1（默认值不变）', async () => {
    stubLocalStorage({})
    stubDocumentCookie()
    await searchSites({ q: '默认测试' })
    expect(requestedUrls).toHaveLength(1)
    expect(flagOf(requestedUrls[0])).toBe('1')
  })

  it('显式传值优先于本机设置', async () => {
    stubLocalStorage({ searchHistoryEnabled: false })
    stubDocumentCookie()
    await searchSites({ q: '显式开', recordSearchHistory: true })
    expect(flagOf(requestedUrls[0])).toBe('1')
    await searchSites({ q: '显式关', recordSearchHistory: false })
    expect(flagOf(requestedUrls[1])).toBe('0')
  })
})

describe('searchApiPath 只在明确传值时带开关', () => {
  it('传 false → 0，传 true → 1，不传 → 不带参数', () => {
    const off = new URLSearchParams(searchApiPath('react', 1, null, { searchHistoryEnabled: false }).split('?')[1])
    expect(off.get('searchHistoryEnabled')).toBe('0')
    const on = new URLSearchParams(searchApiPath('react', 1, null, { searchHistoryEnabled: true }).split('?')[1])
    expect(on.get('searchHistoryEnabled')).toBe('1')
    const absent = new URLSearchParams(searchApiPath('react', 1).split('?')[1])
    expect(absent.has('searchHistoryEnabled')).toBe(false)
  })
})

describe('SSR 同步 cookie', () => {
  it('syncSearchHistoryCookie 写 0/1，重复写同一值不再落盘', () => {
    const jar = stubDocumentCookie()
    syncSearchHistoryCookie(false)
    expect(jar.get(SEARCH_HISTORY_COOKIE)).toBe('0')
    syncSearchHistoryCookie(true)
    expect(jar.get(SEARCH_HISTORY_COOKIE)).toBe('1')
    expect(jar.size).toBe(1)
  })

  it('写本机设置时同步 cookie；测试替身 store 不写 cookie', () => {
    const jar = stubDocumentCookie()
    const store = new Map<string, string>()
    const fakeStore = {
      get length() {
        return store.size
      },
      key: (index: number) => [...store.keys()][index] ?? null,
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
    }
    writeLocalUserSettings({ searchHistoryEnabled: false }, fakeStore)
    expect(jar.has(SEARCH_HISTORY_COOKIE)).toBe(false)
    stubLocalStorage({})
    writeLocalUserSettings({ searchHistoryEnabled: false })
    expect(jar.get(SEARCH_HISTORY_COOKIE)).toBe('0')
  })
})

describe('/search 页读 cookie 并传给取数层（源码守卫）', () => {
  it('页面读 navhub_search_history cookie 并传 searchHistoryEnabled', () => {
    const page = overlaySource('src/app/search/page.tsx')
    expect(page).toContain('navhub_search_history')
    expect(page).toContain('searchHistoryEnabled')
    const serverSearch = overlaySource('src/lib/server/search.ts')
    expect(serverSearch).toContain('searchHistoryEnabled: opts.searchHistoryEnabled')
  })
})
