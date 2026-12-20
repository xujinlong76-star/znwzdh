import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { countCategorySites } from '../src/lib/modular/category-counts'
import { computeCategoryRanks, rankDisplay } from '../src/lib/site-decision'
import { rankSignalText } from '../src/lib/site-signals'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

/**
 * 计数单一源守卫（2026-12-18 人工测试 P1）：
 * 公网实测首页 AI 工具 1294（导航树口径，含 broken）vs 目录带 1277
 * （中枢 active 口径），图谱 6832（树全量含 broken47+pending6）vs
 * /sites 6779（active）。全站展示计数统一为 active 在架口径：
 * broken/pending/disabled 一律不计入任何展示总数。
 */
describe('计数单一源：active 在架口径', () => {
  const category = {
    items: [
      { id: 'a', status: 'active', enabled: true },
      { id: 'b', status: 'broken', enabled: true },
      { id: 'c', status: 'pending', enabled: true },
      { id: 'd', status: 'active', enabled: false },
      { id: 'e' }, // 旧数据无 status：视为在架，不丢
    ],
    subCategories: [
      {
        items: [
          { id: 'f', status: 'active' },
          { id: 'g', status: 'broken' },
        ],
      },
    ],
  }

  it('分类计数只数 active（旧代码数全部 7 条，证伪）', () => {
    expect(countCategorySites(category as never)).toBe(3)
  })

  it('图谱与首页 meta 走同一 countable 过滤', () => {
    expect(read('src/components/ecosystem-graph.tsx')).toContain('isCountableSiteItem')
    expect(read('src/app/page.tsx')).toContain('isCountableSiteItem')
  })

  it('排名不得超总量：rank>total 时钳制展示', () => {
    const d = rankDisplay({ rank: 11, total: 10, percentile: -10 })
    expect(d?.text).toContain('第 10 位')
    expect(d?.text).not.toContain('第 11 位')
    expect(rankSignalText({ rank: 11, total: 10, percentile: -10 })).toContain('第 10 位')
  })

  it('/sites 本地排名与中枢同序：sort ASC, weight DESC, trend DESC, id ASC', () => {
    const ranks = computeCategoryRanks([
      { id: 'low-weight', categoryId: 'c', sort: 1, weight: 0, trendScore: 99 },
      { id: 'high-weight', categoryId: 'c', sort: 1, weight: 5, trendScore: 0 },
    ] as never)
    expect(ranks.get('high-weight')?.rank).toBe(1)
    expect(ranks.get('low-weight')?.rank).toBe(2)
  })

  it('/hot 徽标与分母走领域过滤后的列表数，不用全域数', () => {
    const src = read('src/app/hot/hot-view.tsx')
    expect(src).toContain('热度榜 {loading ? \'—\' : domainTrending.length} 条')
    expect(src).toContain('新品 {loading ? \'—\' : domainFresh.length} 条')
    expect(src).not.toContain('/ {trending.length} 个站点')
    expect(src).not.toContain('/ {fresh.length} 个站点')
  })

  it('排名徽标不折行', () => {
    expect(read('src/components/site-signal-meta.tsx')).toContain('whitespace-nowrap')
  })
})
