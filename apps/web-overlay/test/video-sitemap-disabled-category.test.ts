import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 视频 sitemap 停用分类守卫（2026-12-28 fixall 立）。
 *
 * 缺陷：loadEnrichedVideoItems 遍历全部 cat/sub 不查 enabled，条目级
 * isVideoSitemapIndexable 也不知分类层——后台停用整类视频后，
 * /videos/sitemap.xml 仍提交其全部视频，与 video-count /
 * data-loader filterNavigationData 的可见口径（停用整族剔除）打架，
 * 下架意图在 SEO 面失效。守卫钉住分类与子分类两层 continue 在
 * items.push 之前。详情页同型（matchInCategory 不查分类 enabled）
 * 因与 #1572 同文件留挂账，不在本守卫范围。
 */
const SRC = join(import.meta.dirname, '..', 'src')

describe('lib/video-sitemap-server.ts 停用分类整族剔除', () => {
  const code = readFileSync(join(SRC, 'lib/video-sitemap-server.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')

  it('分类与子分类 enabled===false 都 continue，且在收集条目之前', () => {
    const catAt = code.indexOf('if (cat.enabled === false) continue')
    const subAt = code.indexOf('if (sub.enabled === false) continue')
    const pushAt = code.indexOf('items.push(')
    expect(catAt).toBeGreaterThanOrEqual(0)
    expect(subAt).toBeGreaterThan(catAt)
    expect(pushAt).toBeGreaterThan(catAt)
  })
})
