import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * C 档（用户中心激进简化）静态守卫：首屏只留 5 入口 + 成长迷你条 + 全中心搜索，
 * 其余全部收进 /me/all，成长面板独立成 /me/growth。旧 URL 永不 404，零数据删除。
 * 这里刻意检查源码字符串而不是渲染：路由依赖 NextAuth 会话与中枢，
 * 渲染测试需要整套运行时；这些断言保证的是「简化没有被后续改动悄悄加回去」。
 *
 * 另见 settings-preferences-merge.test.ts（B 档合并守卫）与
 * me-overview-settings-parity-guard.test.ts（localPrefs 初始化块与横幅）。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, '/')
    return s.includes('/web-overlay/') || s.endsWith('/web-overlay')
  }
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录')
  return hit
}
const ROOT = overlayRoot()
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

describe('用户中心 C 档：概览是启动台', () => {
  it('概览首屏只有 5 入口、成长迷你条与全中心搜索', () => {
    const overview = read('src/app/me/me-view.tsx')
    expect(overview).toContain('FiveEntryStrip')
    expect(overview).toContain('GrowthMiniStrip')
    expect(overview).toContain('CenterSearch')
    expect(overview).toContain('href="/me/all"')
    // 移出的四个区块与分组入口、成长面板一个都不许回概览（连注释里提组件名都不行，
    // 否则就是有人准备把它渲染回来）
    expect(overview).not.toContain('StatsGrid')
    expect(overview).not.toContain('PersonalizationCard')
    expect(overview).not.toContain('SyncHealthCard')
    expect(overview).not.toContain('RecentActivity')
    expect(overview).not.toContain('EntryGroups')
    expect(overview).not.toContain('GrowthPanel')
  })

  it('/me/all 存在，收走概览移出的四个区块与分组入口', () => {
    expect(existsSync(join(ROOT, 'src/app/me/all/page.tsx'))).toBe(true)
    const all = read('src/app/me/all/all-view.tsx')
    expect(all).toContain('StatsGrid')
    expect(all).toContain('PersonalizationCard')
    expect(all).toContain('SyncHealthCard')
    expect(all).toContain('RecentActivity')
    expect(all).toContain('EntryGroups')
    expect(all).toContain('defaultOpenAll')
    expect(all).toContain('id="main-content"')
  })

  it('/me/growth 存在，成长面板独立成页', () => {
    expect(existsSync(join(ROOT, 'src/app/me/growth/page.tsx'))).toBe(true)
    const page = read('src/app/me/growth/page.tsx')
    expect(page).toContain('GrowthPanel')
    expect(page).toContain('id="main-content"')
  })

  it('全中心搜索覆盖全部用户中心页面，并复用设置搜索的同义词索引', () => {
    const search = read('src/components/user-center/center-search.tsx')
    for (const href of [
      '/me',
      '/me/all',
      '/me/growth',
      '/favorites',
      '/me/watchlist',
      '/me/sites',
      '/me/history',
      '/import',
      '/me/account',
      '/me/vault',
      '/me/data',
      '/me/plugins',
      '/me/workspaces',
      '/custom',
      '/?diy=edit',
      '/me/notifications',
      '/me/settings',
      '/preferences',
    ]) {
      expect(search, `全中心搜索缺页面入口 ${href}`).toContain(`href: '${href}'`)
    }
    expect(search).toContain('SETTINGS_SEARCH_ENTRIES')
    expect(search).toContain('center-search')
  })

  it('子导航收进全部功能与我的成长', () => {
    const nav = read('src/components/user-center/user-center-nav.tsx')
    expect(nav).toContain("href: '/me/all'")
    expect(nav).toContain("href: '/me/growth'")
  })

  it('分组入口支持全部展开（/me/all 默认全开，概览的默认折叠不动）', () => {
    const groups = read('src/components/user-center/dashboard/entry-groups.tsx')
    expect(groups).toContain('defaultOpenAll')
    expect(groups).toContain('{ 内容: true }')
    expect(groups).toContain('aria-expanded')
  })
})
