import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /marketplace/categories 收录口径守卫（#844）。
 *
 * 各 kind 总数全为 0 = 已证空目录（卡片只剩「暂无插件」、主题入口点开即空），
 * 必须 noindex,follow；总数取不到（hub 降级、静态入口仍在）未证空，保持可
 * 索引不误杀；正常态 canonical 不变。与 /videos、/sites 降级壳同口径。
 * 这是「读源码才能发现」的静默回归：robots 少一行或条件写反，运行时不报错。
 */
describe('/marketplace/categories 空目录收录口径', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/marketplace/categories/page.tsx', import.meta.url)),
    'utf8',
  )

  it('全空才 noindex,follow，且只此一处 index:false', () => {
    expect(page).toContain(
      'const allEmpty = totals !== null && [...totals.values()].every((total) => total === 0)',
    )
    expect(page).toContain('...(allEmpty ? { robots: { index: false, follow: true } } : {})')
    expect(page.match(/index: false/g)).toHaveLength(1)
  })

  it('canonical 不变，generateMetadata 与页面共用 cache 去重的取数', () => {
    expect(page).toContain('alternates: { canonical: MARKETPLACE_CATEGORIES_PATH }')
    expect(page).toContain('const loadKindTotals = cache(async ()')
  })
})
