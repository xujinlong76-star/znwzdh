import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /collections/[slug] 收录口径（#844）：索引页明示空专题不上公开列表、
 * 不给空壳详情页背书；详情页成功分支必须同口径——sites 全量清单为空
 * 时 noindex,follow，外链/内链直达的空合集不进索引，补站后标记自动
 * 消失。非空合集保持可索引、canonical 不变。静默回归（少判空态）
 * 运行时不报错，故读源码锁住。
 */
describe('/collections/[slug] 空合集 noindex', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/collections/[slug]/page.tsx', import.meta.url)),
    'utf8',
  )
  const metadata = page.slice(
    page.indexOf('export async function generateMetadata'),
    page.indexOf('export default async function CollectionDetailPage'),
  )

  it('成功分支以 sites 全量清单判空（与正文同源，非截断列表）', () => {
    expect(metadata).toContain('(probe.data.sites ?? []).length === 0')
  })

  it('空合集下发 noindex,follow', () => {
    expect(metadata).toMatch(
      /isEmptyCollection \? \{ robots: \{ index: false, follow: true \} \} : \{\}/,
    )
  })

  it('canonical 仍自指合集详情路径', () => {
    expect(metadata).toContain('alternates: { canonical }')
  })

  it('空合集正文 BreadcrumbList/ItemList JSON-LD 同步关闭（与 metadata 同公式）', () => {
    const body = page.slice(page.indexOf('export default async function CollectionDetailPage'))
    expect(body).toContain('const indexable = ok && sites.length > 0')
    expect(body).toContain('jsonLd={indexable}')
    expect(body).toContain('{origin && indexable ? (')
    expect(body).not.toContain('jsonLd={ok}')
    expect(body).not.toContain('{origin && ok ? (')
  })
})
