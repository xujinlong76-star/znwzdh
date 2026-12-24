/**
 * /search 参数组合内链 nofollow 四批守卫（每小时维护 2026-12-25 06:28，#844）：
 *  - /search 为 noindex,follow，/search?q=<任意词>、/search?tag=<slug>
 *    是无收录价值的参数组合，follow 只会烧抓取预算（与 /brief 列表
 *    brief-search-link-nofollow-guard 同口径，该守卫只覆盖了列表页）；
 *  - 本批补齐剩余 6 锚点：brief/[date] 站内搜、cn-direct 站内查看、
 *    category-index / sites-directory / tag-results-board 三处空态
 *    全站搜索、tag-results-board 截断分页出口；
 *  - href 与可见文字不变，用户点击行为不变；空态旁的 /scenes 等
 *    P0 枢纽链接保持 follow，不被误伤。
 * 源码断言模式照 brief-search-link-nofollow-guard.test.ts。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

/** 取包含 href 片段的那个 <Link ...> 开标签块（到最近的 '>' 为止）。 */
function linkTag(source: string, hrefFragment: string): string {
  const at = source.indexOf(hrefFragment)
  expect(at, `href 片段应存在: ${hrefFragment}`).toBeGreaterThan(-1)
  const start = source.lastIndexOf('<Link', at)
  const end = source.indexOf('>', at)
  return source.slice(start, end + 1)
}

const CASES: Array<[string, string]> = [
  ['src/app/brief/[date]/page.tsx', 'href={`/search?q=${encodeURIComponent(pick.title)}`}'],
  ['src/app/cn-direct/page.tsx', 'href={`/search?q=${encodeURIComponent(entry.name)}`}'],
  [
    'src/components/category-index-filterable-list.tsx',
    'href={`/search?q=${encodeURIComponent(trimmedQuery)}`}',
  ],
  [
    'src/components/sites-directory-filterable-grid.tsx',
    'href={`/search?q=${encodeURIComponent(filterQuery.trim())}`}',
  ],
  [
    'src/components/tag-results-board.tsx',
    'href={`/search?q=${encodeURIComponent(filterQuery)}`}',
  ],
  [
    'src/components/tag-results-board.tsx',
    'href={`/search?tag=${encodeURIComponent(slug)}`}',
  ],
]

describe('/search 参数组合内链 nofollow 四批守卫', () => {
  it.each(CASES)('%s 的 %s 带 rel="nofollow"', (file, hrefFragment) => {
    expect(linkTag(read(file), hrefFragment)).toContain('rel="nofollow"')
  })

  it('空态 P0 枢纽链接保持 follow，不被 nofollow 误伤', () => {
    for (const file of [
      'src/components/category-index-filterable-list.tsx',
      'src/components/sites-directory-filterable-grid.tsx',
      'src/components/tag-results-board.tsx',
    ]) {
      expect(linkTag(read(file), 'href="/scenes"')).not.toContain('nofollow')
    }
    expect(linkTag(read('src/app/cn-direct/page.tsx'), 'href="/compare"')).not.toContain(
      'nofollow',
    )
  })
})
