/**
 * Wave C 第 16 项守卫：分类页同一标签不得既是筛选按钮、又是相关标签链接。
 *
 * 根因：category-board.tsx 用同一份 topTags（本页站点前 5 高频标签）喂了两处——
 * FilterBar 的「标签精选（本页）」按钮与底部「相关标签」链接；实测 3/3 分类页
 * 两处标签集合逐字相同，只差按钮带计数后缀（见 data/c16/c16-probe.json）。
 * 修法：底部只放排名 6–10 的次高频标签（relatedTags），仍做 /tags 导航；
 * 本页不同标签不足 6 个时整段不渲染。P1-⑩ 既有定夺不变：底部只做 /tags 导航、
 * 不贴本页计数（见 category-count-lead.test.ts）。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 同时支持从 apps/web-overlay/test 与 apps/web/test（镜像副本）运行 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('C16 分类页标签去重：按钮与链接不得是同一批标签', () => {
  it('底部相关标签用排名 6–10 的 relatedTags，不再渲染 topTags', () => {
    const src = overlayFile('src/app/category/[slug]/category-board.tsx')
    expect(src).toContain('const relatedTags = rankedTags.slice(TAG_LINKS, TAG_LINKS * 2)')
    expect(src).toContain('{relatedTags.length > 0 ? (')
    expect(src).toContain('{relatedTags.map((tag) => (')
    expect(src).not.toContain('{topTags.map(([tag]) => (')
  })

  it('底部仍做 /tags 导航（P1-⑩ 既有定夺不变）', () => {
    const src = overlayFile('src/app/category/[slug]/category-board.tsx')
    expect(src).toContain('tagSlug(tag)')
    expect(src).toContain('`/tags/${encodeURIComponent(tagSlug(tag))}`')
  })

  it('FilterBar 仍接 topTags 做标签精选按钮', () => {
    const src = overlayFile('src/app/category/[slug]/category-board.tsx')
    expect(src).toContain('topTags={topTags}')
    const bar = overlayFile('src/components/category-site-filter-bar.tsx')
    expect(bar).toContain('标签精选（本页）')
  })
})
