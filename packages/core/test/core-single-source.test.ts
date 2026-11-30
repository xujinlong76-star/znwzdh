/**
 * slugifyPublicPageTitle 唯一事实源（W3-06：曾与中枢、前端各一份逐字重复）。
 * 用例与 overlay 侧 public-pages.test.ts 的 slug 化断言同口径。
 */
import { describe, expect, it } from 'vitest'
import { slugifyPublicPageTitle } from '../src/public-page-slug.ts'
import { toRawGithubUrl } from '../src/github-raw-url.ts'

describe('slugifyPublicPageTitle', () => {
  it('英文标题转小写连字符', () => {
    expect(slugifyPublicPageTitle('My Design Tools!')).toBe('my-design-tools')
  })

  it('中文标题 slug 化后为空兜底 nav', () => {
    expect(slugifyPublicPageTitle('设计师工具箱')).toBe('nav')
    expect(slugifyPublicPageTitle('!!!')).toBe('nav')
  })

  it('超长截断到 32 字符', () => {
    expect(slugifyPublicPageTitle('a'.repeat(50)).length).toBe(32)
  })
})

describe('toRawGithubUrl（core 唯一事实源）', () => {
  it('blob 链接转 raw，保留查询串与 hash', () => {
    expect(toRawGithubUrl('https://github.com/o/r/blob/main/x.json')).toBe(
      'https://raw.githubusercontent.com/o/r/main/x.json',
    )
    expect(toRawGithubUrl('https://github.com/o/r/blob/main/x.json?x=1#top')).toBe(
      'https://raw.githubusercontent.com/o/r/main/x.json?x=1#top',
    )
  })

  it('主机名后缀伪装与查询串里的 github.com 都返回 null', () => {
    expect(toRawGithubUrl('https://github.com.evil.com/o/r/blob/main/x.json')).toBeNull()
    expect(toRawGithubUrl('https://evil.com/?u=https://github.com/o/r/blob/main/x.json')).toBeNull()
  })

  it('主机名尾点视为同一主机（与前端旧版口径一致）', () => {
    expect(toRawGithubUrl('https://github.com./o/r/blob/main/x.json')).toBe(
      'https://raw.githubusercontent.com/o/r/main/x.json',
    )
  })

  it('非 blob / 非 github / 空串返回 null', () => {
    expect(toRawGithubUrl('https://github.com/o/r')).toBeNull()
    expect(toRawGithubUrl('https://raw.githubusercontent.com/o/r/main/x.json')).toBeNull()
    expect(toRawGithubUrl('https://example.com/a/b')).toBeNull()
    expect(toRawGithubUrl('not a url')).toBeNull()
    expect(toRawGithubUrl('')).toBeNull()
  })
})
