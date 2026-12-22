import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /scenes 收录口径（#844）：本页在 sitemap 静态清单内。loadScenes 在
 * 中枢返回空数组、或条目全被 normalize 过滤时返回 [] 而非 null；
 * 此前 metadata 只判 !scenes，空清单仍下发可索引 metadata、0 计数
 * 描述与 numberOfItems=0 的 JSON-LD。空数组必须与取数失败同口径
 * 降级：noindex,follow + 正文说明壳 + 关闭结构化数据；正常非空
 * 清单保持可索引、canonical 不变。静默回归运行时不报错，故读
 * 源码锁住（仿 seo-sites-degraded-noindex）。
 */
describe('/scenes 空清单降级壳 noindex', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/scenes/page.tsx', import.meta.url)),
    'utf8',
  )
  const metadata = page.slice(
    page.indexOf('export async function generateMetadata'),
    page.indexOf('export default async function ScenesIndexPage'),
  )
  const body = page.slice(page.indexOf('export default async function ScenesIndexPage'))

  it('metadata 把空数组与取数失败同判降级', () => {
    expect(metadata).toContain('if (!scenes || scenes.length === 0)')
  })

  it('降级分支下发 noindex,follow 且全页仅此一处', () => {
    expect(metadata).toContain('robots: { index: false, follow: true }')
    expect(page.split('index: false')).toHaveLength(2)
  })

  it('正文空清单走说明壳、关闭面包屑与 ItemList 结构化数据', () => {
    expect(body).toContain('const hasScenes = scenes !== null && scenes.length > 0')
    expect(body).toContain('jsonLd={hasScenes}')
    expect(body).toContain('{origin && scenes && scenes.length > 0 ? (')
    expect(body).toContain('{scenes && scenes.length > 0 ? (')
  })

  it('canonical 不变，正常分支仍走计数描述', () => {
    expect(metadata).toContain('alternates: { canonical: CANONICAL }')
    expect(metadata).toContain('scenesIndexDescription({')
  })

  it('本页确在 sitemap 静态清单内（降级口径的前提）', () => {
    const entries = readFileSync(
      fileURLToPath(new URL('../src/lib/seo/sitemap-entries.ts', import.meta.url)),
      'utf8',
    )
    expect(entries).toContain("'/scenes',")
  })
})
