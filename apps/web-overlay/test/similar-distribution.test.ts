import { describe, expect, it } from 'vitest'
import { computeCategoryDistribution } from '../src/lib/similar-distribution'

const COLORS = ['bg-a', 'bg-b', 'bg-c', 'bg-d', 'bg-e']

describe('computeCategoryDistribution 占比归一', () => {
  it('百分比合计恒为 100（不再 101%）', () => {
    const segs = computeCategoryDistribution(
      [
        { id: 'a', name: '甲', count: 33 },
        { id: 'b', name: '乙', count: 33 },
        { id: 'c', name: '丙', count: 30 },
      ],
      96,
      COLORS,
    )
    expect(segs.reduce((sum, s) => sum + s.pct, 0)).toBe(100)
    expect(segs.map((s) => s.id)).toEqual(['a', 'b', 'c'])
  })

  it('Top5 之外汇总为其他领域', () => {
    const cats = Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, name: `类${i}`, count: 10 }))
    const segs = computeCategoryDistribution(cats, 80, COLORS)
    expect(segs).toHaveLength(6)
    expect(segs[5]).toMatchObject({ id: '__other__', count: 30 })
    expect(segs.reduce((sum, s) => sum + s.pct, 0)).toBe(100)
  })

  it('单分类或总数为 0 时不渲染分布', () => {
    expect(computeCategoryDistribution([{ id: 'a', name: '甲', count: 5 }], 5, COLORS)).toEqual([])
    expect(computeCategoryDistribution([], 0, COLORS)).toEqual([])
  })
})
