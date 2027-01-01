/**
 * /pack 链接包 UGC 外链 rel 守卫（fixall 2026-12-24 20:17，#844）。
 *
 * 包内容全来自分享链接 hash（他人自填标题/URL），页面 robots 为
 * noindex,follow——爬虫仍跟随出站链。此前 rel 仅 noopener noreferrer，
 * 与 marketplace/pub 作者自填外链的 ugc nofollow 口径不一致（#1530）。
 * 本守卫锁 pack/page.tsx 的出站锚点 rel 必须含 ugc 与 nofollow，
 * 且不得退回裸 noopener noreferrer。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('/pack UGC 外链 rel 守卫', () => {
  it('出站锚点 rel 含 ugc nofollow 且保留 noopener noreferrer', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'app', 'pack', 'page.tsx'), 'utf8')
    // 锚点：确实读到了出站链接组件，防文件改名后静默绿
    expect(src).toContain('SiteOutboundLink')
    const rels = [...src.matchAll(/rel="([^"]+)"/g)].map((m) => m[1])
    expect(rels.length).toBeGreaterThan(0)
    for (const rel of rels) {
      const tokens = rel.split(/\s+/)
      expect(tokens).toContain('ugc')
      expect(tokens).toContain('nofollow')
      expect(tokens).toContain('noopener')
      expect(tokens).toContain('noreferrer')
    }
  })
})
