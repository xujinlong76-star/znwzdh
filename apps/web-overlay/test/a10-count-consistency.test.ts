import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { homeMetaDescription } from '@/lib/seo/site-description'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

/**
 * A-10 守卫（2026-12-11 全站深扫）：计数口径统一——
 * 1) 首页 meta 不得出现「精选数 > 收录数」的字面矛盾；
 * 2) 目录带胶囊计数走中枢 active 口径（与分类页同源），不再用导航树
 *    口径覆盖（同名分类首页 182 vs 分类页 177 的漂移根因）。
 *    2026-12-29 起侧栏/快捷条/区块头同读中枢 Map（见 category-count-unification）。
 */
describe('A-10 计数口径', () => {
  it('meta：精选大于收录时不拼子集措辞', () => {
    const desc = homeMetaDescription({
      brand: '58q8',
      rawDescription: '',
      totalCollected: 6640,
      curatedNavigable: 6676,
      rootCount: 19,
    })
    expect(desc).toContain('6640')
    expect(desc).not.toContain('精选 6676')
  })

  it('meta：精选小于收录时可拼「其中精选」', () => {
    const desc = homeMetaDescription({
      brand: '58q8',
      rawDescription: '',
      totalCollected: 6640,
      curatedNavigable: 1200,
      rootCount: 19,
    })
    expect(desc).toContain('其中精选 1200')
  })

  it('目录胶囊计数走中枢 active 口径（hubCounts 优先于树口径）', () => {
    const src = read('src/components/navigation-content.tsx')
    expect(src).toContain('pillCounts')
    expect(src).not.toContain('counts={treeSiteCounts}')
  })
})
