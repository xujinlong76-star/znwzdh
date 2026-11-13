import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * B 档（用户中心简化）静态守卫：/me/settings 与 /preferences 合并为一页双 Tab。
 * 这里刻意检查源码字符串而不是渲染：路由依赖 NextAuth 会话与中枢，
 * 渲染测试需要整套运行时；这些断言保证的是「合并没有被后续改动拆回去，
 * 旧 URL 没有悄悄 404，搜索深链没有指到不存在的锚点」。
 *
 * 另见 me-pages.test.ts（导航与概览契约）与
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

describe('设置与偏好合并页（B 档）', () => {
  it('合并视图是双 Tab：设置 Tab 与画像 Tab 都在同一页', () => {
    const view = read('src/components/user-center/settings-preferences-view.tsx')
    expect(view).toContain('设置与偏好')
    expect(view).toContain('全局设置')
    expect(view).toContain('个性化画像')
    expect(view).toContain('role="tablist"')
    expect(view).toContain('MeSettingsBody')
    expect(view).toContain('SettingsSearch')
    expect(view).toContain("get('tab')")
    expect(view).toContain("searchParams.set('tab'")
    expect(view).toContain('#shortcuts')
  })

  it('/me/settings 渲染合并页，默认全局设置 Tab', () => {
    const page = read('src/app/me/settings/page.tsx')
    expect(page).toContain('SettingsPreferencesViewLazy')
    expect(page).toContain('defaultTab="settings"')
    expect(page).toContain('ProfileBody')
    expect(page).toContain("title: '设置与偏好 · 用户中心'")
    expect(existsSync(join(ROOT, 'src/app/me/settings/settings-preferences-view-lazy.tsx'))).toBe(true)
  })

  it('/preferences 渲染合并页，默认个性化画像 Tab，画像代码仍在本文件', () => {
    const page = read('src/app/preferences/page.tsx')
    expect(page).toContain('export function ProfileBody')
    expect(page).toContain('SettingsPreferencesView')
    expect(page).toContain('defaultTab="profile"')
    expect(page).toContain('<UserCenterNav />')
    expect(page).toContain('href="/me/history"')
    expect(page).toContain('navhub_identity_merged')
  })

  it('旧的整页设置视图与懒加载包装已删除，不留两套入口', () => {
    expect(existsSync(join(ROOT, 'src/app/me/settings/me-settings-view-lazy.tsx'))).toBe(false)
    expect(existsSync(join(ROOT, 'src/components/user-center/dashboard/quick-actions.tsx'))).toBe(false)
    const body = read('src/components/user-center/me-settings-view.tsx')
    expect(body).toContain('export function MeSettingsBody')
    expect(body).not.toContain('MeSettingsView')
    expect(body).not.toContain('CenterPageHeader')
  })

  it('概览不再内嵌偏好控件与快捷操作，统计减到 4 项，入口组可折叠', () => {
    const overview = read('src/app/me/me-view.tsx')
    expect(overview).not.toContain('SettingsSummary')
    expect(overview).not.toContain('QuickActions')
    const stats = read('src/components/user-center/dashboard/stats-grid.tsx')
    expect(stats).not.toContain("key: 'folders'")
    expect(stats).not.toContain("key: 'pluginStars'")
    expect(stats).not.toContain("key: 'authoredPlugins'")
    expect(stats).toContain("key: 'favorites'")
    expect(stats).toContain("key: 'searches'")
    expect(stats).toContain("key: 'activePluginInstalls'")
    expect(stats).toContain("key: 'recentEvents'")
    const groups = read('src/components/user-center/dashboard/entry-groups.tsx')
    expect(groups).toContain('aria-expanded')
    expect(groups).toContain("{ 内容: true }")
  })

  it('设置搜索的每个深链锚点都真实存在（字段 id 由 idPrefix 拼接，锚点 id 直写）', () => {
    const search = read('src/components/user-center/settings-search.tsx')
    const panel = read('src/components/user-center/settings-panel.tsx')
    const profile = read('src/app/preferences/page.tsx')
    const body = read('src/components/user-center/me-settings-view.tsx')
    expect(body).toContain('idPrefix="me-settings"')
    const anchors = [...search.matchAll(/anchor: '([^']+)'/g)].map((m) => m[1])
    expect(anchors.length).toBeGreaterThanOrEqual(20)
    const literalPanelIds = ['me-settings-panel', 'me-settings-display', 'me-settings-toggles', 'me-settings-onboarding', 'shortcuts']
    for (const anchor of anchors) {
      if (anchor.startsWith('profile-')) {
        expect(profile, `画像锚点 ${anchor} 必须在 preferences/page.tsx 里`).toContain(`id="${anchor}"`)
      } else if (literalPanelIds.includes(anchor)) {
        expect(panel, `设置锚点 ${anchor} 必须在 settings-panel.tsx 里直写`).toContain(`id="${anchor}"`)
      } else {
        // 字段 id 是 `${idPrefix}-${fieldId}` 拼接：锚点去掉 me-settings- 前缀后
        // 的片段必须在 settings-panel.tsx 里出现（如 -default-search-engine）
        expect(anchor.startsWith('me-settings-')).toBe(true)
        const fragment = anchor.slice('me-settings'.length)
        expect(panel, `设置字段锚点 ${anchor} 对应的字段 id 必须在 settings-panel.tsx 里`).toContain(fragment)
      }
    }
    // 两 Tab 都有入口：搜索不是只覆盖一侧
    expect(search).toContain("tab: 'settings'")
    expect(search).toContain("tab: 'profile'")
  })
})
