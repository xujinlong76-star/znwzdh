import { describe, expect, it } from 'vitest'
import { formatDuration } from '@/lib/video-format'
import { popularityScore } from '@/lib/server/similar-fallback'
import { sitePopularityScore } from '../../../packages/core/src/similar-sites'

/**
 * D-09 守卫（2026-12-11 全站深扫）：
 * 1) formatDuration 对浮点秒必须取整，不得渲染 1:30.5；
 * 2) 热度分双份实现（web fallback 与 core，web 不依赖 @navhub/core 故双份并存）
 *    系数必须一致——行为样本钉住，任一处改系数而另一处没跟上即红。
 */
describe('D-09 formatDuration 浮点取整', () => {
  it('浮点秒向下取整', () => {
    expect(formatDuration(90.5)).toBe('1:30')
    expect(formatDuration(90.999)).toBe('1:30')
    expect(formatDuration(3661.7)).toBe('1:01:01')
    expect(formatDuration(59.9)).toBe('0:59')
  })

  it('整数与边界保持原口径', () => {
    expect(formatDuration(90)).toBe('1:30')
    expect(formatDuration(3600)).toBe('1:00:00')
    expect(formatDuration(0)).toBe('')
    expect(formatDuration(undefined)).toBe('')
    expect(formatDuration(-5)).toBe('')
    expect(formatDuration(Number.NaN)).toBe('')
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('')
  })
})

describe('D-09 热度分双份一致性', () => {
  const samples = [
    { visitCount: 0, trendScore: 0, weight: 0, liveMetrics: { githubStars: 0 }, featured: false, sort: 9999 },
    { visitCount: 100, trendScore: 2.5, weight: 10, liveMetrics: { githubStars: 42 }, featured: true, sort: 3 },
    { visitCount: 5000, trendScore: 9, weight: 100, liveMetrics: { githubStars: 9999 }, featured: false, sort: 50 },
    { visitCount: 3, trendScore: 0.1, weight: 1, liveMetrics: { githubStars: 0 }, featured: true, sort: 51 },
    { visitCount: 12345, trendScore: 5.5, weight: 66, liveMetrics: { githubStars: 123 }, featured: false, sort: 1 },
  ]
  it('两份实现对同一样本给出相同分数', () => {
    for (const s of samples) {
      expect(popularityScore(s as never)).toBe(sitePopularityScore(s as never))
    }
  })

  it('脏指标（NaN/Infinity/非数字）按 0 计，分数恒有限且双份一致', () => {
    const dirty = [
      { visitCount: Number.NaN, trendScore: 0, weight: 0, liveMetrics: { githubStars: 0 }, featured: false, sort: 9999 },
      { visitCount: 0, trendScore: Number.POSITIVE_INFINITY, weight: 0, liveMetrics: { githubStars: 0 }, featured: false, sort: 9999 },
      { visitCount: 0, trendScore: 0, weight: 'abc', liveMetrics: { githubStars: 'xyz' }, featured: false, sort: 9999 },
      { visitCount: Number.NEGATIVE_INFINITY, trendScore: Number.NaN, weight: Number.NaN, liveMetrics: { githubStars: Number.POSITIVE_INFINITY }, featured: true, sort: 3 },
    ]
    for (const s of dirty) {
      const a = popularityScore(s as never)
      const b = sitePopularityScore(s as never)
      expect(Number.isFinite(a)).toBe(true)
      expect(a).toBe(b)
    }
    // 全脏 + 精选 + sort=3 只剩 featured 30 + sortBonus (51-3)*0.4
    expect(popularityScore(dirty[3] as never)).toBeCloseTo(30 + 48 * 0.4)
  })
})
