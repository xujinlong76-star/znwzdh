import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { findActiveDomain, isSubNavActive, type UserCenterNavDomain } from '../src/lib/user-center-nav-match'

/**
 * 走查 A7：/me 子页的子导航分组。
 *
 * 下表与 src/components/user-center/user-center-nav.tsx 里的 DOMAINS 同构
 * （href 字面量由 me-pages.test.ts 在组件源码里钉住，此处只测分组逻辑）：
 * 概览域的子项含 '/me'，但 '/me' 是所有 /me/* 的前缀——匹配时必须精确命中，
 * 否则 /me/account、/me/history、/me/notifications 都会被错划进概览组。
 */
const DOMAINS: readonly UserCenterNavDomain[] = [
  {
    href: '/me',
    label: '概览',
    subItems: [
      { href: '/me', label: '概览' },
      { href: '/me/all', label: '全部功能' },
      { href: '/me/growth', label: '我的成长' },
    ],
  },
  {
    href: '/favorites',
    label: '内容与收藏',
    subItems: [
      { href: '/favorites', label: '收藏与文件夹' },
      { href: '/me/watchlist', label: '追剧清单' },
      { href: '/me/sites', label: '我的站点' },
      { href: '/me/history', label: '搜索历史' },
    ],
  },
  {
    href: '/me/plugins',
    label: '扩展与工作台',
    subItems: [
      { href: '/me/plugins', label: '插件中心' },
      { href: '/me/workspaces', label: '工作空间' },
    ],
  },
  {
    href: '/preferences',
    label: '个性化画像',
    subItems: [
      { href: '/preferences', label: '个性化画像' },
      { href: '/me/settings', label: '全局设置' },
    ],
  },
  {
    href: '/me/account',
    label: '安全与数据',
    subItems: [
      { href: '/me/account', label: '账号资料' },
      { href: '/me/vault', label: '云端金库' },
      { href: '/me/data', label: '数据与导出' },
    ],
  },
]

describe('isSubNavActive：/me 子项只精确命中', () => {
  it.each([
    ['/me', '/me', true],
    ['/me', '/me/account', false],
    ['/me', '/me/history', false],
    ['/me', '/me/notifications', false],
    ['/me', '/me/all', false],
    ['/favorites', '/favorites/stale', true],
    ['/me/history', '/me/history', true],
    ['/me/history', '/me/history/old', true],
  ])('%s 在 %s 上 %s', (subHref, pathname, expected) => {
    expect(isSubNavActive(subHref, pathname)).toBe(expected)
  })
})

describe('findActiveDomain：子页按当前分组显示', () => {
  it.each([
    ['/me', '概览'],
    ['/me/all', '概览'],
    ['/me/growth', '概览'],
    ['/me/account', '安全与数据'],
    ['/me/vault', '安全与数据'],
    ['/me/data', '安全与数据'],
    ['/me/history', '内容与收藏'],
    ['/favorites', '内容与收藏'],
    ['/favorites/stale', '内容与收藏'],
    ['/me/watchlist', '内容与收藏'],
    ['/me/sites', '内容与收藏'],
    ['/me/plugins', '扩展与工作台'],
    ['/me/workspaces', '扩展与工作台'],
    ['/preferences', '个性化画像'],
    ['/me/settings', '个性化画像'],
    ['/me/notifications', undefined],
    ['/search', undefined],
  ])('%s 属于 %s', (pathname, expected) => {
    expect(findActiveDomain(DOMAINS, pathname)?.label).toBe(expected)
  })
})

describe('组件接线：子导航确实用这套匹配', () => {
  it('user-center-nav.tsx 调用纯函数而非内联前缀匹配', () => {
    const src = readFileSync(new URL('../src/components/user-center/user-center-nav.tsx', import.meta.url), 'utf8')
    expect(src).toContain('findActiveDomain(DOMAINS, pathname)')
    expect(src).toContain('isSubNavActive(sub.href, pathname)')
    // A7 回归点：组件里不得再有对子项做无差别的「精确或前缀」内联匹配。
    expect(src).not.toContain('pathname === sub.href || pathname.startsWith(sub.href')
  })
})
