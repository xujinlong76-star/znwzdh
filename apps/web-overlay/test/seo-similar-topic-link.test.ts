import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { similarTopicHref } from '../src/lib/similar-helpers'

/**
 * /similar/[domain] 平替长尾页孤儿修复守卫（#844，fixall 2026-12-21 04:17 周期）。
 *
 * 背景：该族页面可索引、canonical 自指，但 sitemap 只收枢纽 /similar，
 * 全仓唯一详情链在客户端 fetch 组件内（枢纽页未传 initialSuggestions），
 * SSR 内链为零——搜索引擎无发现路径。
 *
 * 口径：站点详情页（已在 sitemap、SSR 直出）挂一条链向本站
 * /similar/<domain> 的内链，锚文本带站名任务词；目标带路径段时不渲染，
 * 与枢纽页「专题页」链同口径，避免拼出零命中 noindex 死链。
 */
describe('/similar/[domain] 详情页内链', () => {
  it('纯域名目标拼专题页路径（去 www、去协议、编码）', () => {
    expect(similarTopicHref('https://www.chatgpt.com/')).toBe('/similar/chatgpt.com')
    expect(similarTopicHref('https://claude.ai')).toBe('/similar/claude.ai')
    expect(similarTopicHref('midjourney.com')).toBe('/similar/midjourney.com')
    expect(similarTopicHref('https://www.example.com/zh')).toBe('/similar/example.com')
  })

  it('带路径段或无域名形态返回 null（不渲染死链）', () => {
    expect(similarTopicHref('https://example.com/tools/ai')).toBeNull()
    expect(similarTopicHref('')).toBeNull()
    expect(similarTopicHref('not a url')).toBeNull()
  })

  it('详情页 SSR 区挂内链且锚文本带站名任务词', () => {
    const view = readFileSync(
      fileURLToPath(new URL('../src/components/site-detail-view.tsx', import.meta.url)),
      'utf8',
    )
    expect(view).toContain('similarTopicHref(site.url)')
    expect(view).toContain('href={similarHref}')
    expect(view).toContain('{site.title} 平替与相似网站')
  })
})
