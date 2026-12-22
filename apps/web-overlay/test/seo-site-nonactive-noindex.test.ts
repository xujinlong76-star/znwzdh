import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /site/[id] 收录口径（#844）：sitemap 只收 status=active、相关站点只链
 * active，但详情页成功分支此前不看 status——pending（未审核）/archived
 * （已归档）详情外链直达即可被索引。两态必须 noindex,follow，回到
 * active 后标记自动消失；broken 有平替承接价值、口径待拍板，不在本
 * 守卫内。静默回归运行时不报错，故读源码锁住。
 */
describe('/site/[id] pending/archived noindex', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/site/[id]/page.tsx', import.meta.url)),
    'utf8',
  )
  const metadata = page.slice(
    page.indexOf('export async function generateMetadata'),
    page.indexOf('export default async function SiteDetailPage'),
  )

  it('成功分支按 pending/archived 判定不可索引（不含 broken/active）', () => {
    expect(metadata).toContain(
      "site.status === 'pending' || site.status === 'archived'",
    )
    expect(metadata).not.toContain("site.status === 'broken'")
    expect(metadata).not.toContain("site.status === 'active'")
  })

  it('不可索引态下发 noindex,follow', () => {
    expect(metadata).toMatch(
      /isNonIndexableStatus \? \{ robots: \{ index: false, follow: true \} \} : \{\}/,
    )
  })

  it('canonical 仍自指站点详情路径', () => {
    expect(metadata).toContain('alternates: { canonical }')
  })
})
