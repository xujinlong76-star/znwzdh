/**
 * 场景分享预览可见性守卫（2026-12-26 独立复核 NOT VERIFIED 返修）。
 *
 * 旧实现把预览挂在 SceneSwitcher 内，而 SceneSwitcher 只挂在半屏坞
 * （640–1024px 才显示、其余视口 display:none）与外观向导（打开才挂载）
 * 里：桌面/手机打开分享链接时预览不可见，参数还被隐藏实例先行摘掉。
 * 本守卫断言预览承接已上移到首页根组件并 portal 到 body，
 * 与 SceneSwitcher 解耦；同时覆盖预览披露（自定义分类/壁纸）
 * 与皮肤 slug 白名单清洗。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { decodeSceneShare } from '@/lib/modular/scene-share'
import { DEFAULT_CONFIG } from '@/lib/modular/home-diy-storage'

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
}
function srcExists(rel: string): boolean {
  return existsSync(fileURLToPath(new URL(rel, import.meta.url)))
}

/** 测试内独立的 base64url 编码（构造 payload 用） */
function b64url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

describe('分享预览挂载可见性', () => {
  it('预览组件独立存在且 portal 到 body（逃出任何 hidden 祖先）', () => {
    expect(srcExists('../src/components/scene-share-preview.tsx')).toBe(true)
    const preview = src('../src/components/scene-share-preview.tsx')
    expect(preview).toContain('createPortal')
    expect(preview).toContain('document.body')
    // 根节点不得带 hidden 类（全视口可见）
    expect(preview).not.toMatch(/className="[^"]*\bhidden\b/)
  })

  it('首页根组件无条件挂载预览（不藏在半屏坞/外观向导条件里）', () => {
    const home = src('../src/components/navigation-content.tsx')
    expect(home).toContain("from '@/components/scene-share-preview'")
    const mount = home.indexOf('<SceneSharePreview')
    expect(mount).toBeGreaterThan(-1)
    // 挂载点前 200 字符内不得是 appearanceOpen / isCategoryFocused 条件
    const before = home.slice(Math.max(0, mount - 200), mount)
    expect(before).not.toContain('appearanceOpen ?')
    expect(before).not.toContain('!isCategoryFocused')
  })

  it('SceneSwitcher 不再承接分享参数（隐藏实例不得摘参数/占 claim）', () => {
    const switcher = src('../src/components/scene-switcher.tsx')
    expect(switcher).not.toContain('SCENE_SHARE_PARAM')
    expect(switcher).not.toContain('sceneSharePreviewClaimed')
    expect(switcher).not.toContain('sharedPreview')
  })

  it('预览披露自定义分类数与自定义壁纸（装入前知情）', () => {
    const preview = src('../src/components/scene-share-preview.tsx')
    expect(preview).toContain('customCategories')
    expect(preview).toContain('customWallpaperUrl')
    expect(preview).toContain('自定义分类')
    expect(preview).toContain('自定义壁纸')
  })
})

describe('皮肤 slug/名称清洗', () => {
  it('非法 skinSlug 被丢弃、超长 skinName 被截断', () => {
    const payload = b64url(
      JSON.stringify({
        v: 1,
        scene: {
          name: '测试场景',
          icon: null,
          pinnedSiteIds: [],
          theme: {
            skinSlug: '../../etc/passwd',
            skinName: '长'.repeat(200),
            mode: 'dark',
          },
          layout: { ...DEFAULT_CONFIG, updatedAt: 1000 },
          workspaceFilter: null,
        },
      }),
    )
    const decoded = decodeSceneShare(payload)
    expect(decoded.ok).toBe(true)
    if (decoded.ok) {
      expect(decoded.scene.theme.skinSlug).toBeNull()
      expect((decoded.scene.theme.skinName ?? '').length).toBeLessThanOrEqual(40)
    }
  })

  it('合法 skinSlug 原样保留', () => {
    const payload = b64url(
      JSON.stringify({
        v: 1,
        scene: {
          name: '测试场景',
          icon: null,
          pinnedSiteIds: [],
          theme: { skinSlug: 'deep-sea_2', skinName: '深海', mode: null },
          layout: { ...DEFAULT_CONFIG, updatedAt: 1000 },
          workspaceFilter: null,
        },
      }),
    )
    const decoded = decodeSceneShare(payload)
    expect(decoded.ok).toBe(true)
    if (decoded.ok) expect(decoded.scene.theme.skinSlug).toBe('deep-sea_2')
  })
})
