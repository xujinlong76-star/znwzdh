import { describe, expect, it } from 'vitest'
import { percentile } from './api-bench.mjs'

describe('api-bench.percentile', () => {
  it('空样本返回 0 而不是 NaN（--only 过滤到不存在端点时会被调用）', () => {
    expect(percentile([], 0.5)).toBe(0)
  })

  it('单样本任何分位都是它自己', () => {
    expect(percentile([7.3], 0.5)).toBe(7.3)
    expect(percentile([7.3], 0.95)).toBe(7.3)
  })

  it('取最近秩，不插值：20 个样本的 p50 是第 10 个真实样本', () => {
    const samples = Array.from({ length: 20 }, (_, i) => i + 1)
    expect(percentile(samples, 0.5)).toBe(10)
    expect(percentile(samples, 0.9)).toBe(18)
  })

  it('p95 越界时钳到最后一个样本，不会读到 undefined', () => {
    const samples = [1, 2, 3]
    expect(percentile(samples, 0.95)).toBe(3)
    expect(percentile(samples, 1)).toBe(3)
  })
})
