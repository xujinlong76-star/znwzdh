import { describe, expect, it } from 'vitest'
import {
  planSearchPackReconcile,
  planThemeReconcile,
  reconcilePluginRuntimes,
  type ReconcileDeps,
} from '@/lib/plugins/plugin-runtime-reconcile'

/**
 * M2 守卫（2026-12-11 全站深扫）：插件运行时注册表只存 localStorage，
 * 换设备/清站点数据后服务端显示已安装但 !前缀 与主题不生效。
 * 对账必须：已装启用搜索包补注册、已停用/已卸载的注销、
 * 账号级主题 slug 在新设备自动应用、主题被卸载后清除。
 */

const item = (slug: string, kind: string, disabled = false) => ({ slug, kind, disabled })

describe('planSearchPackReconcile', () => {
  it('已装启用但本机未注册的搜索包进 register', () => {
    const plan = planSearchPackReconcile([item('pack-a', 'search-pack')], [])
    expect(plan.register).toEqual(['pack-a'])
    expect(plan.unregister).toEqual([])
  })

  it('本机有注册但服务端已卸载/已停用的进 unregister', () => {
    const plan = planSearchPackReconcile(
      [item('pack-a', 'search-pack', true)],
      [
        { pluginSlug: 'pack-a' },
        { pluginSlug: 'pack-gone' },
        { pluginSlug: undefined },
      ],
    )
    expect(plan.register).toEqual([])
    expect(plan.unregister.sort()).toEqual(['pack-a', 'pack-gone'])
  })

  it('L5：已下架（available=false）的搜索包注销、不补注册', () => {
    const plan = planSearchPackReconcile(
      [{ slug: 'pack-a', kind: 'search-pack', available: false }],
      [{ pluginSlug: 'pack-a' }],
    )
    expect(plan.register).toEqual([])
    expect(plan.unregister).toEqual(['pack-a'])
  })

  it('已注册且仍启用的不动', () => {
    const plan = planSearchPackReconcile(
      [item('pack-a', 'search-pack')],
      [{ pluginSlug: 'pack-a' }],
    )
    expect(plan.register).toEqual(['pack-a']) // 仍刷新注册以对齐清单版本
    expect(plan.unregister).toEqual([])
  })
})

describe('planThemeReconcile', () => {
  it('账号 slug 已装启用且本机未应用 → apply', () => {
    expect(planThemeReconcile('theme-a', [item('theme-a', 'theme')], null)).toEqual({
      action: 'apply',
      slug: 'theme-a',
    })
  })

  it('账号 slug 已被卸载 → clear', () => {
    expect(planThemeReconcile('theme-a', [], 'theme-a')).toEqual({ action: 'clear' })
  })

  it('账号 slug 已停用 → clear', () => {
    expect(planThemeReconcile('theme-a', [item('theme-a', 'theme', true)], null)).toEqual({
      action: 'clear',
    })
  })

  it('无账号 slug 且本机无主题 → none', () => {
    expect(planThemeReconcile(null, [item('theme-a', 'theme')], null)).toEqual({ action: 'none' })
  })

  it('无账号 slug 但本机有主题（旧数据）→ adopt 本机 slug 上账号', () => {
    expect(planThemeReconcile(null, [item('theme-a', 'theme')], 'theme-a')).toEqual({
      action: 'adopt',
      slug: 'theme-a',
    })
  })
})

describe('reconcilePluginRuntimes', () => {
  function fakeDeps(overrides: Partial<ReconcileDeps> = {}): { deps: ReconcileDeps; calls: string[] } {
    const calls: string[] = []
    const deps: ReconcileDeps = {
      fetchInstalled: async () => [
        item('pack-a', 'search-pack'),
        item('theme-a', 'theme'),
      ],
      fetchEngines: async (slug) => {
        calls.push(`engines:${slug}`)
        return [{ prefix: '!x', searchUrl: 'https://x.example/?q={q}' }]
      },
      fetchThemePayload: async (slug) => {
        calls.push(`theme:${slug}`)
        return { name: '主题A', tokens: { '--primary': '1 2% 3%' } }
      },
      getLocalEngines: () => [],
      registerEngines: (slug) => calls.push(`register:${slug}`),
      unregisterEngines: (slug) => calls.push(`unregister:${slug}`),
      getAccountThemeSlug: () => 'theme-a',
      getLocalThemeSlug: () => null,
      applyTheme: (slug) => calls.push(`apply:${slug}`),
      clearTheme: () => calls.push('clear-theme'),
      saveAccountThemeSlug: async (slug) => {
        calls.push(`save-slug:${slug}`)
      },
      ...overrides,
    }
    return { deps, calls }
  }

  it('新设备：补注册搜索包并应用账号主题', async () => {
    const { deps, calls } = fakeDeps()
    const result = await reconcilePluginRuntimes(deps)
    expect(calls).toContain('register:pack-a')
    expect(calls).toContain('apply:theme-a')
    expect(result.registered).toEqual(['pack-a'])
    expect(result.themeAction).toBe('apply')
  })

  it('清单拉取失败的搜索包不注销既有注册（不误杀）', async () => {
    const { deps, calls } = fakeDeps({
      fetchEngines: async () => null,
      getLocalEngines: () => [{ pluginSlug: 'pack-a' }],
    })
    await reconcilePluginRuntimes(deps)
    expect(calls).not.toContain('unregister:pack-a')
  })

  it('已安装清单拉取失败时整体放弃（不清空本机）', async () => {
    const { deps, calls } = fakeDeps({
      fetchInstalled: async () => null,
      getLocalEngines: () => [{ pluginSlug: 'pack-a' }],
    })
    const result = await reconcilePluginRuntimes(deps)
    expect(result.skipped).toBe(true)
    expect(calls).toEqual([])
  })
})
