import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { categoryMetaDescription, categoryMetaTitle } from '../src/lib/seo/site-description'

const HERE = dirname(fileURLToPath(import.meta.url))

function readRepoFile(relFromRoot: string): string {
  const root = resolve(HERE, '..', '..', '..')
  const target = resolve(root, relFromRoot)
  if (!existsSync(target)) throw new Error('找不到文件: ' + target)
  return readFileSync(target, 'utf8')
}

describe('R4 / W795：分类页降级元信息与静默空壳防御', () => {
  it('降级态 categoryMetaDescription 不输出「收录 0 个网站」假信号', () => {
    const generic = categoryMetaDescription({ name: '分类', rawDescription: null, total: 0, degraded: true })
    expect(generic).not.toContain('0 个')
    expect(generic).not.toContain('收录 0')
    expect(generic).toContain('暂时不可用')

    const named = categoryMetaDescription({
      name: 'AI 工具',
      rawDescription: '一段超过三十个字用来确保降级分支不会被长描述提前返回盖掉的编辑文案测试。',
      total: 0,
      degraded: true,
    })
    expect(named).toContain('AI 工具')
    expect(named).not.toContain('0 个')
    expect(named).toContain('暂时不可用')
  })

  it('降级态传 undefined 给 categoryMetaTitle 退回无数字模板', () => {
    expect(categoryMetaTitle('AI 工具', undefined, 2026)).toBe('AI 工具网站大全')
    expect(categoryMetaTitle('分类', undefined, 2026)).toBe('分类网站大全')
  })

  it('分类第 1 页与深分页路由降级时不传 0 计数给元信息模板', () => {
    const p1 = readRepoFile('apps/web-overlay/src/app/category/[slug]/page.tsx')
    expect(p1).toMatch(/categoryMetaTitle\(\s*name,\s*data\.degraded\s*\?\s*undefined\s*:\s*categoryPageTotal\(data\)/)
    expect(p1).toContain('degraded: data.degraded')

    const pn = readRepoFile('apps/web-overlay/src/app/category/[slug]/p/[n]/page.tsx')
    expect(pn).toMatch(/categoryMetaTitle\(\s*name,\s*data\.degraded\s*\?\s*undefined\s*:\s*categoryPageTotal\(data\)/)
  })

  it('category-board：单次重试 + 静默空壳判定 + 降级结果绕过 use cache', () => {
    const board = readRepoFile('apps/web-overlay/src/app/category/[slug]/category-board.tsx')
    expect(board).toContain('loadCategories(300, true)')
    expect(board).toContain('loadCategorySites(resolvedRef, PAGE_SIZE, (page - 1) * PAGE_SIZE, 60, true)')
    expect(board).toContain('loadActiveCategoryCounts(60, true)')
    expect(board).toContain('emptyShellMismatch')
    expect(board).toContain('expectedTotal > (page - 1) * PAGE_SIZE')
    expect(board).toMatch(/degraded\s*=\s*res === null\s*\|\|\s*categories === null\s*\|\|\s*emptyShellMismatch/)
    expect(board).toContain('if (data.degraded) throw new CategoryDegradedError(data)')
    expect(board).toContain('if (err instanceof CategoryDegradedError) return err.data')

    const cats = readRepoFile('apps/web-overlay/src/lib/server/categories.ts')
    expect(cats).toContain('hubGetWithRetry')
  })

  it('/api/categories/:id/impact 使用 parentId 子树遍历而非 anchor 前缀', () => {
    const route = readRepoFile('apps/api/src/routes/categories.ts')
    const start = route.indexOf('"/api/categories/:id/impact"')
    expect(start).toBeGreaterThan(-1)
    const block = route.slice(start, start + 2200)
    expect(block).toContain('childrenByParent')
    expect(block).not.toContain('category.anchor + "/"')
  })
})
