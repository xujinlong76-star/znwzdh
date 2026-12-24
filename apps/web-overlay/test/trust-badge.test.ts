/**
 * 卡片信任徽标前端守卫（2026-12-24，㉚ §4 ⑤⑥ + 单源呈现）：
 *  - 客户端只渲染服务端 trustBadges，不重算口径：无服务端徽标（含只有
 *    health/popularity 原始信号、freshness 缺失）一律零徽标；
 *  - 防御纵深：未知 kind、无 evidence、T6 弱排名标签一律丢弃（禁冒充）；
 *  - ⑤ 筛选竞态：信号未 ready（loading/error/idle）时「有信任依据」筛选
 *    不得判定为空列表（G01 回归）；
 *  - ⑥ 徽标呈现层不写 aggregateRating/假评分。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { cardTrustBadges, isTrustFilterSettled } from '../src/lib/trust-badge'

describe('服务端单源呈现（不重算）', () => {
  it('无服务端徽标零输出：undefined/null/空/畸形', () => {
    expect(cardTrustBadges(undefined)).toEqual([])
    expect(cardTrustBadges(null)).toEqual([])
    expect(cardTrustBadges([])).toEqual([])
    expect(cardTrustBadges('x' as never)).toEqual([])
    expect(cardTrustBadges([{ kind: 'health_stable' } as never])).toEqual([])
  })
  it('只收卡面三类，health_fresh/favorites 不上卡', () => {
    const out = cardTrustBadges([
      { kind: 'health_fresh', label: '近期巡检可达', evidence: 'lastCheckedAt=x' },
      { kind: 'health_stable', label: '巡检稳定', evidence: 'checks=10 okRate=1' },
      { kind: 'verified_facts', label: '2 项事实已核验', evidence: 'pricing,platforms' },
      { kind: 'popularity', label: '全球网站排名 Top 1千 档', evidence: 'dataDate=2026-12-24' },
      { kind: 'favorites', label: '7 位用户收藏', evidence: 'favorites table count' },
    ])
    expect(out.map((b) => b.kind)).toEqual(['health_stable', 'verified_facts', 'popularity'])
    // popularity 卡面短标签（呈现层缩写，不改口径）
    expect(out[2].label).toBe('Top 1千 档')
    expect(out.every((b) => b.title.length > 0)).toBe(true)
  })
  it('T6 弱排名标签防御丢弃（禁冒充）', () => {
    expect(cardTrustBadges([
      { kind: 'popularity', label: '全球网站排名 100万名外', evidence: 'dataDate=2026-12-24' },
    ])).toEqual([])
  })
})

describe('⑤ 筛选竞态 G01', () => {
  it('仅 ready 可判定筛选结果，loading/error/idle 不现空列表判定', () => {
    expect(isTrustFilterSettled('ready')).toBe(true)
    expect(isTrustFilterSettled('loading')).toBe(false)
    expect(isTrustFilterSettled('error')).toBe(false)
    expect(isTrustFilterSettled('idle')).toBe(false)
  })
})

describe('⑥ 无 aggregateRating', () => {
  it('徽标 lib 与卡面呈现组件不含 aggregateRating/ratingValue', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    for (const rel of ['../src/lib/trust-badge.ts', '../src/components/site-signal-meta.tsx']) {
      const src = readFileSync(join(here, rel), 'utf8')
      expect(src).not.toContain('aggregateRating')
      expect(src).not.toContain('ratingValue')
    }
  })
})
