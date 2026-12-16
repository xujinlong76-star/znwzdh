import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 2026-12-16 移动端触控残留（视觉不变、::after 扩区到 >=44px）。
 * 覆盖：子分类 chips(h-7)、/me 主题钮、/hot 领域筛选 chips、页脚链接、
 * 站点详情档案条链接。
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

  it('/me 主题钮用 ::after 扩热区', () => {
    const src = read('src/components/user-center/dashboard/theme-quick-toggle.tsx')
    expect(src).toContain(String.raw`after:absolute after:inset-x-0 after:-inset-y-2.5 after:content-[\'\']`)
  })

  it('/hot 领域筛选 chips 用 ::after 扩热区', () => {
    const src = read('src/app/hot/hot-view.tsx')
    expect(src).toContain(String.raw`relative inline-flex shrink-0 whitespace-nowrap items-center rounded-full border border-primary/40 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring after:absolute after:inset-x-0 after:-inset-y-2.5 after:content-[\'\']`)
  })

  it('站点详情档案条链接 ::after 扩区', () => {
    const src = read('src/components/site-detail-view.tsx')
    expect(src).toContain("relative text-primary hover:underline cursor-pointer after:absolute after:inset-x-0 after:-inset-y-3.5 after:content-['']")
  })
})