/**
 * 用户中心路由匹配单元测试（userCenterNav）。
 *
 * 按 Vitest 严格类型编写，零 DOM 依赖。覆盖：
 * - normalizePathname：剥离 query/hash、去除尾部斜杠、根路径与空串兜底；
 * - isPrimaryNavActive：概览 exact 精确匹配、其余前缀匹配、相似前缀防误匹配；
 * - resolveActiveNavKey：15 行 it.each 全量路由表，未知 /me 子路由返回 null。
 */
import { describe, expect, it } from 'vitest'
import {
  USER_CENTER_NAV_ITEMS,
  isPrimaryNavActive,
  normalizePathname,
  resolveActiveNavKey,
  type PrimaryNavItem,
} from '@/config/userCenterNav'

function navItem(key: PrimaryNavItem['key']): PrimaryNavItem {
  const item = USER_CENTER_NAV_ITEMS.find((entry) => entry.key === key)
  if (!item) throw new Error(`missing nav item: ${key}`)
  return item
}

describe('normalizePathname', () => {
  it.each([
    ['/me/settings#ai', '/me/settings'],
    ['/me/plugins?tab=installed#top', '/me/plugins'],
    ['/favorites?group=dev&sort=recent', '/favorites'],
  ])('剥离 query 与 hash：%s → %s', (raw, expected) => {
    expect(normalizePathname(raw)).toBe(expected)
  })

  it.each([
    ['/me/', '/me'],
    ['/me/plugins///', '/me/plugins'],
    ['/favorites/?page=2', '/favorites'],
  ])('去除非根路径的一个或多个尾部斜杠：%s → %s', (raw, expected) => {
    expect(normalizePathname(raw)).toBe(expected)
  })

  it.each([
    ['/', '/'],
    ['', '/'],
    ['?from=home', '/'],
  ])('保留根路径与空字符串兜底：%s → %s', (raw, expected) => {
    expect(normalizePathname(raw)).toBe(expected)
  })
})

describe('isPrimaryNavActive', () => {
  it('概览（exact: true）仅精确匹配 /me', () => {
    const overview = navItem('overview')
    expect(isPrimaryNavActive(overview, '/me')).toBe(true)
    expect(isPrimaryNavActive(overview, '/me/')).toBe(true)
    expect(isPrimaryNavActive(overview, '/me?from=nav')).toBe(true)
    expect(isPrimaryNavActive(overview, '/me/plugins')).toBe(false)
    expect(isPrimaryNavActive(overview, '/me/plugins')).toBe(false)
    expect(isPrimaryNavActive(overview, '/me/account')).toBe(false)
  })

  it('非 exact 路由同时匹配自身与嵌套子路径', () => {
    expect(isPrimaryNavActive(navItem('plugins'), '/me/plugins')).toBe(true)
    expect(isPrimaryNavActive(navItem('plugins'), '/me/plugins/installed')).toBe(true)
    expect(isPrimaryNavActive(navItem('favorites'), '/favorites')).toBe(true)
    expect(isPrimaryNavActive(navItem('favorites'), '/favorites/group/12?view=grid')).toBe(true)
    // 2026-12-11 双设置面合并：preferences 域落在 /me/settings，锚点与嵌套子路径都算激活
    expect(isPrimaryNavActive(navItem('preferences'), '/me/settings#profile')).toBe(true)
    expect(isPrimaryNavActive(navItem('preferences'), '/me/settings/advanced#model')).toBe(true)
  })

  it('防止相似前缀误匹配', () => {
    expect(isPrimaryNavActive(navItem('favorites'), '/favorites-archive')).toBe(false)
    expect(isPrimaryNavActive(navItem('plugins'), '/me/plugins2')).toBe(false)
  })
})

describe('resolveActiveNavKey', () => {
  it.each([
    ['/me', 'overview'],
    ['/me/', 'overview'],
    ['/me/plugins', 'plugins'],
    ['/me/plugins/installed?s=4', 'plugins'],
    ['/favorites', 'favorites'],
    ['/favorites/uncategorized', 'favorites'],
    ['/me/plugins', 'plugins'],
    ['/me/plugins/market', 'plugins'],
    ['/me/settings', 'preferences'],
    ['/me/settings#ai', 'preferences'],
    ['/me/account', 'account'],
    ['/me/account/security', 'account'],
    ['/', null],
    ['/about', null],
    ['/me/unknown-subpage', null],
  ])('%s → %s', (raw, expected) => {
    expect(resolveActiveNavKey(raw)).toBe(expected)
  })
})
