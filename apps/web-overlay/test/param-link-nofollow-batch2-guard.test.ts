/**
 * 参数组合内链 nofollow 二批守卫（fixall 2026-12-25 03:47，#844）：
 *  - /videos 不读 searchParams、canonical 恒 /videos；/similar?q= 为
 *    noindex,follow + canonical 归一 /similar。参数组合 URL 无独立收录
 *    价值，dofollow 内链只烧抓取预算，与 #1528 已立口径一致；
 *  - 本批补 #1528 遗漏的 6 个锚点：/videos?c= ×2、/videos?q= ×2、
 *    /similar?q= ×2，href 与可见文字不变，用户点击行为不变；
 *  - 合集纠错外链（本仓库 GitHub issues/new）补 nofollow noopener。
 * 源码断言模式照 brief-search-link-nofollow-guard.test.ts。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

const count = (text: string, needle: string) => text.split(needle).length - 1

describe('参数组合内链 nofollow 二批守卫', () => {
  it('视频详情两处 /videos?c= 分类链均带 rel="nofollow"', () => {
    const page = read('src/app/videos/v/[id]/page.tsx')
    expect(count(page, 'href={`/videos?c=${encodeURIComponent(categoryId)}`}')).toBe(2)
    expect(count(page, 'rel="nofollow"')).toBe(2)
  })

  it('分类筛选条与合集详情 /videos?q= 链带 rel="nofollow"', () => {
    const bar = read('src/components/category-site-filter-bar.tsx')
    expect(bar).toContain(
      'href={`/videos?q=${encodeURIComponent(query || categoryName)}`}\n              rel="nofollow"',
    )
    const collection = read('src/app/collections/[slug]/collection-detail-view.tsx')
    expect(collection).toContain(
      '<Link href={`/videos?q=${encodeURIComponent(collection.title)}`} rel="nofollow">',
    )
  })

  it('相似站探索两处 /similar?q= 链带 rel="nofollow"', () => {
    const explorer = read('src/components/similar-sites-explorer.tsx')
    expect(explorer).toContain(
      '<Link href={`/similar?q=${encodeURIComponent(displayTargetHost)}`} rel="nofollow">',
    )
    expect(explorer).toContain(
      'href={`/similar?q=${encodeURIComponent(host || item.site.title)}`}\n                            rel="nofollow"',
    )
  })

  it('合集纠错外链为 nofollow noopener noreferrer', () => {
    const collection = read('src/app/collections/[slug]/collection-detail-view.tsx')
    expect(collection).toContain(
      '<a href={editorial.correctionHref} target="_blank" rel="nofollow noopener noreferrer"',
    )
  })
})
