import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /pub/compare/[slug] 收录口径（#844）：failed 降级壳已有
 * noindex,follow，但 ok 态此前以原始 snapshot.items.length 计数
 * 且不下 robots。正文 items 经 normalizeComparisonItem 归一过滤，
 * 快照条目全部失效/畸形时只剩 EmptyState 空态，薄页仍可索引，
 * 描述还报原始条数、与正文「共 0 个站点」矛盾。归一后 0 站点
 * 必须与降级壳同口径 noindex,follow，站点数与正文同口径；有
 * 站点保持可索引、canonical 不变。静默回归运行时不报错，故读
 * 源码锁住（仿 seo-pub-empty-noindex）。
 */
describe('/pub/compare/[slug] ok 态归一后空清单 noindex', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/pub/compare/[slug]/page.tsx', import.meta.url)),
    'utf8',
  )
  const metadata = page.slice(
    page.indexOf('export async function generateMetadata'),
    page.indexOf('function FrozenCellValue'),
  )

  it('ok 态 count 以归一后条目计、count===0 下 noindex,follow', () => {
    expect(metadata).toContain('.map((item) => normalizeComparisonItem(item))')
    expect(metadata).toContain('.filter((item) => item !== null).length')
    expect(metadata).not.toContain('const count = probe.data.snapshot.items.length')
    expect(metadata).toContain(
      '...(count === 0 ? { robots: { index: false, follow: true } } : {}),',
    )
  })

  it('failed 降级壳 noindex 口径不回退', () => {
    expect(metadata).toContain("if (probe.status === 'failed')")
    expect(metadata).toContain('robots: { index: false, follow: true }')
  })

  it('0 站点正文 BreadcrumbList JSON-LD 同步关闭（与 metadata 同公式）', () => {
    const body = page.slice(page.indexOf('export default async function CompareSharePage'))
    expect(body).toContain('const indexable = ok && items.length > 0')
    expect(body).toContain('jsonLd={indexable}')
    expect(body).not.toContain('jsonLd={ok}')
  })

  it('canonical 与分享卡不变', () => {
    expect(metadata).toContain('alternates: { canonical }')
    expect(metadata).toContain(
      '...(await pageShareMetadata({ url: canonical, title, description }))',
    )
  })
})
