/**
 * /marketplace/categories 参数筛选内链 nofollow 守卫
 * （每小时维护 2026-12-25 05:28 轮，#844）：
 *  - 分类页 5 个锚点模板指向 /marketplace 筛选视图
 *    （?sort=popular 安装量榜、?kind= 卡标题与浏览全部、
 *    ?kind=&sort=popular 看热门榜、?q= 主题标签）；
 *  - 筛选视图为 noindex,follow（marketplace/page.tsx 口径），
 *    follow 会让爬虫逐参数组合抓取无收录价值的视图、烧抓取预算；
 *  - 与 #1528/#1584/#1585 参数组合内链口径一致：5 模板带
 *    rel="nofollow"，干净 /marketplace 入口保留 dofollow；
 *    href/可见文字/点击行为不变。
 * 源码断言模式照 brief-search-link-nofollow-guard.test.ts。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

describe('/marketplace/categories 参数筛选内链 nofollow 守卫', () => {
  const page = read('src/app/marketplace/categories/page.tsx')

  it('参数筛选锚点恰 5 处 rel="nofollow"', () => {
    expect(page.match(/rel="nofollow"/g)).toHaveLength(5)
  })

  it('安装量榜 sort=popular 锚点带 nofollow', () => {
    expect(page).toContain('<Link href="/marketplace?sort=popular" rel="nofollow"')
  })

  it('kind 卡标题与浏览全部锚点带 nofollow', () => {
    expect(page).toMatch(/href=\{href\}\s+rel="nofollow"\s+className="text-base/)
    expect(page).toContain('<Link href={href} rel="nofollow" className="text-primary hover:underline">')
  })

  it('看热门榜 rankingHref 与主题标签 q= 锚点带 nofollow', () => {
    expect(page).toContain(
      '<Link href={group.rankingHref} rel="nofollow" className="text-primary hover:underline">',
    )
    expect(page).toMatch(/href=\{link\}\s+rel="nofollow"\s+title=\{topic\.description\}/)
  })

  it('干净 /marketplace 入口保留 dofollow，不被误伤', () => {
    expect(page).toContain('<Link href="/marketplace" className=')
    expect(page).not.toContain('href="/marketplace" rel=')
  })
})
