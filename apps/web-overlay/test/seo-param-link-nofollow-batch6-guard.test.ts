/**
 * 参数组合内链 nofollow 六批守卫（fixall 2026-12-27 12:47，#844）：
 * 前五批（#1528/#1584/#1589/#1592/#1594/#1597）遗漏的 4 个锚点：
 *  - /scenes/[id]「用 AI 按这个场景找站」→ `/?scene=<id>#ai-finder`：
 *    每个场景一个首页参数变体，canonical 归一首页，follow 只烧抓取预算；
 *  - /search 结果区「查看全部插件结果」→ `/marketplace?q=<词>`：
 *    查询词组合无收录价值（同 /videos?q=、/search?q= 口径）；
 *  - /auth/signin「注册新账号」→ `/auth/signup?callbackUrl=<回跳>`：
 *    与 #1597 已补的 signup→signin 反向对称，callbackUrl 组合无限；
 *  - 插件详情「手动发版本」→ `/marketplace/publish?from=<slug>`：
 *    发布页参数变体不该吃详情页内链权重。
 * href/可见文字/点击行为不变，只加 rel="nofollow"。
 * 源码断言模式照 brief-search-link-nofollow-guard.test.ts。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

/** 取含指定 href 的 <Link ...> 开标签块（href 前后各截一段，防跨锚点误判）。 */
function linkBlockAround(src: string, href: string): string {
  const at = src.indexOf(href)
  expect(at, `href not found: ${href}`).toBeGreaterThan(-1)
  const start = src.lastIndexOf('<Link', at)
  const end = src.indexOf('>', at)
  return src.slice(start, end + 1)
}

describe('参数组合内链 nofollow 六批守卫', () => {
  it('/scenes/[id] 首页场景参数链带 nofollow', () => {
    const src = read('src/app/scenes/[id]/page.tsx')
    const block = linkBlockAround(src, 'href={`/?scene=${encodeURIComponent(scene.id)}#ai-finder`}')
    expect(block).toContain('rel="nofollow"')
    expect(src).toContain('用 AI 按这个场景找站')
  })

  it('/search 插件结果链带 nofollow', () => {
    const src = read('src/app/search/search-results-support.tsx')
    const block = linkBlockAround(src, 'href={`/marketplace?q=${encodeURIComponent(q)}`}')
    expect(block).toContain('rel="nofollow"')
    expect(src).toContain('查看全部插件结果')
  })

  it('/auth/signin 注册链带 nofollow（callbackUrl 组合）', () => {
    const src = read('src/app/auth/signin/page.tsx')
    const block = linkBlockAround(
      src,
      'href={`/auth/signup?callbackUrl=${encodeURIComponent(callbackUrl)}`}',
    )
    expect(block).toContain('rel="nofollow"')
    expect(src).toContain('注册新账号')
  })

  it('插件详情手动发版本链带 nofollow', () => {
    const src = read('src/app/marketplace/[slug]/plugin-detail-view.tsx')
    const block = linkBlockAround(
      src,
      'href={`/marketplace/publish?from=${encodeURIComponent(plugin.slug)}`}',
    )
    expect(block).toContain('rel="nofollow"')
    expect(src).toContain('手动发版本')
  })
})
