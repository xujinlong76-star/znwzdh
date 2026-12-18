import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * sitemap 静态列表页降级壳收录口径（#844，2026-12-17）。
 *
 * /brief、/scenes 早已是「取不到数据 → noindex,follow」，六类详情页
 * 降级壳同口径；但 /hot、/tags、/collections、/category 四个列表页
 * 在中枢不可达/无数据时渲染的是降级空壳，metadata 却仍可索引——
 * 爬虫在故障窗口抓到的空壳会被当 soft 404 收录。四页统一：
 * 取数失败或空数据 → noindex,follow，正常分支与 canonical 不变。
 *
 * 这类回归读源码才能发现（少一行条件 robots 运行时不报错），
 * 在这里锁住；改判必须连测试一起改。
 */
describe('列表页降级壳 noindex', () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

  it('/hot 榜单取不到或两榜皆空时 noindex,follow', () => {
    const page = read('../src/app/hot/page.tsx')
    expect(page).toMatch(/!counts \|\| counts\.siteEntries \+ counts\.pluginEntries === 0/)
    expect(page).toMatch(/robots: \{ index: false, follow: true \}/)
    expect(page).toContain("alternates: { canonical: '/hot' }")
  })

  it('/tags 标签取不到或无可链标签时 noindex,follow', () => {
    const page = read('../src/app/tags/page.tsx')
    expect(page).toMatch(/!payload \|\| payload\.tags\.length === 0/)
    expect(page).toMatch(/robots: \{ index: false, follow: true \}/)
    expect(page).toContain("alternates: { canonical: '/tags' }")
  })

  it('/collections 合集取不到或为空时 noindex,follow（page 级，不级联详情页）', () => {
    const page = read('../src/app/collections/page.tsx')
    expect(page).toMatch(/!cols \|\| cols\.length === 0/)
    expect(page).toMatch(/robots: \{ index: false, follow: true \}/)
    expect(page).toContain("alternates: { canonical: '/collections' }")
    // 条件 robots 不得放 layout：会级联到 /collections/[slug]
    const layout = read('../src/app/collections/layout.tsx')
    expect(layout).not.toMatch(/index: false/)
  })

  it('/category 分类/计数取不到或无达标分组时 noindex,follow', () => {
    const page = read('../src/app/category/page.tsx')
    expect(page).toMatch(/!hasGroups \? \{ robots: \{ index: false, follow: true \} \} : \{\}/)
    expect(page).toContain("alternates: { canonical: '/category' }")
  })
})
