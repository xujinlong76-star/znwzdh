/**
 * fixall 2026-12-22 06:17 守卫：/brief 聚合外链 rel 口径。
 *
 * /brief 是机器聚合热榜（六源抓取），标题直达链大量指向搜索结果页，
 * 不是编辑背书；站内统一口径 externalLinkRelAttr 默认档即
 * `nofollow noopener noreferrer`。此前 brief 三文件硬编码
 * `rel="noopener noreferrer"` 绕过口径，256 条外链全 dofollow。
 * 本守卫钉住：brief 三文件所有 target=_blank 锚点的 rel 必须同时含
 * nofollow + noopener + noreferrer，且扫描面不得缩水。
 * 文本结构断言，与 W494（site-outbound-rel-guard）同口径。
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
const BRIEF_FILES = [
  'src/app/brief/page.tsx',
  'src/app/brief/brief-watch.tsx',
  'src/app/brief/brief-timeline.tsx',
]

describe('brief 聚合外链 rel 口径（nofollow + opener 保护）', () => {
  it('三文件所有 target=_blank 锚点 rel 含 nofollow/noopener/noreferrer', () => {
    const violations: string[] = []
    let anchors = 0
    for (const rel of BRIEF_FILES) {
      const text = readFileSync(join(ROOT, rel), 'utf8')
      for (const tag of text.matchAll(/<a\b[^>]*>/gs)) {
        const open = tag[0]
        if (!open.includes('target="_blank"')) continue
        anchors++
        const relAttr = open.match(/rel="([^"]*)"/)?.[1] ?? ''
        for (const word of ['nofollow', 'noopener', 'noreferrer']) {
          if (!relAttr.includes(word)) {
            violations.push(`${rel}: rel="${relAttr}" 缺 ${word}`)
          }
        }
      }
    }
    expect(anchors, 'brief 外链锚点数（防扫描面缩水）').toBeGreaterThanOrEqual(9)
    expect(violations).toEqual([])
  })
})
