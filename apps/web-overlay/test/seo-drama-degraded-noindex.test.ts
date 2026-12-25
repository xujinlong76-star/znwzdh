import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /drama 收录口径（#844）：本页在 sitemap 静态清单内。getDramaData
 * 在中枢导航结构漂移且构建期基线亦收集不到观众入口时返回空
 * audience 集合；此前 generateMetadata 不判空，空壳仍下发可索引
 * metadata 与「0 个平台」描述，正文 Breadcrumbs 仍输出
 * BreadcrumbList（ItemList 已有空榜门控，唯独这两处漏网）。
 * /scenes、/tags、/category、/hot 空壳均已 noindex 并关闭结构化
 * 数据，/drama 同口径补齐：空→noindex,follow + 关闭面包屑 LD；
 * 正常非空保持可索引、canonical 不变。静默回归运行时不报错，
 * 故读源码锁住（仿 seo-scenes-degraded-noindex）。
 */
describe('/drama 空观众入口降级壳 noindex', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/drama/page.tsx', import.meta.url)),
    'utf8',
  )
  const metadata = page.slice(
    page.indexOf('export async function generateMetadata'),
    page.indexOf('export default async function DramaPage'),
  )
  const body = page.slice(page.indexOf('export default async function DramaPage'))

  it('metadata 以观众入口计数判空（与描述/ItemList 同口径）', () => {
    expect(metadata).toContain(
      'const audienceCount = sites.filter((s) => s.group !== "creators").length',
    )
    expect(metadata).toContain('audienceCount === 0')
  })

  it('降级分支下发 noindex,follow 且全页仅此一处', () => {
    expect(metadata).toContain('robots: { index: false, follow: true }')
    expect(page.split('index: false')).toHaveLength(2)
  })

  it('正文空观众入口关闭面包屑 BreadcrumbList，ItemList 门控不变', () => {
    expect(body).toContain('jsonLd={audienceSites.length > 0}')
    expect(body).toContain('origin && audienceSites.length > 0')
  })

  it('canonical 不变，正常分支仍走计数描述', () => {
    expect(metadata).toContain('alternates: { canonical: "/drama" }')
    expect(metadata).toContain('${audienceCount} 个平台')
  })

  it('本页确在 sitemap 静态清单内（降级口径的前提）', () => {
    const entries = readFileSync(
      fileURLToPath(new URL('../src/lib/seo/sitemap-entries.ts', import.meta.url)),
      'utf8',
    )
    expect(entries).toContain("'/drama',")
  })
})
