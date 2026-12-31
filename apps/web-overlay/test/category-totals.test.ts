import { describe, expect, it } from 'vitest'
import {
  descendantSiteCounts,
  sumCategoryCounts,
  type CountableNode,
} from '../src/lib/seo/category-totals'

/**
 * 类目站点数聚合。
 *
 * 新树口径：站点只挂叶子，`/api/categories/counts` 又是按单个类目 GROUP BY 的，
 * 所以一级根本身在原始计数里就是 0。不聚合的话根页、首页目录带、`/category`
 * 总览会一致地把每个根判成薄分类——而这三个地方的「达标」判定是同一份口径，
 * 一处漏聚合就是成片死链。
 */

const tree: CountableNode[] = [
  { id: 'r1' },
  { id: 'r2' },
  { id: 'l1', parentId: 'r1' },
  { id: 'l2', parentId: 'r1' },
  { id: 'l3', parentId: 'r2' },
]

describe('descendantSiteCounts', () => {
  it('叶子计数聚合到一级根，叶子保持自身值', () => {
    const totals = descendantSiteCounts(tree, new Map([['l1', 9], ['l2', 3], ['l3', 1]]))
    expect(totals?.get('r1')).toBe(12)
    expect(totals?.get('r2')).toBe(1)
    expect(totals?.get('l1')).toBe(9)
  })

  it('父级自己也有站点时（存量数据挂根）不丢掉那部分', () => {
    const totals = descendantSiteCounts(tree, new Map([['r1', 4], ['l1', 9]]))
    expect(totals?.get('r1')).toBe(13)
  })

  it('只累加库里出现的节点，多余计数不影响结果', () => {
    const totals = descendantSiteCounts(tree, new Map([['l1', 9], ['gone', 500]]))
    expect(totals?.get('r1')).toBe(9)
    expect(totals?.has('gone')).toBe(false)
  })

  it('counts 为 null 时返回 null：降级不能变成「全树 0 站」', () => {
    expect(descendantSiteCounts(tree, null)).toBeNull()
  })

  it('脏计数（Infinity/负数/NaN/小数）按 0 计，不污染根聚合与索引门槛', () => {
    const totals = descendantSiteCounts(
      tree,
      new Map<string, number>([
        ['l1', Number.POSITIVE_INFINITY],
        ['l2', -20],
        ['l3', Number.NaN],
      ]),
    )
    expect(totals?.get('r1')).toBe(0)
    expect(totals?.get('r2')).toBe(0)
    const mixed = descendantSiteCounts(tree, new Map<string, number>([['l1', 9], ['l2', -20], ['l3', 1.5]]))
    expect(mixed?.get('r1')).toBe(9)
    expect(mixed?.get('r2')).toBe(0)
  })

  it('重复节点行不双算同一叶子', () => {
    const dup: CountableNode[] = [...tree, { id: 'l1', parentId: 'r1' }, { id: 'l1', parentId: 'r1' }]
    const totals = descendantSiteCounts(dup, new Map([['l1', 9], ['l2', 3]]))
    expect(totals?.get('r1')).toBe(12)
  })

  it('parent_id 成环（存量脏行）时不无限递归', () => {
    const cyclic: CountableNode[] = [{ id: 'x', parentId: 'y' }, { id: 'y', parentId: 'x' }]
    const totals = descendantSiteCounts(cyclic, new Map([['x', 2], ['y', 5]]))
    // 从 x 进入：y 处断环回 0 → y=5、x=2+5。数值依赖遍历顺序是刻意的，
    // 这个用例锁的是「有限、不自我翻倍」，不是环的正确解。
    expect(totals?.get('y')).toBe(5)
    expect(totals?.get('x')).toBe(7)
  })
})

/**
 * 首页「收录总数」求和（2026-12-02 崩溃回归钉子）。
 *
 * loadActiveCategoryCounts 的契约返回是 Map<string, number>（loader 已把
 * /api/categories/counts 的 {counts:[{categoryId, sites}]} 归一化成 Map）。
 * W292 首页改动误把 rawCounts 当数组行形状调用 .reduce((sum, r) => sum + r.sites)，
 * Map 没有 reduce → 首页运行时 TypeError 整页 500。求和必须走本 helper：
 * 只认契约形状（Map），非契约形状一律 0（调用方据此退回原文案，绝不编数）。
 */
describe('sumCategoryCounts', () => {
  it('Map 契约形状：逐类计数求和即在架活跃总数', () => {
    const rawCounts = new Map([
      ['reg-exam-prep', 8],
      ['reg-chat-assistants', 67],
      ['reg-agents-and-automation', 193],
    ])
    expect(sumCategoryCounts(rawCounts)).toBe(268)
  })

  it('null（中枢取数失败）返回 0：调用方退回原文案，不崩、不编数', () => {
    expect(sumCategoryCounts(null)).toBe(0)
    expect(sumCategoryCounts(undefined)).toBe(0)
  })

  it('非契约形状（数组行/对象/垃圾值）返回 0，绝不抛 TypeError', () => {
    // 数组行形状正是 W292 误写的消费口径：helper 不认它，按 0 降级而不是崩页
    expect(sumCategoryCounts([{ categoryId: 'a', sites: 3 }] as never)).toBe(0)
    expect(sumCategoryCounts({ counts: [] } as never)).toBe(0)
    expect(sumCategoryCounts('6040' as never)).toBe(0)
  })

  it('Map 里的负数/小数脏值不污染总和', () => {
    expect(sumCategoryCounts(new Map<string, number>([['a', 5], ['b', -20], ['c', 1.5]]))).toBe(5)
  })

  it('Map 里的非有限值不污染总和', () => {
    const rawCounts = new Map<string, number>([
      ['a', 5],
      ['b', Number.NaN],
      ['c', Number.POSITIVE_INFINITY],
      ['d', 7],
    ])
    expect(sumCategoryCounts(rawCounts)).toBe(12)
  })
})
