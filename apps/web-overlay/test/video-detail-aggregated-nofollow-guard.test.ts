/**
 * 视频详情聚合外链 nofollow 守卫（fixall 2026-12-25 02:47 轮）：
 *  - /videos/v/[id] 是可索引聚合详情页，「前往原站观看」指向聚合抓取的
 *    平台原链接，非编辑部背书直达；
 *  - 与短剧聚合（#1544）、brief-watch 聚合播放链同口径：rel 必须带
 *    nofollow，聚合目标不吃 dofollow；编辑部站点直达口径不动；
 *  - href/target/可见文字不变，用户点击行为不变。
 * 源码断言模式照 brief-search-link-nofollow-guard.test.ts。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

describe('视频详情聚合外链 nofollow 守卫', () => {
  const page = read('src/app/videos/v/[id]/page.tsx')
  const anchorStart = page.indexOf('href={safeHref(item.href)}')
  const anchorBlock = page.slice(anchorStart, page.indexOf('</a>', anchorStart))

  it('原站观看外链带 nofollow noopener noreferrer', () => {
    expect(anchorStart).toBeGreaterThan(-1)
    expect(anchorBlock).toContain('target="_blank"')
    expect(anchorBlock).toContain('rel="nofollow noopener noreferrer"')
  })

  it('用户面不变：原站观看可见文字保留', () => {
    expect(anchorBlock).toContain('原站观看')
  })
})
