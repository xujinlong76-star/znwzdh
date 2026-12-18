/**
 * SEO 内链守卫：/scenes（P0 场景词簇主页面，24 场景包）必须有静态导航入口。
 *
 * 背景（2026-12-18 fixall 周期实测）：/scenes 已入 sitemap，但顶栏探索矩阵、
 * 侧边栏探索区、PWA manifest shortcuts 均无入口，全站只有 AI 找站面板等
 * 客户端交互层链向它，爬虫与用户都难以发现。页脚入口由 #856 另行补齐，
 * 本守卫只锁顶栏/侧边栏/manifest 三处，防止日后菜单改版时入口被误删。
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function source(rel: string): string {
  // 剥注释再断言：注释里引用 /scenes 不算入口（与 nav-icons 守卫同口径）
  return readFileSync(join(ROOT, rel), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')
}

describe('seo nav scenes entry', () => {
  it('顶栏探索矩阵含 /scenes 场景工作流入口', () => {
    const toolbar = source('src/components/navigation-toolbar.tsx')
    expect(toolbar).toContain('href="/scenes"')
    expect(toolbar).toContain('场景工作流')
  })

  it('侧边栏探索区含 /scenes 场景工作流入口', () => {
    const sidebar = source('src/components/sidebar.tsx')
    expect(sidebar).toContain('href="/scenes"')
    expect(sidebar).toContain('场景工作流')
  })

  it('PWA manifest shortcuts 含场景工作流直达', () => {
    const manifest = source('src/app/manifest.ts')
    expect(manifest).toContain("url: '/scenes'")
    expect(manifest).toContain('场景工作流')
  })
})
