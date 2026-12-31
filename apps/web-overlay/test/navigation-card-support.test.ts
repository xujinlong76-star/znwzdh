import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * navigation-card 棘轮真提取守卫（#844，2026-12-25 fixall）。
 *
 * navigation-card.tsx 实测 1707 行、基线 1704（+3 回增违规）：
 * FailingOnlyToggle 与 ALL_SITES_ACCESSIBLE_EMPTY_TEXT 原样移入
 * navigation-card-support.tsx，navigation-card.tsx 以 re-export
 * 保原导入面（navigation-card-health.test.ts 等导入方不变），
 * 基线同步收紧到新实际行数。本守卫钉三件事：提取件在 support、
 * 原文件只剩 re-export 不回潮、基线与实际行数一致且不高于旧基线。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, '/')
    return s.includes('/web-overlay/') || s.endsWith('/web-overlay')
  }
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录（候选：' + candidates.join(' | ') + '）')
  return hit
}

const ROOT = overlayRoot()

function componentFile(rel: string): string {
  const full = join(ROOT, 'src', 'components', ...rel.split('/'))
  return existsSync(full) ? readFileSync(full, 'utf8') : ''
}

/** 行数口径与 scripts/check-file-line-ratchet.mjs 一致（wc -l）。 */
function countLines(text: string): number {
  if (text === '') return 0
  const parts = text.split('\n')
  return text.endsWith('\n') ? parts.length - 1 : parts.length
}

describe('navigation-card support 真提取守卫（#844）', () => {
  it('FailingOnlyToggle 与空态文案在 support 模块', () => {
    const support = componentFile('navigation-card-support.tsx')
    expect(support, 'navigation-card-support.tsx 不存在').not.toBe('')
    expect(support).toContain('export function FailingOnlyToggle')
    expect(support).toContain(
      "export const ALL_SITES_ACCESSIBLE_EMPTY_TEXT = '全部站点均可访问'",
    )
    expect(support).toContain('role="switch"')
    expect(support).toContain('aria-label="只看失效站点"')
  })

  it('navigation-card.tsx 只 re-export、不回潮定义', () => {
    const card = componentFile('navigation-card.tsx')
    expect(card, 'navigation-card.tsx 不存在').not.toBe('')
    expect(card).toContain(
      "export { ALL_SITES_ACCESSIBLE_EMPTY_TEXT, FailingOnlyToggle } from '@/components/navigation-card-support'",
    )
    expect(card).not.toContain('export function FailingOnlyToggle')
    expect(card).not.toContain("ALL_SITES_ACCESSIBLE_EMPTY_TEXT = '全部站点均可访问'")
  })

  it('棘轮基线与 navigation-card.tsx 实际行数一致且已收紧', () => {
    const card = componentFile('navigation-card.tsx')
    const baselinePath = resolve(ROOT, '..', '..', 'scripts', 'file-line-ratchet-baseline.json')
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as {
      files: Record<string, { lines: number }>
    }
    const entry = baseline.files['apps/web-overlay/src/components/navigation-card.tsx']
    expect(entry, '基线缺 navigation-card.tsx 条目').toBeTruthy()
    expect(entry.lines).toBe(countLines(card))
    expect(entry.lines).toBeLessThan(1704)
  })
})
