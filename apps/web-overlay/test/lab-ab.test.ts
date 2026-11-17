import { describe, expect, it } from 'vitest'
import { LAB_STATIC_WEIGHTS, labCoverageFactor, labScoreHit, labTop3, top3Diff } from '../src/lib/lab-ab'
import { createLinUCBModel, predictArmWeights, updateArmReward } from '@/lib/linucb'
import type { HubSearchHit } from '../src/lib/navhub-api'

function hit(siteId: string, contributions: Record<string, { rank: number; value: number }>): HubSearchHit {
  return { siteId, score: 0, contributions, site: null }
}

/** 代表性命中集：各通道名次交错，模拟一次真实检索的 contributions 形态。 */
function sampleHits(): HubSearchHit[] {
  return [
    hit('s-exact', { exact: { rank: 0, value: 1 }, fts: { rank: 2, value: 1 } }),
    hit('s-fts', { fts: { rank: 0, value: 1 }, exact: { rank: 3, value: 1 } }),
    hit('s-pinyin', { pinyin: { rank: 0, value: 1 }, fts: { rank: 1, value: 1 } }),
    hit('s-sem', { semantic: { rank: 1, value: 1 }, fts: { rank: 4, value: 1 } }),
    hit('s-mix', { exact: { rank: 1, value: 1 }, semantic: { rank: 0, value: 1 }, pinyin: { rank: 2, value: 1 } }),
  ]
}

describe('实验室 A/B 本地复算', () => {
  it('静态权重与生产默认一致', () => {
    expect(LAB_STATIC_WEIGHTS).toEqual({ exact: 1.4, fts: 1.0, pinyin: 0.9, semantic: 1.15, personal: 0.3 })
  })

  it('单通道 exact 名次 0：覆盖因子为 1', () => {
    const h = hit('a', { exact: { rank: 0, value: 1 } })
    expect(labCoverageFactor(h)).toBe(1)
    expect(labScoreHit(h, LAB_STATIC_WEIGHTS)).toBeCloseTo(1.4 / 60, 10)
  })

  it('两通道覆盖因子 1.35；personal 不计入', () => {
    const two = hit('a', { exact: { rank: 0, value: 1 }, fts: { rank: 0, value: 1 } })
    expect(labCoverageFactor(two)).toBe(1.35)
    const withPersonal = hit('a', { exact: { rank: 0, value: 1 }, personal: { rank: 0, value: 1 } })
    expect(labCoverageFactor(withPersonal)).toBe(1)
  })

  it('静态与动态权重可排出不同首位', () => {
    const hits = [hit('exact-only', { exact: { rank: 0, value: 1 } }), hit('fts-only', { fts: { rank: 0, value: 1 } })]
    expect(labTop3(hits, LAB_STATIC_WEIGHTS)[0].hit.siteId).toBe('exact-only')
    const dynamic = { exact: 0.1, fts: 3.0, pinyin: 0.9, semantic: 1.15, personal: 0.3 }
    expect(labTop3(hits, dynamic)[0].hit.siteId).toBe('fts-only')
  })

  it('只取 Top 3 且分数降序', () => {
    const hits = Array.from({ length: 5 }, (_, i) => hit('s' + i, { exact: { rank: i, value: 1 } }))
    const top = labTop3(hits, LAB_STATIC_WEIGHTS)
    expect(top).toHaveLength(3)
    expect(top.map((s) => s.hit.siteId)).toEqual(['s0', 's1', 's2'])
  })

  it('无 contributions 的命中分数为 0', () => {
    const h = hit('a', {})
    expect(labScoreHit(h, LAB_STATIC_WEIGHTS)).toBe(0)
    expect(labTop3([h], LAB_STATIC_WEIGHTS)).toHaveLength(1)
  })
})

describe('A/B 两套 Top 3 的名次差异 top3Diff（B7）', () => {
  it('新模型两套 Top 3 完全相同：changedPositions 0、每行都是 –', () => {
    // 新模型下动态权重 = 静态先验 + 均匀探索项（各通道 +0.3544），代表性命中集上排序不变。
    const model = createLinUCBModel(0.25)
    const dyn = predictArmWeights(model, 'vsc')
    const sTop = labTop3(sampleHits(), LAB_STATIC_WEIGHTS)
    const diff = top3Diff(sTop, labTop3(sampleHits(), dyn))
    expect(diff.changedPositions).toBe(0)
    expect(diff.dynamic.map((d) => d.direction)).toEqual(['same', 'same', 'same'])
    expect(diff.static.map((d) => d.direction)).toEqual(['same', 'same', 'same'])
    expect(diff.dynamic.map((d) => d.otherRank)).toEqual([1, 2, 3])
  })

  it('奖励 pinyin 5 次：2 处位置变化，s-pinyin 新入榜、s-exact ↓ 2→3、s-fts 已出榜', () => {
    const model = createLinUCBModel(0.25)
    for (let i = 0; i < 5; i++) updateArmReward(model, 'pinyin', 'vsc', 1)
    const dyn = predictArmWeights(model, 'vsc')
    const diff = top3Diff(labTop3(sampleHits(), LAB_STATIC_WEIGHTS), labTop3(sampleHits(), dyn))
    expect(diff.changedPositions).toBe(2)
    expect(diff.dynamic.map((d) => [d.siteId, d.direction, d.otherRank])).toEqual([
      ['s-mix', 'same', 1],
      ['s-pinyin', 'enter', null],
      ['s-exact', 'down', 2],
    ])
    expect(diff.static.find((d) => d.siteId === 's-fts')).toEqual({
      siteId: 's-fts',
      otherRank: null,
      direction: 'exit',
    })
    expect(diff.static.find((d) => d.siteId === 's-exact')).toEqual({
      siteId: 's-exact',
      otherRank: 3,
      direction: 'down',
    })
  })

  it('奖励 semantic 5 次：s-sem 新入榜、s-fts 已出榜', () => {
    const model = createLinUCBModel(0.25)
    for (let i = 0; i < 5; i++) updateArmReward(model, 'semantic', 'vsc', 1)
    const dyn = predictArmWeights(model, 'vsc')
    const diff = top3Diff(labTop3(sampleHits(), LAB_STATIC_WEIGHTS), labTop3(sampleHits(), dyn))
    expect(diff.changedPositions).toBe(2)
    expect(diff.dynamic.find((d) => d.siteId === 's-sem')).toEqual({
      siteId: 's-sem',
      otherRank: null,
      direction: 'enter',
    })
    expect(diff.static.find((d) => d.siteId === 's-fts')).toEqual({
      siteId: 's-fts',
      otherRank: null,
      direction: 'exit',
    })
  })

  it('两套都空：changedPositions 0、两边数组都空', () => {
    expect(top3Diff([], [])).toEqual({ changedPositions: 0, dynamic: [], static: [] })
  })

  it('长度不同：缺失位置计入 changedPositions', () => {
    const s = labTop3(sampleHits(), LAB_STATIC_WEIGHTS)
    const diff = top3Diff(s, s.slice(0, 2))
    expect(diff.changedPositions).toBe(1)
    expect(diff.static[2]).toEqual({ siteId: 's-fts', otherRank: null, direction: 'exit' })
  })

  it('labTop3 同分按 siteId 稳定排序（B7 验收：排序行为不变）', () => {
    const hits = [
      hit('b', { exact: { rank: 0, value: 1 } }),
      hit('a', { exact: { rank: 0, value: 1 } }),
    ]
    expect(labTop3(hits, LAB_STATIC_WEIGHTS).map((s) => s.hit.siteId)).toEqual(['a', 'b'])
  })
})
