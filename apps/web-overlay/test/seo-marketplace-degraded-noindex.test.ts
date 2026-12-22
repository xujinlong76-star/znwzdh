import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /marketplace 默认视图收录口径（#844）：本页在 sitemap 静态清单内，
 * 中枢取数失败或目录为空时页面只剩空壳，metadata 必须同源判定并
 * 下发 noindex,follow（与 /sites、/brief、/scenes、/videos 降级口径
 * 一致）；筛选视图本就 noindex 且不额外取数；正常目录保持可索引、
 * canonical 不变。静默回归（metadata 不再取数）运行时不报错，故读
 * 源码锁住。
 */
describe('/marketplace 默认视图降级壳 noindex', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/marketplace/page.tsx', import.meta.url)),
    'utf8',
  )
  const metadata = page.slice(
    page.indexOf('export async function generateMetadata'),
    page.indexOf('export default function MarketplacePage'),
  )

  it('metadata 与正文同源取数（同 query + 60s Data Cache）', () => {
    expect(metadata).toContain(
      '`/api/plugins?sort=${DEFAULT_MARKETPLACE_SORT}&limit=${MARKET_LIST_PAGE_SIZE}`',
    )
    expect(metadata).toContain('hubGet<HubPluginsResponse>(')
  })

  it('筛选视图不额外取数（本就 noindex）', () => {
    expect(metadata).toContain('const degraded = filtered')
  })

  it('失败或空目录判降级（非空不误杀）', () => {
    expect(metadata).toContain('list === null || list.items.length === 0')
  })

  it('降级分支下发 noindex,follow，正常分支不带 index:false', () => {
    expect(metadata).toMatch(
      /\.\.\.\(filtered \|\| degraded \? \{ robots: \{ index: false, follow: true \} \} : \{\}\)/,
    )
  })

  it('canonical 仍走同一套归一化', () => {
    expect(metadata).toContain('alternates: { canonical }')
    expect(metadata).toContain('buildMarketplaceQuery({ ...state, starred: false })')
  })
})
