import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /brief 收录口径（#844）：正文已把超 48 小时新鲜窗口的简报标为
 * 「最近一期存档、不冒充今日」，metadata 必须同口径——过期或
 * hotPicks/newSites 双空时 noindex,follow，不得以「今天值得看的」
 * 标题进索引；新鲜且有内容保持可索引、canonical 不变。
 * 静默回归（少判一个条件）运行时不报错，故读源码锁住。
 */
describe('/brief 过期/空简报 noindex', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/brief/page.tsx', import.meta.url)),
    'utf8',
  )
  const metadata = page.slice(
    page.indexOf('export async function generateMetadata'),
    page.indexOf('function HotRow'),
  )

  it('metadata 以 isBriefFresh 判过期，与正文存档口径同源', () => {
    expect(metadata).toContain('!isBriefFresh(brief.date)')
  })

  it('双空简报同降级分支（hotPicks 与 newSites 皆空）', () => {
    expect(metadata).toContain('brief.hotPicks.length === 0 && brief.newSites.length === 0')
  })

  it('降级分支下发 noindex,follow 且 canonical 仍自指 /brief', () => {
    expect(metadata).toMatch(/robots:\s*\{\s*index:\s*false,\s*follow:\s*true\s*\}/)
    expect(metadata).toContain("alternates: { canonical: '/brief' }")
  })

  it('新鲜分支不带 index:false（保持可索引）', () => {
    const freshBranch = metadata.slice(metadata.indexOf('const description = briefMetaDescription'))
    expect(freshBranch).not.toMatch(/index:\s*false/)
  })
})
