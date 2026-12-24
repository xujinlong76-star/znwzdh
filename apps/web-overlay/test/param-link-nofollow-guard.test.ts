/**
 * 参数组合页内链 nofollow 守卫（fixall 2026-12-24 18:47，#844）：
 *  - /search、/videos?q=、/marketplace?q= 均为 noindex / canonical 收敛
 *    的参数视图，SSR 公开面每条唯一参数 URL 都会让爬虫多抓一个无收录
 *    价值的组合页（详情页 /videos?q=<站名> 每页至少 2 条、数千页量级；
 *    同 /brief 站内搜口径，见 brief-search-link-nofollow-guard.test.ts）；
 *  - 以下 6 个 SSR 公开面文件里指向参数页的 <Link> 必须带
 *    rel="nofollow"，href 与可见文字不变，用户点击行为不变。
 * 白名单（非 SSR 参数内链，不在此守卫内）：
 *  - tag-results-board 的 filterQuery 链接：用户输入后才渲染；
 *  - site-detail-view 的 safeHref(video.href) 外链：rel 走 externalRel。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

const FILES = [
  'src/app/cn-direct/page.tsx',
  'src/components/related-tags.tsx',
  'src/components/tag-results-board.tsx',
  'src/app/search/search-results.tsx',
  'src/components/site-detail-view.tsx',
  'src/app/category/[slug]/category-board.tsx',
]

const PARAM_HREF = /href=\{.*(\/(search|videos|marketplace)\?|searchHref\()/
const ALLOWLIST = ['filterQuery', 'safeHref(video.href)']

describe('参数组合页内链 nofollow 守卫', () => {
  for (const file of FILES) {
    it(`${file} 参数页 Link 全部带 rel="nofollow"`, () => {
      const lines = read(file).split('\n')
      const offenders: string[] = []
      lines.forEach((line, i) => {
        if (!PARAM_HREF.test(line)) return
        if (ALLOWLIST.some((mark) => line.includes(mark))) return
        const window = lines.slice(Math.max(0, i - 3), i + 3).join('\n')
        if (!window.includes('rel="nofollow"')) {
          offenders.push(`${file}:${i + 1} ${line.trim()}`)
        }
      })
      expect(offenders).toEqual([])
    })
  }
})
