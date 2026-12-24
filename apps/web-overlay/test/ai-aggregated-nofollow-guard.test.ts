/**
 * 守卫：AI 生成/聚合推荐外链 rel 含 nofollow（#844，fixall 2026-12-24 21:17）。
 *
 * architecture-recipe-card 的推荐/平替、ai-copilot 模型输出 Markdown
 * 外链、ai-finder 的第三方 AI 搜索入口都不是编辑部收录站点直达：
 * 与短剧聚合链（drama-aggregated-nofollow-guard）口径一致，rel 必须含
 * nofollow noopener noreferrer。SiteOutboundLink（编辑部直达）、
 * site-decision-kit 官方来源引用、copilot 站内收录引用口径不动，
 * 本守卫只锁上述三文件。文本结构断言，两棵树都能跑。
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

describe('AI 生成/聚合推荐外链 nofollow 守卫', () => {
  it('architecture-recipe-card 推荐+平替两处 rel 含 nofollow，不留裸 noreferrer', () => {
    const text = src('src/components/architecture-recipe-card.tsx')
    expect(text.match(/rel="noreferrer"/g) ?? []).toHaveLength(0)
    expect(text.match(/rel="nofollow noopener noreferrer"/g) ?? []).toHaveLength(2)
  })

  it('ai-finder 第三方 AI 搜索入口 rel 含 nofollow', () => {
    const text = src('src/components/ai/ai-finder-panel.tsx')
    expect(text).toContain('href="https://so.qq.com"')
    expect(text.match(/rel="nofollow noopener noreferrer"/g) ?? []).toHaveLength(1)
    // 另两处 rel 是 SiteOutboundLink 编辑部直达 props，口径不动
    expect(text.match(/rel="noopener noreferrer"/g) ?? []).toHaveLength(2)
  })

  it('ai-copilot 模型输出 Markdown 外链含 nofollow，站内收录引用口径不动', () => {
    const text = src('src/components/ai/ai-copilot-drawer.tsx')
    expect(text.match(/rel="nofollow noopener noreferrer"/g) ?? []).toHaveLength(1)
    // citations 是站内收录站点引用，保留原 rel 一处
    expect(text.match(/rel="noopener noreferrer"/g) ?? []).toHaveLength(1)
  })
})
