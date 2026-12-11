import { describe, expect, it } from 'vitest'
import { normalizeSceneDetail, normalizeSceneSummary } from '../src/lib/server/scenes'

/**
 * A3（2026-12-12 全站实测 /scenes 渲染崩溃）：中枢形状漂移时渲染层对
 * stepLabels 展开、steps.map 直接崩溃。取数层逐项归一：缺字段回落安全值，
 * id/title 缺失的条目丢弃，绝不把脏形状交给渲染。
 */
describe('normalizeSceneSummary', () => {
  it('缺 stepLabels/siteCount 的旧形状回落安全值，不崩渲染', () => {
    const s = normalizeSceneSummary({ id: 'make-ppt', title: '做 PPT' })
    expect(s).not.toBeNull()
    expect(s!.stepLabels).toEqual([])
    expect(s!.siteCount).toBe(0)
    expect(s!.updatedAt).toBeNull()
  })

  it('id/title 缺失或非对象判丢弃（不编造场景）', () => {
    expect(normalizeSceneSummary(null)).toBeNull()
    expect(normalizeSceneSummary({ title: 'x' })).toBeNull()
    expect(normalizeSceneSummary({ id: 'x' })).toBeNull()
    expect(normalizeSceneSummary('nope')).toBeNull()
  })

  it('stepLabels 里的非字符串项被过滤，数值 NaN 回落 0', () => {
    const s = normalizeSceneSummary({ id: 'a', title: 't', stepLabels: ['第一步', 42, null], siteCount: Number.NaN })
    expect(s!.stepLabels).toEqual(['第一步'])
    expect(s!.siteCount).toBe(0)
  })
})

describe('normalizeSceneDetail', () => {
  it('steps 非数组回落空数组，sites 脏项过滤', () => {
    const d = normalizeSceneDetail({ id: 'a', title: 't', steps: 'broken' })
    expect(d!.steps).toEqual([])
    const d2 = normalizeSceneDetail({
      id: 'a', title: 't',
      steps: [{ label: '第一步', sites: [{ siteId: 's1', title: 'x', url: 'https://x.example' }, { bad: true }] }],
    })
    expect(d2!.steps[0]!.sites).toHaveLength(1)
    expect(d2!.siteCount).toBe(1)
  })
})
