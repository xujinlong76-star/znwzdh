/**
 * 守卫：短剧聚合外链 rel 含 nofollow（#844，fixall 2026-12-24 20:47）。
 *
 * 聚合 playUrl/externalUrl 是第三方播放/榜单目标，不是编辑部收录站点
 * 直达：与 brief-watch 同类聚合播放链口径一致，rel 必须含
 * nofollow noopener noreferrer。SiteOutboundLink（编辑部站点直达）
 * 口径不动，本守卫只锁普通 <a target="_blank"> 聚合链。
 * 文本结构断言（同 site-outbound-rel-guard 口径），两棵树都能跑。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find(
    (p) => p.replace(/\\/g, '/').endsWith('/web-overlay') && existsSync(p),
  )
  if (!hit) throw new Error(`无法定位 web-overlay 根目录（候选：${candidates.join(' | ')}）`)
  return hit
}

const ROOT = overlayRoot()
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

const FILES = [
  'src/components/drama-rankings-section.tsx',
  'src/components/drama-content.tsx',
  'src/components/home-today-zone.tsx',
  'src/components/home-drama-cinema.tsx',
]

describe('短剧聚合外链 nofollow 守卫', () => {
  it('普通 <a target=_blank> 聚合链 rel 含 nofollow，不留裸 noopener', () => {
    for (const f of FILES) {
      const text = src(f)
      const bare = text.match(/target="_blank"\s*\n\s*rel="noopener noreferrer"/g) ?? []
      expect(bare, `${f} 仍有聚合外链缺 nofollow`).toHaveLength(0)
      expect(text, `${f} 应含 nofollow 聚合链`).toContain(
        'rel="nofollow noopener noreferrer"',
      )
    }
  })
})
