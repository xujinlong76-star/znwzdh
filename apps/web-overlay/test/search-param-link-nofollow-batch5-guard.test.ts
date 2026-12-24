/**
 * /search 参数链接 nofollow 第五批守卫（线379 brief 定版，基底 main 898b606c）：
 *  - 必修4：related-tags /search?tag=（SSR）、category-site-filter-bar
 *    searchHref({q,category})（SSR 首帧 /search?category=）、search-results
 *    searchHref({category:inferredCategory}) 与 HotwordChips searchHref({q:item})；
 *  - 可选3同批：category-site-filter-bar /search?q= 空态、recent-search-chips、
 *    search-palette-presentation「查看全部结果」；
 *  - robots 已整段禁抓 /search，本批属纵深防御 + 口径一致，非省抓取预算主收益；
 *  - 枢纽干净单 URL（/tags/<slug>、/scenes/watch-drama、/scenes、/hot）保持
 *    dofollow，反例断言防批量误伤；href 字面量逐字不变。
 * helper 枚举 href 片段全部出现处逐个断言（修前批「只查首个出现处」瑕疵）。
 * 源码断言模式照 brief-search-link-nofollow-guard.test.ts。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

/** href 片段全部出现处各自所在的 <Link …> 开标签块（枚举，不只查首个）。 */
function linkOpeningTags(src: string, fragment: string): string[] {
  const tags: string[] = []
  let from = 0
  for (;;) {
    const idx = src.indexOf(fragment, from)
    if (idx === -1) break
    const start = src.lastIndexOf('<Link', idx)
    expect(start, `fragment ${fragment} 应位于 <Link> 内`).toBeGreaterThanOrEqual(0)
    expect(src.slice(start, idx)).not.toContain('</Link>')
    // 开标签结束：花括号深度归零后的第一个 '>'（跳过表达式内的 => 与字符串）
    let depth = 0
    let quote: string | null = null
    let end = -1
    for (let i = start; i < src.length; i++) {
      const ch = src[i]
      if (quote) {
        if (ch === quote && src[i - 1] !== '\\') quote = null
      } else if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch
      } else if (ch === '{') {
        depth++
      } else if (ch === '}') {
        depth--
      } else if (ch === '>' && depth === 0) {
        end = i
        break
      }
    }
    expect(end, `fragment ${fragment} 的 <Link> 开标签应闭合`).toBeGreaterThan(idx)
    tags.push(src.slice(start, end + 1))
    from = idx + fragment.length
  }
  return tags
}

/** 该 href 片段至少出现一次，且每一处所在开标签都带 rel="nofollow"。 */
function expectAllNofollow(src: string, fragment: string) {
  const tags = linkOpeningTags(src, fragment)
  expect(tags.length, `href 片段应存在：${fragment}`).toBeGreaterThan(0)
  for (const tag of tags) expect(tag).toContain('rel="nofollow"')
}

/** 该 href 片段至少出现一次，且每一处所在开标签都不带 nofollow（枢纽 dofollow）。 */
function expectAllDofollow(src: string, fragment: string) {
  const tags = linkOpeningTags(src, fragment)
  expect(tags.length, `href 片段应存在：${fragment}`).toBeGreaterThan(0)
  for (const tag of tags) expect(tag).not.toContain('nofollow')
}

const countNofollow = (src: string) => src.split('rel="nofollow"').length - 1

describe('/search 参数链接 nofollow 第五批守卫', () => {
  const relatedTags = read('src/components/related-tags.tsx')
  const categoryBar = read('src/components/category-site-filter-bar.tsx')
  const searchResults = read('src/app/search/search-results.tsx')
  const recentChips = read('src/components/search/recent-search-chips.tsx')
  const palette = read('src/components/search/search-palette-presentation.tsx')

  it('C1 必修 related-tags /search?tag= 带 nofollow，文件计数钉=1', () => {
    expectAllNofollow(relatedTags, "href={'/search?tag=' + encodeURIComponent(tagSlug)}")
    expect(countNofollow(relatedTags)).toBe(1)
  })

  it('C2 必修 category-site-filter-bar searchHref({q,category}) 带 nofollow，文件计数钉=2', () => {
    expectAllNofollow(categoryBar, 'href={searchHref({ q: query.trim(), category: categorySlug })}')
    expect(countNofollow(categoryBar)).toBe(2)
  })

  it('C3 必修 search-results HotwordChips searchHref({q:item}) 带 nofollow', () => {
    expectAllNofollow(searchResults, 'href={searchHref({ q: item })}')
  })

  it('C4 必修 search-results searchHref({category:inferredCategory}) 带 nofollow，文件计数钉=20', () => {
    expectAllNofollow(searchResults, 'href={searchHref({ category: inferredCategory })}')
    expect(countNofollow(searchResults)).toBe(20)
  })

  it('C5 可选 category-site-filter-bar /search?q= 空态带 nofollow', () => {
    expectAllNofollow(categoryBar, 'href={`/search?q=${encodeURIComponent(query)}`}')
  })

  it('C6 可选 recent-search-chips searchHref({q:item}) 带 nofollow，文件计数钉=1', () => {
    expectAllNofollow(recentChips, 'href={searchHref({ q: item })}')
    expect(countNofollow(recentChips)).toBe(1)
  })

  it('C7 可选 search-palette-presentation searchHref({q:query}) 带 nofollow', () => {
    expectAllNofollow(palette, 'href={searchHref({ q: query })}')
  })

  it('枢纽反例 related-tags /tags/<slug> chips 保持 dofollow', () => {
    expectAllDofollow(relatedTags, "href={'/tags/' + encodeURIComponent(t.slug)}")
  })

  it('枢纽反例 category-site-filter-bar /scenes/watch-drama 保持 dofollow', () => {
    expectAllDofollow(categoryBar, 'href="/scenes/watch-drama"')
  })

  it('枢纽反例 search-results /scenes 保持 dofollow', () => {
    expectAllDofollow(searchResults, 'href="/scenes"')
  })

  it('枢纽反例 search-results /hot 保持 dofollow', () => {
    expectAllDofollow(searchResults, 'href="/hot"')
  })
})
