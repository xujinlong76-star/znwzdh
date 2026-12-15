import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

/**
 * A-14 守卫（2026-12-11 全站深扫）：收藏按钮用 aria-pressed 表达开关态
 * （只靠 aria-label 文案变化，读屏无法获知已选状态）；目录行外链按钮与
 * 搜索分面 chips 触控区 ≥44px。
 */
describe('A-14 收藏按钮与触控区', () => {
  it('favorite-button 带 aria-pressed', () => {
    const src = read('src/components/favorite-button.tsx')
    expect(src).toContain('aria-pressed={faved}')
  })

  it('目录行外链按钮 44px 触控区', () => {
    const src = read('src/components/sites-directory-filterable-grid.tsx')
    expect(src).toContain('min-h-11 min-w-11')
    expect(src).not.toContain('className="p-1.5 rounded-lg text-muted-foreground')
  })

  it('搜索分面 chips 44px 高', () => {
    const src = read('src/app/search/search-results.tsx')
    expect(src).not.toContain('inline-flex min-h-6 items-center rounded-full bg-primary/10')
    expect(src).toContain('inline-flex min-h-11 items-center rounded-full bg-primary/10')
  })
})
