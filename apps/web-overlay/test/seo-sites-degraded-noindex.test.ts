import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /sites 第 1 页收录口径（#844）：本页在 sitemap 静态清单内，
 * loadSitesPage 取数失败或目录为空时页面只剩空壳，metadata 必须
 * 同源判定并下发 noindex,follow（与 /brief、/scenes、/videos 及
 * #873 列表页降级口径一致）；正常目录保持可索引、canonical 不变。
 * 静默回归（metadata 不再取数）运行时不报错，故读源码锁住。
 */
describe('/sites 第 1 页降级壳 noindex', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/sites/page.tsx', import.meta.url)),
    'utf8',
  )
  const metadata = page.slice(
    page.indexOf('export async function generateMetadata'),
    page.indexOf('export default async function SitesDirectoryPage'),
  )

  it('metadata 与页面同源取数（connection 先行 + loadSitesPage）', () => {
    expect(metadata).toContain('await connection()')
    expect(metadata).toContain('await loadSitesPage()')
  })

  it('失败或空目录判降级（truncated 非空不误杀）', () => {
    expect(metadata).toContain('data.failed || data.all.length === 0')
  })

  it('降级分支下发 noindex,follow，正常分支不带 index:false', () => {
    expect(metadata).toMatch(
      /\.\.\.\(degraded \? \{ robots: \{ index: false, follow: true \} \} : \{\}\)/,
    )
  })

  it('canonical 仍自指第 1 页', () => {
    expect(metadata).toContain('alternates: { canonical }')
    expect(metadata).toContain('sitesPageHref(1)')
  })
})
