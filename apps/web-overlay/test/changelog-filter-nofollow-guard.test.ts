/**
 * /changelog 筛选组合内链 nofollow 守卫（fixall 2026-12-25 04:17 轮）：
 *  - 版本/类型/语言筛选锚点拼出 ?version=&group=&lang=&q= 参数组合，
 *    canonical 统一指向 /changelog，组合页无独立收录价值；
 *  - 与 #1528/#1584 参数组合内链口径一致：筛选态 7 锚点模板带
 *    rel="nofollow"，不让爬虫逐组合抓取烧预算；
 *  - 月份归档（旧月内容唯一发现路径）、分页 rel=prev/next、清空与
 *    返回最近更新保留 dofollow；href/可见文字/点击行为不变。
 * 源码断言模式照 brief-search-link-nofollow-guard.test.ts。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

describe('/changelog 筛选组合内链 nofollow 守卫', () => {
  const page = read('src/app/changelog/page.tsx')

  it('筛选态恰 7 处 rel="nofollow"（版本清除/版本卡/类型全部/类型 map/语言三档）', () => {
    expect(page.match(/rel="nofollow"/g)).toHaveLength(7)
  })

  it('版本与类型筛选锚点紧随 prefetch 带 nofollow', () => {
    expect(page).toMatch(
      /changelogFilterHref\(\{ month: view\.month, lang, group: selectedGroup, q: query \}\)\}\s+prefetch=\{false\}\s+rel="nofollow"/,
    )
    expect(page).toMatch(/href=\{href\}\s+prefetch=\{false\}\s+rel="nofollow"/)
    expect(page).toMatch(
      /changelogFilterHref\(\{ month: view\.month, lang, version: selectedVersion, q: query \}\)\}\s+prefetch=\{false\}\s+rel="nofollow"/,
    )
    expect(page).toMatch(
      /changelogFilterHref\(\{ month: view\.month, lang, version: selectedVersion, group: g, q: query \}\)\}\s+prefetch=\{false\}\s+rel="nofollow"/,
    )
  })

  it('语言三档锚点带 nofollow', () => {
    for (const lang of ['all', 'zh', 'en']) {
      expect(page).toMatch(
        new RegExp(`changelogHref\\(view\\.month, '${lang}'\\)\\}\\s+prefetch=\\{false\\}\\s+rel="nofollow"`),
      )
    }
  })

  it('归档与分页不误伤：月份归档无 nofollow，prev/next 保留', () => {
    const archiveStart = page.indexOf('href={changelogHref(month, lang)}')
    const archiveBlock = page.slice(archiveStart, page.indexOf('</Link>', archiveStart))
    expect(archiveStart).toBeGreaterThan(-1)
    expect(archiveBlock).not.toContain('nofollow')
    expect(page).toContain('rel="prev"')
    expect(page).toContain('rel="next"')
  })
})
