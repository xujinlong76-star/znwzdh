/**
 * fixall 2026-12-24 19:17 守卫：UGC 外链 rel 口径。
 *
 * marketplace 作者档案/插件清单自填链（主页、GitHub、X、捐赠、截图、
 * 网址包站点）与 /pub 发布者收藏外链均为用户生成/策展内容，不是编辑
 * 背书。此前 10 锚点硬编码 `rel="noreferrer noopener"` 全 dofollow，
 * 绕过站内 externalLinkRelAttr 默认档 `nofollow noopener noreferrer`。
 * 本守卫钉住：五文件所有外链锚点（<a target="_blank"> 与
 * SiteOutboundLink 调用点）的 rel 必须同时含
 * ugc + nofollow + noopener + noreferrer，且扫描面不得缩水。
 * 文本结构断言，与 brief-outbound-rel-guard 同口径。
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
const UGC_FILES = [
  'src/app/marketplace/author/[key]/author-plugins-view.tsx',
  'src/app/marketplace/[slug]/plugin-detail-view.tsx',
  'src/app/marketplace/[slug]/detail-tab-panels.tsx',
  'src/app/pub/[slug]/page.tsx',
  'src/app/pub/compare/[slug]/page.tsx',
]

describe('UGC 外链 rel 口径（ugc + nofollow + opener 保护）', () => {
  it('五文件所有外链锚点 rel 含 ugc/nofollow/noopener/noreferrer', () => {
    const violations: string[] = []
    let anchors = 0
    for (const rel of UGC_FILES) {
      const text = readFileSync(join(ROOT, rel), 'utf8')
      const tags = [
        ...text.matchAll(/<a\b[^>]*>/gs),
        ...text.matchAll(/<SiteOutboundLink\b[^>]*>/gs),
      ]
      for (const tag of tags) {
        const open = tag[0]
        const isOutbound =
          open.includes('target="_blank"') || open.startsWith('<SiteOutboundLink')
        if (!isOutbound) continue
        const relAttr = open.match(/rel="([^"]*)"/)?.[1]
        if (relAttr === undefined) continue
        anchors++
        for (const word of ['ugc', 'nofollow', 'noopener', 'noreferrer']) {
          if (!relAttr.split(/\s+/).includes(word)) {
            violations.push(`${rel}: rel="${relAttr}" 缺 ${word}`)
          }
        }
      }
    }
    expect(anchors, 'UGC 外链锚点数（防扫描面缩水）').toBeGreaterThanOrEqual(10)
    expect(violations).toEqual([])
  })
})
