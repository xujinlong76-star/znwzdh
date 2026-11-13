import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 「插件中心」页守卫。
 *
 * /me/plugins 同时挂载计数概览（useMeOverview）与实时交互工作台（fetchMePlugins + fetchMyPlugins）。
 * 计数或列表取数失败必须显式落 error（可重试），不能让 0 冒充事实。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

describe('/me/plugins 插件中心', () => {
  it('页面与视图存在，复用概览计数与插件工作台', () => {
    expect(existsSync(join(ROOT, 'src/app/me/plugins/page.tsx'))).toBe(true)
    const view = read('src/app/me/plugins/me-plugins-view.tsx')
    expect(view).toContain('useMeOverview')
    expect(view).toContain('fetchMePlugins')
    expect(view).toContain('fetchMyPlugins')
    expect(view).toContain('id="main-content"')
  })

  it('五个入口指向真实插件路由（发布入口修正为 /marketplace/publish）', () => {
    const view = read('src/app/me/plugins/me-plugins-view.tsx')
    for (const href of ['/marketplace/installed', '/marketplace/mine', '/marketplace', '/marketplace/publish', '/custom']) {
      expect(view.includes(`'${href}'`) || view.includes(`"${href}"`), `${href} 入口必须存在`).toBe(true)
    }
    expect(view).not.toContain("'/submit'")
  })

  it('提供交互式已安装/星标/发布管理操作并使用无障碍确认弹窗', () => {
    const view = read('src/app/me/plugins/me-plugins-view.tsx')
    expect(view).toContain('role="tablist"')
    expect(view).toContain('AlertDialog')
    expect(view).toContain('setActiveTheme')
    expect(view).toContain('matchSearchShortcut')
    expect(view).toContain('uninstallPlugin')
  })

  it('失败态显式可重试，且不把失败渲染成 0', () => {
    const view = read('src/app/me/plugins/me-plugins-view.tsx')
    expect(view).toContain('variant="error"')
    expect(view).toContain('onRetry')
    expect(view).toContain('插件数据暂时取不到')
    expect(view).not.toContain('counts?.activePluginInstalls ?? 0')
    expect(view).not.toContain('counts?.authoredPlugins ?? 0')
  })

  it('匿名态说明计数按 0 展示的原因', () => {
    const view = read('src/app/me/plugins/me-plugins-view.tsx')
    expect(view).toContain('当前是匿名身份')
    expect(view).toContain('登录后自动同步')
  })
})
