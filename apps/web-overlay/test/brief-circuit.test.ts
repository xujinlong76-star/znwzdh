/**
 * /brief 取数失败熔断守卫（2026-12-29 方案 A）：
 * 旧口径三 loader 双层重试（内层 'use cache' 两枪抛错 → 外层 catch
 * 再两枪），hub 故障时每 loader 最坏 40.5s 且失败不进缓存、无熔断，
 * 每请求重走。熔断语义：失败后 30s 窗内直接返回 null 且不调用 load，
 * 窗过期放行探活，成功清熔断；per-key 隔离；只存失败时刻不存数据，
 * 降级结果不进任何缓存。
 */
import { describe, expect, it } from 'vitest'
import { BRIEF_CIRCUIT_MS, createBriefCircuit } from '@/lib/server/brief-circuit'

describe('brief 取数失败熔断', () => {
  it('失败后窗内第二次不调用 load、直接 null', async () => {
    let now = 1_000
    const circuit = createBriefCircuit(() => now)
    let calls = 0
    const load = async () => {
      calls++
      throw new Error('hub-down')
    }
    await expect(circuit.run('brief-today', load)).resolves.toBeNull()
    now += BRIEF_CIRCUIT_MS - 1
    await expect(circuit.run('brief-today', load)).resolves.toBeNull()
    expect(calls).toBe(1)
  })

  it('到期放行探活，探活成功清熔断', async () => {
    let now = 0
    const circuit = createBriefCircuit(() => now)
    await expect(
      circuit.run('hotlist', async () => {
        throw new Error('hub-down')
      }),
    ).resolves.toBeNull()
    now = BRIEF_CIRCUIT_MS
    let calls = 0
    const ok = async () => {
      calls++
      return { items: [1] }
    }
    await expect(circuit.run('hotlist', ok)).resolves.toEqual({ items: [1] })
    // 已清熔断：下一次正常调用 load，不被窗挡
    await expect(circuit.run('hotlist', ok)).resolves.toEqual({ items: [1] })
    expect(calls).toBe(2)
  })

  it('per-key 隔离：today 熔断不挡 hotlist', async () => {
    const circuit = createBriefCircuit(() => 0)
    await expect(
      circuit.run('brief-today', async () => {
        throw new Error('hub-down')
      }),
    ).resolves.toBeNull()
    await expect(circuit.run('hotlist', async () => 'ok')).resolves.toBe('ok')
  })

  it('成功不熔断', async () => {
    const circuit = createBriefCircuit(() => 0)
    let calls = 0
    const ok = async () => {
      calls++
      return calls
    }
    await expect(circuit.run('brief-today', ok)).resolves.toBe(1)
    await expect(circuit.run('brief-today', ok)).resolves.toBe(2)
  })

  it('load 返回 null 同样熔断', async () => {
    let now = 0
    const circuit = createBriefCircuit(() => now)
    let calls = 0
    const load = async () => {
      calls++
      return null
    }
    await expect(circuit.run('brief-history:7', load)).resolves.toBeNull()
    now += 1
    await expect(circuit.run('brief-history:7', load)).resolves.toBeNull()
    expect(calls).toBe(1)
  })
})
