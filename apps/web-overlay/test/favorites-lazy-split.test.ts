/**
 * 收藏引擎按需加载拆分（2026-12-03，设计 C：占位星标 + 按需加载）：
 *
 * 守卫分三层——
 *  (a) 源码级：两条静态链同断（favorite-button.tsx 与 workbench-bridge.ts
 *      均不得值 import useFavorites），引擎只活在 favorite-button-live.tsx 里，
 *      两处懒加载共用唯一的 favorites-engine-loader；
 *  (b) 单例级：loader 动态 import 的模块与静态 import 的是同一实例，
 *      pin 写与星标 toggle 共享同一份 sharedFavorites；
 *  (c) 一致性级：addFavoritesLocal 首调即 ensure——懒加载下首 pin 发生在
 *      store 从未初始化时也必须读到盘里既有收藏，绝不能覆盖；
 *      占位轻读 readFavoriteLight 与引擎 loadLocal 同口径（损坏/不可用阻塞态）。
 *
 * 假浏览器环境与 favorites-batch-fingerprint-dedup.test.ts 同款。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FAVORITES_STORAGE_KEY, describeCorruptFavorites } from '@/lib/favorites-storage'
import { loadFavoritesEngine } from '@/lib/favorites-engine-loader'
import {
  __getSharedFavoritesForTests,
  __resetFavoritesForTests,
  __setSharedFavoritesForTests,
  addFavoritesLocal,
  toggleFavoriteSite,
  type LocalFavorite,
} from '@/hooks/useFavorites'
import * as engineStatic from '@/hooks/useFavorites'
import { FavoriteButton, readFavoriteLight } from '@/components/favorite-button'

const HERE = dirname(fileURLToPath(import.meta.url))
const readSrc = (rel: string) => readFileSync(resolve(HERE, '..', 'src', rel), 'utf8')

/* ------------------------------------------------------------------ *
 * 假的浏览器环境（favorites-batch-fingerprint-dedup.test.ts 同款）
 * ------------------------------------------------------------------ */

const globals = globalThis as unknown as {
  window?: unknown
  localStorage?: unknown
}

let store: Record<string, string>
let dispatchedEvents: string[]

function installStorage(entries: Record<string, string> = {}): Record<string, string> {
  store = { ...entries }
  dispatchedEvents = []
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
    dispatchEvent: (e: { type: string }) => {
      dispatchedEvents.push(e.type)
      return true
    },
  }
  return store
}

function uninstallBrowser(): void {
  delete globals.window
  delete globals.localStorage
}

function fav(siteId: string, href: string, createdAt = 1000): LocalFavorite {
  return { siteId, title: '站点 ' + siteId, href, createdAt }
}

function seedStorage(items: LocalFavorite[]): void {
  const ls = (globalThis as unknown as { localStorage: { setItem(k: string, v: string): void } })
    .localStorage
  ls.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(items))
}

beforeEach(() => {
  installStorage()
  __resetFavoritesForTests()
})

afterEach(() => {
  __resetFavoritesForTests()
  uninstallBrowser()
})

/* ------------------------------------------------------------------ *
 * (a) 源码级：两条静态链同断，引擎只活在 live 文件里
 * ------------------------------------------------------------------ */

describe('静态链已断：占位与 bridge 都不值 import 引擎', () => {
  it('favorite-button.tsx（占位）不静态 import useFavorites，也不值 import live 文件', () => {
    const src = readSrc('components/favorite-button.tsx')
    expect(src).not.toMatch(/from ['"]@\/hooks\/useFavorites['"]/)
    // live 文件只允许 import type（类型擦除，不进包）与动态 import()（按需加载）；
    // 静态值 import 会把引擎链拉回同步包。
    const valueImportsLive = src
      .split('\n')
      .filter(
        (line) =>
          line.includes('favorite-button-live') &&
          !line.trim().startsWith('import type') &&
          !line.includes('import('),
      )
    expect(valueImportsLive).toEqual([])
    expect(src).toContain("import type { FavoriteButtonProps } from '@/components/favorite-button-live'")
    expect(src).not.toContain('ssr:false')
    expect(src).toContain("from '@/lib/favorites-engine-loader'")
    expect(src).toContain("from '@/lib/favorites-storage'")
  })

  it('workbench-bridge.ts（链 B）不静态 import useFavorites，只留类型 import', () => {
    const src = readSrc('lib/modular/workbench-bridge.ts')
    expect(src).not.toMatch(/import \{[^}]*addFavoritesLocal[^}]*\} from ['"]@\/hooks\/useFavorites['"]/)
    expect(src).not.toMatch(/import \{[^}]*toggleFavoriteSite[^}]*\} from ['"]@\/hooks\/useFavorites['"]/)
    expect(src).toContain("from '@/lib/favorites-engine-loader'")
    expect(src).toContain('pinSiteToWorkbench')
  })

  it('favorite-button-live.tsx 是唯一静态 import 引擎的星标文件', () => {
    const src = readSrc('components/favorite-button-live.tsx')
    expect(src).toContain("from '@/hooks/useFavorites'")
    expect(src).toContain('useIsFavorite')
  })

  it('navigation-content / site-item-shell / site-peek-dialog 的 pin 调用已 await', () => {
    expect(readSrc('components/navigation-content.tsx')).toContain('await pinSiteToWorkbench(')
    expect(readSrc('components/site-item-shell.tsx')).toContain('await pinSiteToWorkbench(')
    expect(readSrc('components/site-peek-dialog.tsx')).toContain('await pinSiteToWorkbench(')
  })

  it('home-batch-undo.ts（链 C）不静态 import 引擎：撤销闭包内按需加载', () => {
    // 链 C 是 W1 漏掉的第三条静态链：navigation-content → home-batch-undo →
    // snapshotAndRemoveLocal。不断它，引擎仍钉在 /vm 同步包里（首版构建 +2,334 B 即此故）。
    const src = readSrc('lib/home-batch-undo.ts')
    expect(src).not.toMatch(/from ['"]@\/hooks\/useFavorites['"]/)
    expect(src).toContain("from '@/lib/favorites-engine-loader'")
    expect(src).toContain('await loadFavoritesEngine()')
  })
})

/* ------------------------------------------------------------------ *
 * (b) 单例级：loader 与静态 import 是同一模块实例
 * ------------------------------------------------------------------ */

describe('单一加载入口：loader 拿到的引擎与静态 import 是同一单例', () => {
  it('两次 loadFavoritesEngine 返回同一 promise，解析出的模块与静态 import 全等', async () => {
    const p1 = loadFavoritesEngine()
    const p2 = loadFavoritesEngine()
    expect(p1).toBe(p2)
    const engine = await p1
    expect(engine).toBe(engineStatic)
  })

  it('经 loader 的 pin 写与星标 toggle 共享同一份 sharedFavorites', async () => {
    const engine = await loadFavoritesEngine()
    const added = engine.addFavoritesLocal([fav('s1', 'https://example.com/')])
    expect(added).not.toBeNull()
    expect(added!.added.map((i) => i.siteId)).toEqual(['s1'])
    // 同一站再经 toggle：应判定已收藏而取消，不是重复收下。
    const after = await engine.toggleFavoriteSite({
      siteId: 's1',
      title: '站点 s1',
      href: 'https://example.com/',
    })
    expect(after).toBe(false)
    expect(__getSharedFavoritesForTests()).toEqual([])
  })
})

/* ------------------------------------------------------------------ *
 * (c) 一致性级：首调初始化与占位轻读
 * ------------------------------------------------------------------ */

describe('addFavoritesLocal 首调即 ensure（懒加载首 pin 不覆盖）', () => {
  it('盘里已有收藏、模块态未初始化时首 pin：既有收藏保留，新站前插', () => {
    seedStorage([fav('old', 'https://old.example.com/')])
    // 注意：这里故意不用 __setSharedFavoritesForTests——懒加载下首 pin 的
    // 引擎就是这个状态（模块刚加载，store 从未初始化）。
    const res = addFavoritesLocal([fav('s1', 'https://example.com/')])
    expect(res).not.toBeNull()
    expect(res!.added.map((i) => i.siteId)).toEqual(['s1'])
    expect(__getSharedFavoritesForTests().map((i) => i.siteId)).toEqual(['s1', 'old'])
    expect(JSON.parse(store[FAVORITES_STORAGE_KEY]!).map((i: LocalFavorite) => i.siteId)).toEqual([
      's1',
      'old',
    ])
  })

  it('盘里已有收藏且已收过同站：首 pin 判已存在，不新增不覆盖', () => {
    seedStorage([fav('s1', 'https://example.com/')])
    const res = addFavoritesLocal([fav('s1', 'https://example.com/')])
    expect(res).not.toBeNull()
    expect(res!.added).toHaveLength(0)
    expect(res!.skippedSiteIds).toEqual(['s1'])
    expect(JSON.parse(store[FAVORITES_STORAGE_KEY]!)).toHaveLength(1)
  })

  it('盘里数据损坏：首 pin 一个字节不动，返回 null（守卫活在 ensure 后的模块态里）', () => {
    store[FAVORITES_STORAGE_KEY] = '[{ 这不是合法的 JSON'
    const res = addFavoritesLocal([fav('s1', 'https://example.com/')])
    expect(res).toBeNull()
    expect(store[FAVORITES_STORAGE_KEY]).toBe('[{ 这不是合法的 JSON')
    expect(__getSharedFavoritesForTests()).toEqual([])
  })
})

describe('占位轻读 readFavoriteLight 与引擎 loadLocal 同口径', () => {
  it('无 window（SSR）：空星、无阻塞，与 getServerSnapshot 一致', () => {
    uninstallBrowser()
    expect(readFavoriteLight('s1')).toEqual({ faved: false, blocked: null })
    installStorage()
  })

  it('已收藏返回 true，未收藏返回 false', () => {
    seedStorage([fav('s1', 'https://example.com/')])
    expect(readFavoriteLight('s1').faved).toBe(true)
    expect(readFavoriteLight('s2').faved).toBe(false)
    expect(readFavoriteLight('s2').blocked).toBeNull()
  })

  it('损坏 JSON：不伪装成空收藏，blocked 给出既有文案', () => {
    store[FAVORITES_STORAGE_KEY] = '[{ 这不是合法的 JSON'
    expect(readFavoriteLight('s1')).toEqual({ faved: false, blocked: describeCorruptFavorites() })
  })

  it('非数组结构同样算损坏', () => {
    store[FAVORITES_STORAGE_KEY] = '{"siteId":"s1"}'
    expect(readFavoriteLight('s1').blocked).toBe(describeCorruptFavorites())
  })

  it('存储不可读（getItem 抛错）：blocked 给出不可用文案，不抛错', () => {
    const throwing = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {},
      removeItem: () => {},
    }
    ;(globalThis as unknown as { localStorage: unknown }).localStorage = throwing
    ;(globalThis as unknown as { window: { localStorage: unknown } }).window = {
      localStorage: throwing,
    }
    const res = readFavoriteLight('s1')
    expect(res.faved).toBe(false)
    expect(res.blocked).toBe('浏览器不允许读写本地存储（隐私模式或权限被拒），本次收藏改动无法保存。')
  })
})

describe('引擎就绪广播：占位升级的触发信号', () => {
  it('首个引擎入口跑通即广播一次并写 window 标志', async () => {
    seedStorage([fav('s1', 'https://example.com/')])
    const after = await toggleFavoriteSite({
      siteId: 's1',
      title: '站点 s1',
      href: 'https://example.com/',
    })
    expect(after).toBe(false)
    expect(dispatchedEvents).toContain('navhub_favorites_engine_ready')
    expect(
      (globalThis as unknown as { window: { __navhubFavoritesEngineReady?: boolean } }).window
        .__navhubFavoritesEngineReady,
    ).toBe(true)
  })

  it('__resetFavoritesForTests 清掉就绪标志（测试隔离）', async () => {
    seedStorage([])
    await toggleFavoriteSite({ siteId: 's1', title: '站点 s1', href: 'https://example.com/' })
    expect(
      (globalThis as unknown as { window: { __navhubFavoritesEngineReady?: boolean } }).window
        .__navhubFavoritesEngineReady,
    ).toBe(true)
    __resetFavoritesForTests()
    expect(
      (globalThis as unknown as { window: { __navhubFavoritesEngineReady?: boolean } }).window
        .__navhubFavoritesEngineReady,
    ).toBeUndefined()
  })
})

describe('占位星标 SSR 渲染：空星按钮，aria 与旧实现一致', () => {
  it('服务端渲染出空星按钮（未收藏态），不依赖 window', () => {
    uninstallBrowser()
    const html = renderToString(
      createElement(FavoriteButton, {
        site: { siteId: 's1', title: '示例站', href: 'https://example.com/' },
      }),
    )
    expect(html).toContain('aria-label="收藏：示例站"')
    expect(html).toContain('title="收藏：示例站"')
    expect(html).toMatch(/<button[^>]*aria-label="收藏：示例站"/)
    installStorage()
  })

  it('卡片内星标（cardAction）渲染出同样的空星按钮', () => {
    uninstallBrowser()
    const html = renderToString(
      createElement(FavoriteButton, {
        site: { siteId: 's1', title: '示例站', href: 'https://example.com/' },
        tabIndex: -1,
        cardAction: true,
      }),
    )
    expect(html).toContain('aria-label="收藏：示例站"')
    expect(html).toContain('data-card-action')
    installStorage()
  })
})
