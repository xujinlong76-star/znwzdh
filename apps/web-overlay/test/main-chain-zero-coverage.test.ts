/**
 * 用户主链零覆盖文件定向补测（2026-12-14 成熟度线 6）。
 *
 * 背景：apps/web lines 37.61%、零覆盖 616 个文件（main fb6ac4ab CI
 * coverage-summary 实测）。本文件挑首页/搜索/收藏/用户中心主链上
 * 此前零覆盖、且可真渲染/真逻辑验证的文件补测，不写源码文本守卫：
 *  - lib/navigation-tree：首页分类树定位/移动（纯逻辑）
 *  - lib/favicon-host：详情/favicon 代取域名解析（安全边界）
 *  - lib/buffer-utils：Base64 编码
 *  - components/ui/search-input：搜索框移动端输入属性
 *  - components/search/zero-result-actions：搜索零结果出口
 *  - components/favorites/favorite-sync-dot / favorites-sync-badge：收藏同步态
 *  - components/user-center/user-center-nav：用户中心导航激活态/未读徽标
 *
 * 真渲染用 react-dom/server renderToStaticMarkup（node 无 jsdom，
 * search-recent-search-chips.test.ts 同款先例）；next/link 替成直通 <a>，
 * next/navigation 与身份/未读 hook 用可控 mock，只测组件自己的结构与分流。
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { findItemLocation, moveItem, moveSubCategory } from '../src/lib/navigation-tree'
import { extractFaviconHostname } from '../src/lib/favicon-host'
import { stringToBase64, uint8ArrayToBase64 } from '../src/lib/buffer-utils'
import { SearchInput } from '../src/components/ui/search-input'
import { ZeroResultActions } from '../src/components/search/zero-result-actions'
import { FavoriteSyncDot, favoriteSyncRing } from '../src/components/favorites/favorite-sync-dot'
import { FavoritesSyncBadge } from '../src/components/favorites/favorites-sync-badge'
import { UserCenterNav } from '../src/components/user-center/user-center-nav'
import type { NavigationItem } from '../src/types/navigation'
import type { SyncEngineSnapshot } from '../src/lib/favorites-sync'

// mock 卫生：isolate:false 下同 worker 后续文件会看到留下的 mock，统一清掉
// （search-recent-search-chips.test.ts 同款）。
afterAll(() => {
  vi.resetModules()
})

const navState = vi.hoisted(() => ({ pathname: '/favorites', unread: 0 }))

vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      React.createElement('a', { href: typeof href === 'string' ? href : '#', ...props }, children),
  }
})
vi.mock('next/navigation', () => ({ usePathname: () => navState.pathname }))
vi.mock('@/hooks/useIdentityReady', () => ({
  useIdentityReady: () => ({ identity: 'user-1', ready: true }),
}))
vi.mock('@/hooks/useUnreadNotifications', () => ({
  useUnreadNotifications: () => navState.unread,
}))

describe('navigation-tree：首页分类树定位与移动', () => {
  const tree: NavigationItem[] = [
    {
      id: 'cat-a',
      title: 'A',
      items: [{ id: 'a1', title: 'A1', href: 'https://a.example.com' }],
      subCategories: [
        { id: 'sub-a1', title: 'SA1', items: [{ id: 's1', title: 'S1', href: 'https://s.example.com' }] },
      ],
    },
    { id: 'cat-b', title: 'B', items: [], subCategories: [{ id: 'sub-b1', title: 'SB1', items: [] }] },
  ]

  it('findItemLocation：一级/二级/不存在三路', () => {
    expect(findItemLocation(tree, 'a1')).toEqual({ categoryIndex: 0, itemIndex: 0 })
    expect(findItemLocation(tree, 's1')).toEqual({ categoryIndex: 0, subCategoryIndex: 0, itemIndex: 0 })
    expect(findItemLocation(tree, 'nope')).toBeNull()
  })

  it('moveItem：跨分类移动不可变，源树不被改', () => {
    const next = moveItem(tree, 'a1', { categoryId: 'cat-b' })
    expect(next).not.toBe(tree)
    expect(next[0].items).toEqual([])
    expect(next[1].items?.map((i) => i.id)).toEqual(['a1'])
    expect(tree[0].items?.map((i) => i.id)).toEqual(['a1'])
  })

  it('moveItem：移到子分类 / 源=目标 no-op / 目标不存在原样返回', () => {
    const toSub = moveItem(tree, 'a1', { categoryId: 'cat-b', subCategoryId: 'sub-b1' })
    expect(toSub[1].subCategories?.[0].items?.map((i) => i.id)).toEqual(['a1'])
    expect(moveItem(tree, 'a1', { categoryId: 'cat-a' })).toBe(tree)
    expect(moveItem(tree, 'a1', { categoryId: 'missing' })).toBe(tree)
    expect(moveItem(tree, 'a1', { categoryId: 'cat-b', subCategoryId: 'missing' })).toBe(tree)
    expect(moveItem(tree, 'missing', { categoryId: 'cat-b' })).toBe(tree)
  })

  it('moveSubCategory：换父级 / 同父级 no-op / 不存在原样返回', () => {
    const next = moveSubCategory(tree, 'sub-a1', 'cat-b')
    expect(next[0].subCategories).toEqual([])
    expect(next[1].subCategories?.map((s) => s.id)).toEqual(['sub-b1', 'sub-a1'])
    expect(moveSubCategory(tree, 'sub-a1', 'cat-a')).toBe(tree)
    expect(moveSubCategory(tree, 'missing', 'cat-b')).toBe(tree)
    expect(moveSubCategory(tree, 'sub-a1', 'missing')).toBe(tree)
  })
})

describe('favicon-host：代取域名解析不被参数注入', () => {
  it('完整 URL 取 hostname，裸域名直通，端口/尾点归一', () => {
    expect(extractFaviconHostname('https://example.com/path?q=1')).toBe('example.com')
    expect(extractFaviconHostname('sub.example.co.uk')).toBe('sub.example.co.uk')
    expect(extractFaviconHostname('example.com:8080')).toBe('example.com')
    expect(extractFaviconHostname('example.com.')).toBe('example.com')
    expect(extractFaviconHostname('  example.com  ')).toBe('example.com')
  })

  it('注入形/非法输入一律 null', () => {
    expect(extractFaviconHostname(null)).toBeNull()
    expect(extractFaviconHostname('')).toBeNull()
    expect(extractFaviconHostname('example.com/path')).toBeNull()
    expect(extractFaviconHostname('example.com?x=1')).toBeNull()
    expect(extractFaviconHostname('user@example.com')).toBeNull()
    expect(extractFaviconHostname('exa mple.com')).toBeNull()
    expect(extractFaviconHostname('localhost')).toBeNull()
    expect(extractFaviconHostname('-bad.com')).toBeNull()
    expect(extractFaviconHostname('https://')).toBeNull()
    expect(extractFaviconHostname(`${'a'.repeat(250)}.com`)).toBeNull()
  })
})

describe('buffer-utils：Base64 编码', () => {
  it('字节与 UTF-8 字符串编码正确', () => {
    expect(uint8ArrayToBase64(new Uint8Array([]))).toBe('')
    expect(uint8ArrayToBase64(new Uint8Array([104, 105]))).toBe('aGk=')
    expect(stringToBase64('58q8')).toBe(Buffer.from('58q8', 'utf8').toString('base64'))
    expect(stringToBase64('')).toBe('')
  })
})

describe('SearchInput：搜索框移动端输入属性真渲染', () => {
  it('默认 type=search 且关自动大写/纠错，placeholder 透传', () => {
    const html = renderToStaticMarkup(createElement(SearchInput, { placeholder: '搜站点' }))
    expect(html).toContain('type="search"')
    expect(html).toContain('inputMode="search"')
    expect(html).toContain('enterKeyHint="search"')
    expect(html).toContain('autoCapitalize="off"')
    expect(html).toContain('placeholder="搜站点"')
  })

  it('调用方显式 type 优先', () => {
    const html = renderToStaticMarkup(createElement(SearchInput, { type: 'text' }))
    expect(html).toContain('type="text"')
  })
})

describe('ZeroResultActions：搜索零结果两个真出口', () => {
  it('空查询不渲染；有词渲染 AI 与投稿出口，长词截断展示', () => {
    expect(renderToStaticMarkup(createElement(ZeroResultActions, { query: '  ' }))).toBe('')
    const html = renderToStaticMarkup(createElement(ZeroResultActions, { query: '不存在的站' }))
    expect(html).toContain('让 AI 帮我找「不存在的站」')
    expect(html).toContain('投稿收录这个站')
    expect(html).toContain('href="/submit')
    const long = renderToStaticMarkup(createElement(ZeroResultActions, { query: 'x'.repeat(30) }))
    expect(long).toContain(`${'x'.repeat(24)}…`)
  })
})

function snapshot(partial: Partial<SyncEngineSnapshot>): SyncEngineSnapshot {
  return {
    badgeState: 'synced',
    isOnline: true,
    pendingCount: 0,
    dirtyItemIds: new Set(),
    conflictItemIds: new Set(),
    conflicts: [],
    lastSyncedAtMs: null,
    nextRetryAtMs: null,
    ...partial,
  }
}

describe('FavoriteSyncDot：收藏卡片同步微点', () => {
  it('无状态不渲染；待同步蓝灰点；冲突可点按钮', () => {
    expect(
      renderToStaticMarkup(
        createElement(FavoriteSyncDot, { snapshot: snapshot({}), itemId: 'a' }),
      ),
    ).toBe('')
    const pending = renderToStaticMarkup(
      createElement(FavoriteSyncDot, {
        snapshot: snapshot({ dirtyItemIds: new Set(['a']) }),
        itemId: 'a',
      }),
    )
    expect(pending).toContain('已存本机，待同步')
    expect(pending).toContain('role="status"')
    const conflict = renderToStaticMarkup(
      createElement(FavoriteSyncDot, {
        snapshot: snapshot({ conflictItemIds: new Set(['a']) }),
        itemId: 'a',
        onLocateConflict: () => {},
      }),
    )
    expect(conflict).toContain('<button')
    expect(conflict).toContain('存在冲突，点击查看')
    // 冲突优先于待同步；无回调时降级为状态点不假装可点
    const both = renderToStaticMarkup(
      createElement(FavoriteSyncDot, {
        snapshot: snapshot({ dirtyItemIds: new Set(['a']), conflictItemIds: new Set(['a']) }),
        itemId: 'a',
      }),
    )
    expect(both).toContain('存在冲突，点击查看')
    expect(both).not.toContain('<button')
  })

  it('favoriteSyncRing：仅冲突加边框', () => {
    expect(favoriteSyncRing(snapshot({ conflictItemIds: new Set(['a']) }), 'a')).toContain('ring-amber')
    expect(favoriteSyncRing(snapshot({}), 'a')).toBe('')
  })
})

describe('FavoritesSyncBadge：收藏同步六态徽标', () => {
  it('稳态已同步为非按钮；冲突/本地态带回调时为按钮', () => {
    const synced = renderToStaticMarkup(
      createElement(FavoritesSyncBadge, { snapshot: snapshot({ badgeState: 'synced' }) }),
    )
    expect(synced).toContain('已同步')
    expect(synced).not.toContain('<button')
    const conflict = renderToStaticMarkup(
      createElement(FavoritesSyncBadge, {
        snapshot: snapshot({
          badgeState: 'conflict',
          conflicts: [{ conflictId: 'c1' } as SyncEngineSnapshot['conflicts'][number]],
        }),
        onOpenConflicts: () => {},
      }),
    )
    expect(conflict).toContain('1 项冲突待确认')
    expect(conflict).toContain('<button')
    const local = renderToStaticMarkup(
      createElement(FavoritesSyncBadge, {
        snapshot: snapshot({ badgeState: 'local_only' }),
        onLogin: () => {},
      }),
    )
    expect(local).toContain('仅本机保存')
    expect(local).toContain('<button')
  })

  it('同步中/待同步/失败文案与计数', () => {
    expect(
      renderToStaticMarkup(
        createElement(FavoritesSyncBadge, { snapshot: snapshot({ badgeState: 'syncing' }) }),
      ),
    ).toContain('同步中...')
    expect(
      renderToStaticMarkup(
        createElement(FavoritesSyncBadge, {
          snapshot: snapshot({ badgeState: 'local_saved', pendingCount: 3, isOnline: false }),
        }),
      ),
    ).toContain('本地已存 · 待同步 (3)')
    const error = renderToStaticMarkup(
      createElement(FavoritesSyncBadge, {
        snapshot: snapshot({
          badgeState: 'error',
          error: { kind: 'auth_expired', message: 'x', canAutoRetry: false },
        }),
        onRelogin: () => {},
      }),
    )
    expect(error).toContain('同步失败 · 重试')
    expect(error).toContain('<button')
  })
})

describe('UserCenterNav：用户中心导航激活态与未读徽标', () => {
  it('/favorites 时收藏域激活、子导航展开、无未读不显徽标', () => {
    navState.pathname = '/favorites'
    navState.unread = 0
    const html = renderToStaticMarkup(createElement(UserCenterNav))
    expect(html).toContain('aria-label="用户中心导航"')
    expect(html).toContain('href="/favorites"')
    expect(html).toContain('内容与收藏子导航')
    expect(html).toContain('收藏与文件夹')
    expect(html).toContain('aria-label="通知中心"')
    expect(html).not.toContain('条未读')
  })

  it('未读数进通知 aria-label 与徽标；/me 时概览激活且无子导航', () => {
    navState.pathname = '/me'
    navState.unread = 5
    const html = renderToStaticMarkup(createElement(UserCenterNav))
    expect(html).toContain('通知中心，5 条未读')
    expect(html).toContain('>5</span>')
    expect(html).not.toContain('子导航')
  })
})
