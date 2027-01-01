/**
 * 参数组合内链 nofollow 三批守卫（fixall 2026-12-25 06:17，#844）：
 * 与 #1584/#1585/#1589 同口径——目标页 canonical 固定归一、参数只是视图/
 * 预填变体，内链补 rel="nofollow" 省爬取预算，用户点击行为不变。
 * 覆盖：/hot?tab=（brief 页 + hot-view）、首页分类区 /graph?category=、
 * /submit?url=&title= 与 /submit?title= 预填链、/weather?city= 挂件链。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

/** 取 href 字面量所在锚点块（href 行 ±2 行），断言块内带 rel="nofollow"。 */
function expectNofollowNear(src: string, hrefLiteral: string) {
  const lines = src.split('\n')
  const idx = lines.findIndex((l) => l.includes(hrefLiteral))
  expect(idx, `未找到 ${hrefLiteral}`).toBeGreaterThanOrEqual(0)
  const block = lines.slice(Math.max(0, idx - 1), idx + 3).join('\n')
  expect(block).toContain('rel="nofollow"')
}

describe('参数组合内链 nofollow 三批守卫', () => {
  it('/hot?tab= 两锚点带 nofollow', () => {
    expectNofollowNear(read('src/app/brief/page.tsx'), 'href="/hot?tab=new"')
    expectNofollowNear(read('src/app/hot/hot-view.tsx'), 'href="/hot?tab=plugins"')
  })

  it('首页分类区 /graph?category= 带 nofollow 且保留 prefetch={false}', () => {
    const src = read('src/components/navigation-category-section.tsx')
    expectNofollowNear(src, 'href={`/graph?category=${encodeURIComponent(category.id)}`}')
    expect(src).toContain('prefetch={false}')
  })

  it('/submit 预填链两处带 nofollow', () => {
    expectNofollowNear(
      read('src/components/similar-hub-client.tsx'),
      'href={`/submit?url=${encodeURIComponent(report.externalPreview.url)}',
    )
    expectNofollowNear(
      read('src/components/similar-sites-explorer.tsx'),
      'href={`/submit?title=${encodeURIComponent(`推荐「${displayTargetName}」平替`)}`}',
    )
  })

  it('/weather?city= 挂件三锚点全部带 nofollow', () => {
    const src = read('src/components/modular/modules/weather-widget.tsx')
    const anchors = src.match(/href=\{`\/weather\?city=\$\{encodeURIComponent\(detailCityKey\)\}`\}[^>]*>/g)
    expect(anchors).toHaveLength(3)
    for (const a of anchors ?? []) expect(a).toContain('rel="nofollow"')
  })
})
