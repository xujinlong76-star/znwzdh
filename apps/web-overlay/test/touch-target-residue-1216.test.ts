import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 2026-12-16 移动端触控残留（视觉不变、热区扩到 >=44px）。
 * 覆盖：子分类 chips(h-7)、/me 主题钮、/hot 领域筛选 chips、页脚链接、
 * 站点详情档案条链接。
 *
 * 2026-12-20 机制对齐（W640）：/me 主题钮与 /hot 领域 chips 已切到
 * pointer-coarse:min-h-11 触控档（verify 线 cherry-pick 取 92854bedb 侧，
 * 视觉不变、仅粗指针生效），原 ::after 扩区口径不再钉。
 * 站点详情档案条「可横向对比」钮恢复 cherry-pick 丢失的 ::after 扩区
 * hunk（原 cd5bdb44b，df7f290de 解冲突时丢失）。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
const ROOT = candidates.find(
  (p) => (p.replace(/\\/g, '/').includes('/web-overlay/') || p.replace(/\\/g, '/').endsWith('/web-overlay')) && existsSync(p),
)!
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

describe('移动端触控残留 2026-12-16：扩区不改变视觉', () => {
  it('子分类 chips 仍 h-7 但 ::after 扩到 44px（-inset-y-2）', () => {
    const src = read('src/components/navigation-category-section.tsx')
    expect(src).toContain("after:absolute after:inset-x-0 after:-inset-y-2 after:content-['']")
  })

  it('页脚链接保持视觉并 ::after 扩热区到 >=44px', () => {
    const src = read('src/components/footer.tsx')
    expect(src).toContain("relative inline-flex min-h-9 items-center rounded-md px-2.5 py-1.5 transition-colors hover:text-foreground after:absolute after:inset-x-0 after:-inset-y-1 after:content-['']")
  })

  it('/me 主题钮用 pointer-coarse:min-h-11 触控档（视觉不变）', () => {
    const src = read('src/components/user-center/dashboard/theme-quick-toggle.tsx')
    // 视觉锚点 + 粗指针 44px 触控档（同文件仅此一个按钮，文件级定位安全）
    expect(src).toContain('px-2.5 py-1 text-xs')
    expect(src).toContain('pointer-coarse:min-h-11')
  })

  it('/hot 领域筛选 chips 用 pointer-coarse:min-h-11 触控档（active + inactive）', () => {
    const src = read('src/app/hot/hot-view.tsx')
    const branches = src.match(/domain === d\.id\s*\?\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'/)
    expect(branches, '未定位到 RANK_DOMAINS 三元类串').toBeTruthy()
    for (const cls of [branches![1], branches![2]]) {
      // chips 视觉锚点 + 粗指针 44px 触控档
      expect(cls).toContain('rounded-full')
      expect(cls).toContain('pointer-coarse:min-h-11')
    }
  })

  it('站点详情档案条「可横向对比」钮 ::after 扩区（cherry-pick hunk 恢复）', () => {
    const src = read('src/components/site-detail-view.tsx')
    expect(src).toContain("relative text-primary hover:underline cursor-pointer after:absolute after:inset-x-0 after:-inset-y-3.5 after:content-['']")
    // 结构锚点：扩区必须落在滚动到相关区的按钮上（防串被挪到别处造成假绿）
    const idx = src.indexOf("after:-inset-y-3.5")
    expect(idx, 'after:-inset-y-3.5 锚点不存在').toBeGreaterThanOrEqual(0)
    expect(src.slice(Math.max(0, idx - 400), idx)).toContain('scrollToRelated')
  })
})
