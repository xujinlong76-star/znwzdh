/**
 * 参数组合内链 nofollow 五批守卫（每小时维护 2026-12-25 07:28，#844）：
 *  - 接 #1594 余簇：/marketplace?starred=1 是个人星标视图、
 *    /marketplace?kind=theme 是筛选变体、/auth/signin?callbackUrl=
 *    是登录回跳变体，三者参数组合均无收录价值，follow 只烧抓取预算；
 *  - 本批补 8 锚点：compare 去登录、plugin-card 星标找回、
 *    skin-picker / settings-panel 主题筛选、anonymous-hint /
 *    public-page-manager / account-card 登录入口、signup 回登录；
 *  - href 与可见文字不变，用户点击行为不变；同卡 /favorites
 *    等枢纽链接保持 follow，不被误伤。
 * 未纳入：plugin-detail-view 星标链（与在途 #1530 同文件避让）、
 * me/* 与 favorites 私有/个人页锚点。
 * 源码断言模式照 search-param-link-nofollow-batch4-guard.test.ts。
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
  ['src/app/compare/page.tsx', 'href={`/auth/signin?callbackUrl=${callbackUrl}`}'],
  ['src/components/plugins/plugin-card.tsx', 'href="/marketplace?starred=1"'],
  ['src/components/skin-picker.tsx', 'href="/marketplace?kind=theme"'],
  [
    'src/components/user-center/anonymous-hint.tsx',
    'href={`/auth/signin?callbackUrl=${encodeURIComponent(callbackUrl)}`}',
  ],
  ['src/components/public-page-manager.tsx', 'href="/auth/signin?callbackUrl=/favorites"'],
  ['src/components/user-center/settings-panel.tsx', 'href="/marketplace?kind=theme"'],
  [
    'src/components/user-center/dashboard/account-card.tsx',
    'href="/auth/signin?callbackUrl=/me"',
  ],
  [
    'src/app/auth/signup/page.tsx',
    'href={`/auth/signin?callbackUrl=${encodeURIComponent(callbackUrl)}`}',
  ],
]

describe('参数组合内链 nofollow 五批守卫', () => {
  it.each(CASES)('%s 的 %s 带 rel="nofollow"', (file, hrefFragment) => {
    expect(linkTag(read(file), hrefFragment)).toContain('rel="nofollow"')
  })

  it('同卡枢纽链接保持 follow，不被 nofollow 误伤', () => {
    expect(
      linkTag(read('src/components/user-center/dashboard/account-card.tsx'), 'href="/favorites"'),
    ).not.toContain('nofollow')
  })
})
