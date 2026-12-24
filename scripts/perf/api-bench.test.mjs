import { describe, expect, it, vi } from 'vitest'

/**
 * CI 修复（W249）：api-bench.mjs 顶层 `await main()`(:197) 在模块加载期就打
 * http://127.0.0.1:8787——本机有常驻 dev API 时绿，CI 分片无 API 时
 * `TypeError: fetch failed` → "Tests no tests"（run 46578443101 annotation）。
 *
 * 测试侧解法：在 import 被测模块**之前**（vi.hoisted + vi.mock）把全局 fetch
 * 换成一个立即返回空 JSON 的桩，让 main() 的 resolveFixtures/measure 在加载期
 * 拿到可控响应而不出网；percentile 是纯数学函数，桩完全不影响其语义。
 * 业务源码一字未改，4 条 percentile 断言一字未弱化。
 */
const hoisted = vi.hoisted(() => {
  const stubResponse = () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    text: async () => '',
    arrayBuffer: async () => new ArrayBuffer(0),
  })
  return { stubResponse }
})

vi.stubGlobal('fetch', vi.fn(async () => hoisted.stubResponse()))

const { percentile } = await import('./api-bench.mjs')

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
