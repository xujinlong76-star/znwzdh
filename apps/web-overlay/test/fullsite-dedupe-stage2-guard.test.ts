/**
 * 阶段 2 全站重复功能复扫守卫（2026-12-31，叠分支于 fix/home-dual-search-closeout-1231）。
 *
 * 与 PR #1864（feat/dedupe-features-1229）业务源码零重叠，补齐 3 组全新已核实重复/死代码：
 *   1. S2-1（单57 D-02）：首页顶栏 navigation-toolbar.tsx 的 /me 入口在 < sm 隐藏，由 MobileNav 底栏「我的」唯一承担；
 *   2. S2-2：0 挂载的遗留组件 home-windows/ai-finder-dialog.tsx（555 行）与 navigation-content-lazy.tsx 死导出已删除；
 *   3. S2-3：/me 登录态移除与正下方 EntryGroups 100% 重复的 QuickActions 区块及死文件 quick-actions.tsx。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay') && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录')
  return hit
}
const root = overlayRoot()
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('阶段 2 · 全站重复入口与死代码清零（避让 PR #1864）', () => {
  it('S2-1：首页顶栏 navigation-toolbar.tsx 的 /me 入口在移动端（< sm）隐藏，避免与 MobileNav 底栏同屏双「我的」', () => {
    const toolbar = stripComments(read('src/components/navigation-toolbar.tsx'))
    const linkIdx = toolbar.indexOf('href="/me"')
    expect(linkIdx, 'navigation-toolbar.tsx 须保留桌面端 /me 入口').toBeGreaterThan(-1)
    const btnStart = toolbar.lastIndexOf('<Button', linkIdx)
    expect(btnStart, '须定位包裹 /me 的 Button').toBeGreaterThan(-1)
    const btnHead = toolbar.slice(btnStart, linkIdx)
    expect(btnHead, '包裹 /me 的顶栏按钮必须在移动端隐藏（hidden sm:inline-flex）').toMatch(/hidden\s+sm:inline-flex/)
  })

  it('S2-2：0 挂载的遗留组件 AiFinderDialog 与懒加载死导出已删除', () => {
    expect(
      existsSync(join(root, 'src/components/home-windows/ai-finder-dialog.tsx')),
      'ai-finder-dialog.tsx 应已删除',
    ).toBe(false)
    const lazy = stripComments(read('src/components/navigation-content-lazy.tsx'))
    expect(lazy, 'navigation-content-lazy.tsx 不得保留死导出 AiFinderDialog').not.toContain('AiFinderDialog')
    expect(lazy).not.toContain('ai-finder-dialog')
  })

  it('S2-3：/me 登录态移除与 EntryGroups 完全重复的 QuickActions 区块及死文件', () => {
    const meView = stripComments(read('src/app/me/me-view.tsx'))
    expect(meView, 'me-view.tsx 不得再渲染 <QuickActions').not.toContain('<QuickActions')
    expect(meView, 'me-view.tsx 不得再 import quick-actions').not.toContain('quick-actions')
    expect(
      existsSync(join(root, 'src/components/user-center/dashboard/quick-actions.tsx')),
      'quick-actions.tsx 应已删除',
    ).toBe(false)
    // 确认最佳入口 EntryGroups 仍完整包含这 4 个目的地
    const entries = stripComments(read('src/components/user-center/dashboard/entry-groups.tsx'))
    for (const href of ['/me/data', '/favorites', '/me/history', '/me/settings#profile']) {
      expect(entries, `EntryGroups 必须保留 ${href}`).toContain(`href: '${href}'`)
    }
  })
})
