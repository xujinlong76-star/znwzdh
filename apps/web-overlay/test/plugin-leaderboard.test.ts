import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  leaderboardRanks,
  leaderboardSortKey,
  leaderboardTieNote,
  type LeaderboardRow,
} from '../src/lib/plugins/marketplace-filters'
import { auditScoreChipLabel } from '../src/lib/plugins/plugin-audit-label'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

const row = (over: Partial<LeaderboardRow> & { createdAt: number }): LeaderboardRow => ({
  installCount: 0,
  starCount: 0,
  ...over,
})

describe('插件榜单并列名次（Wave C 第 8 项）：1224 制', () => {
  it('安装榜实况形态 [2, 1, 1, 1, 1] → 名次 [1, 2, 2, 2, 2]', () => {
    const rows = [
      row({ installCount: 2, createdAt: 5 }),
      row({ installCount: 1, createdAt: 4 }),
      row({ installCount: 1, createdAt: 3 }),
      row({ installCount: 1, createdAt: 2 }),
      row({ installCount: 1, createdAt: 1 }),
    ]
    expect(leaderboardRanks('popular', rows)).toEqual([1, 2, 2, 2, 2])
    expect(leaderboardTieNote('popular', rows)).toBe('第 2 名 4 个并列')
  })

  it('安装榜全是 1 次并列时全部共享第 1 名并注明与最新发布一致', () => {
    const rows = [4, 3, 2, 1].map((createdAt) => row({ installCount: 1, createdAt }))
    expect(leaderboardRanks('popular', rows)).toEqual([1, 1, 1, 1])
    expect(leaderboardTieNote('popular', rows)).toBe('全部并列（4 个），与最新发布一致')
  })

  it('安装数分化时名次严格 1..N 且不挂注', () => {
    const rows = [5, 3, 1].map((installCount, i) => row({ installCount, createdAt: 3 - i }))
    expect(leaderboardRanks('popular', rows)).toEqual([1, 2, 3])
    expect(leaderboardTieNote('popular', rows)).toBeNull()
  })

  it('安装数相同但星标不同时星标打破并列（与服务端 ORDER BY 同口径）', () => {
    const rows = [row({ installCount: 1, starCount: 3, createdAt: 2 }), row({ installCount: 1, starCount: 0, createdAt: 1 })]
    expect(leaderboardSortKey('popular', rows[0]!)).not.toBe(leaderboardSortKey('popular', rows[1]!))
    expect(leaderboardRanks('popular', rows)).toEqual([1, 2])
  })

  it('口碑榜 0 评价同安装数时并列；有评价者靠贝叶斯分拉开', () => {
    const unreviewed = [row({ installCount: 1, reviewCount: 0, createdAt: 2 }), row({ installCount: 1, reviewCount: 0, createdAt: 1 })]
    expect(leaderboardRanks('rating', unreviewed)).toEqual([1, 1])
    expect(leaderboardTieNote('rating', unreviewed)).toBe('全部并列（2 个），与最新发布一致')
    const mixed = [
      row({ installCount: 1, reviewCount: 5, ratingAvg: 4.8, createdAt: 2 }),
      row({ installCount: 1, reviewCount: 0, ratingAvg: 0, createdAt: 1 }),
    ]
    expect(leaderboardRanks('rating', mixed)).toEqual([1, 2])
  })

  it('口碑榜评价数不同即使均分相同也不并列（贝叶斯先验会拉开）', () => {
    const rows = [
      row({ installCount: 1, reviewCount: 5, ratingAvg: 4.5, createdAt: 2 }),
      row({ installCount: 1, reviewCount: 2, ratingAvg: 4.5, createdAt: 1 }),
    ]
    expect(leaderboardSortKey('rating', rows[0]!)).not.toBe(leaderboardSortKey('rating', rows[1]!))
    expect(leaderboardRanks('rating', rows)).toEqual([1, 2])
  })

  it('新作榜发布时间不同即分化；同发布时间再按创建时间分', () => {
    const rows = [
      row({ publishedAt: 200, createdAt: 200 }),
      row({ publishedAt: 100, createdAt: 100 }),
    ]
    expect(leaderboardRanks('fresh', rows)).toEqual([1, 2])
    const sameDay = [
      row({ publishedAt: 100, createdAt: 100 }),
      row({ publishedAt: 100, createdAt: 99 }),
    ]
    expect(leaderboardRanks('fresh', sameDay)).toEqual([1, 2])
  })

  it('单行榜单不挂并列注', () => {
    expect(leaderboardTieNote('popular', [row({ installCount: 1, createdAt: 1 })])).toBeNull()
    expect(leaderboardTieNote('popular', [])).toBeNull()
  })
})

describe('安全评级角标口径（Wave C 第 8 项）：分数必须带口径', () => {
  it('仅静态清单的 100 分写明「仅静态清单」，不能冒充全维度体检', () => {
    expect(auditScoreChipLabel(100, 'static_only')).toBe('100分 · 仅静态清单')
  })

  it('静态+探活的 100 分写明「静态+探活」', () => {
    expect(auditScoreChipLabel(100, 'static_plus_probe')).toBe('100分 · 静态+探活')
  })

  it('四维齐全时保持原样「N 分安全评级」', () => {
    expect(auditScoreChipLabel(92, 'full')).toBe('92分安全评级')
  })

  it('口径缺失的旧报告保持原样，不替旧数据补口径', () => {
    expect(auditScoreChipLabel(100, undefined)).toBe('100分安全评级')
  })
})

describe('榜单与角标渲染守卫（Wave C 第 8 项）：源码级', () => {
  it('市场板用并列名次渲染三榜并在有并列时挂注', () => {
    const board = overlaySource('src/components/plugin-market-board.tsx')
    expect(board).toContain('leaderboardRanks(group.key, rows)')
    expect(board).toContain('leaderboardTieNote(group.key, rows)')
    expect(board).toContain('leaderboard-tie-note-')
    expect(board).toContain('{ranks[index]}')
  })

  it('口碑榜不再借安全分当口碑、不拿版本号凑数', () => {
    const board = overlaySource('src/components/plugin-market-board.tsx')
    expect(board).not.toContain('aiAudit?.score')
    expect(board).not.toContain('· 精选')
    expect(board).toContain("return '暂无评价'")
  })

  it('详情页角标走口径文案，不再裸写「N 分安全评级」', () => {
    const view = overlaySource('src/app/marketplace/[slug]/plugin-detail-view.tsx')
    expect(view).toContain('auditScoreChipLabel(auditReport.score, auditReport.scoreBasis)')
    expect(view).not.toContain('{auditReport.score}分安全评级')
  })
})
