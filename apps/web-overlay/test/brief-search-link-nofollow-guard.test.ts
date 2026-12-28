/**
 * /brief「站内搜」链接 nofollow 守卫（fixall 2026-12-22 05:47 内链健康面）：
 *  - 每行一个唯一 /search?q=<新闻标题> URL，线上 /brief 一页实测 205 个；
 *  - /search 为 noindex,follow，follow 会让爬虫逐个抓取无收录价值的
 *    搜索结果页、烧抓取预算（批量抓取实测触发 /search 429 限流）；
 *  - 站内搜 <Link> 必须带 rel="nofollow"，href/aria-label/可见文字不变，
 *    用户点击行为不变；标题外链仍 noopener noreferrer 直达原平台。
 * 源码断言模式照 brief-hotrow-target-guard.test.ts。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

describe('/brief 站内搜链接 nofollow 守卫', () => {
  const page = read('src/app/brief/page.tsx')
  const hotRow = page.slice(page.indexOf('function HotRow'), page.indexOf('function SourceColumn'))
  const linkBlock = hotRow.slice(hotRow.indexOf('<Link'), hotRow.indexOf('</Link>'))

  it('站内搜 Link 带 rel="nofollow"，href 仍为 /search?q=<标题>', () => {
    expect(linkBlock).toContain('href={`/search?q=${encodeURIComponent(item.title)}`}')
    expect(linkBlock).toContain('rel="nofollow"')
  })

  it('用户面不变：aria-label 与可见「站内搜」文字保留', () => {
    expect(linkBlock).toContain('aria-label={`站内搜「${item.title}」`}')
    expect(linkBlock).toContain('<span>站内搜</span>')
  })

  it('标题外链仍 noopener noreferrer，不被 nofollow 误伤', () => {
    expect(hotRow).toMatch(/rel="(nofollow )?noopener noreferrer"/)
  })
})

describe('/brief/[date] 与 /cn-direct 站内搜链接 nofollow 守卫（fixall 2026-12-28 13:17）', () => {
  it('/brief/[date] 站内搜 Link 带 rel="nofollow"，href/aria-label 不变', () => {
    const page = read('src/app/brief/[date]/page.tsx')
    const i = page.indexOf('href={`/search?q=${encodeURIComponent(pick.title)}`}')
    expect(i).toBeGreaterThan(-1)
    const block = page.slice(page.lastIndexOf('<Link', i), page.indexOf('</Link>', i))
    expect(block).toContain('rel="nofollow"')
    expect(block).toContain('aria-label={`站内搜「${pick.title}」`}')
    expect(block).toContain('<span>站内搜</span>')
  })

  it('/cn-direct 站内查看 Link 带 rel="nofollow"，href/文字不变，/compare 链接不误伤', () => {
    const page = read('src/app/cn-direct/page.tsx')
    const i = page.indexOf('href={`/search?q=${encodeURIComponent(entry.name)}`}')
    expect(i).toBeGreaterThan(-1)
    const block = page.slice(page.lastIndexOf('<Link', i), page.indexOf('</Link>', i))
    expect(block).toContain('rel="nofollow"')
    expect(block).toContain('站内查看 {entry.name}')
    const compare = page.slice(page.indexOf('href="/compare"'), page.indexOf('</Link>', page.indexOf('href="/compare"')))
    expect(compare).not.toContain('nofollow')
  })
})
